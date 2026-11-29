from contextlib import contextmanager
from pathlib import Path
from threading import Event, Thread

import httpx
import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError

from app.core.config import Settings
from app.core.errors import WebError
from app.main import create_app
from app.modules.simulator import service as simulator_service
from app.modules.simulator.schemas import (
    RecordCopy,
    RecordEnqueue,
    ScenarioCheckUpdate,
    SendRequest,
    TimeoutClockStart,
    WorkspaceCreate,
)
from app.modules.simulator.store import WorkspaceStore


class FakeWorker:
    def health_status(self):
        return "running"


class FakeResult:
    def __init__(self, value):
        self.value = value

    def scalar_one(self):
        return self.value

    def mappings(self):
        return self

    def first(self):
        return self.value


class FakeSession:
    def __init__(self, *, database_name="HQTCSDL_test", revision="e7c4b6a10d53"):
        self.database_name = database_name
        self.revision = revision

    def execute(self, query, params=None):
        statement = str(query)
        if "DB_NAME()" in statement:
            return FakeResult(self.database_name)
        if "alembic_version" in statement:
            return FakeResult(self.revision)
        if "dbo.Gateway" in statement and params == {"id": 9}:
            return FakeResult({"gateway_code": "GW-TEST", "farm_id": 7})
        raise AssertionError(f"Unexpected SQL: {statement}")


def make_service(monkeypatch, root: Path, *, settings=None, session=None):
    settings = settings or Settings(
        env="test", simulator_enabled=True, simulator_expect_database="HQTCSDL_test"
    )
    captured = []

    @contextmanager
    def transaction(_database, _settings, _cookie, _csrf=None, **kwargs):
        captured.append(kwargs)
        yield session or FakeSession(), {"admin_id": 42}

    monkeypatch.setattr(simulator_service, "web_session_transaction", transaction)
    return simulator_service.SimulatorService(None, settings, FakeWorker(), root), captured


def test_capabilities_verify_runtime_database_and_schema(monkeypatch, tmp_path):
    service, calls = make_service(monkeypatch, tmp_path)
    result = service.capabilities("session-cookie")
    assert result == {
        "enabled": True,
        "reason": "READY",
        "database_name": "HQTCSDL_test",
        "schema_revision": "e7c4b6a10d53",
        "dataset_generation": "1",
        "monitoring": "running",
    }
    assert calls[0]["require_csrf"] is False

    mismatch, _ = make_service(
        monkeypatch, tmp_path, session=FakeSession(database_name="HQTCSDL_local")
    )
    assert mismatch.capabilities("session-cookie")["reason"] == "DB_MISMATCH"
    with pytest.raises(WebError) as error:
        mismatch.list_workspaces("session-cookie")
    assert error.value.code == "SIMULATOR_UNAVAILABLE"
    assert not list(tmp_path.glob("*.json"))


def test_workspace_create_requires_csrf_and_is_owned_by_session(monkeypatch, tmp_path):
    service, calls = make_service(monkeypatch, tmp_path)
    body = WorkspaceCreate(farm_id="7", gateway_id="9", name="  Ca ACK2  ")

    created = service.create_workspace("session-cookie", "csrf-value", body)

    assert calls[0]["require_csrf"] is True
    assert created["name"] == "Ca ACK2"
    assert created["owner_admin_id"] == "42"
    assert created["gateway_code"] == "GW-TEST"
    assert service.get_workspace("session-cookie", created["id"])["id"] == created["id"]
    assert service.list_workspaces("session-cookie")["items"][0]["id"] == created["id"]
    assert "csrf-value" not in next(tmp_path.glob("*.json")).read_text(encoding="utf-8")

    with pytest.raises(WebError) as error:
        service.store.get(created["id"], "different-admin")
    assert error.value.code == "WORKSPACE_NOT_FOUND"


def test_generation_change_keeps_workspace_readable_but_marks_stale(monkeypatch, tmp_path):
    service, _ = make_service(monkeypatch, tmp_path)
    created = service.create_workspace(
        "session-cookie", "csrf-value", WorkspaceCreate(farm_id="7", gateway_id="9", name="A")
    )
    newer, _ = make_service(
        monkeypatch,
        tmp_path,
        settings=Settings(
            env="test",
            simulator_enabled=True,
            simulator_expect_database="HQTCSDL_test",
            dataset_generation="2",
        ),
    )
    assert newer.get_workspace("session-cookie", created["id"])["stale"] is True


def test_store_rejects_path_escape_and_invalid_simulator_target(tmp_path):
    store = WorkspaceStore(tmp_path)
    with pytest.raises(WebError) as error:
        store.get("../outside", "42")
    assert error.value.code == "WORKSPACE_NOT_FOUND"

    with pytest.raises(ValidationError):
        Settings(simulator_ingestion_base_url="https://example.com:8000")
    with pytest.raises(ValidationError):
        Settings(simulator_ingestion_base_url="http://127.0.0.1:8000/other")


def test_simulator_routes_keep_session_origin_and_client_guards():
    app = create_app(Settings(web_origin="http://127.0.0.1:5173"))
    with TestClient(app) as client:
        assert client.get("/api/v1/simulator/capabilities").status_code == 401
        payload = {"farm_id": "7", "gateway_id": "9", "name": "A"}
        path = "/api/v1/simulator/workspaces"
        assert client.post(path, json=payload).json()["error"]["code"] == "CSRF_INVALID"
        assert (
            client.post(path, json=payload, headers={"Origin": "http://127.0.0.1:5173"}).json()[
                "error"
            ]["code"]
            == "CSRF_INVALID"
        )
        assert (
            client.post(
                path,
                json=payload,
                headers={"Origin": "http://127.0.0.1:5173", "X-HQ-Client": "web"},
            ).json()["error"]["code"]
            == "SESSION_INVALID"
        )


def test_web_routes_restore_workspace_timeline_and_checks(monkeypatch, tmp_path):
    settings = Settings(
        env="test",
        simulator_enabled=True,
        simulator_expect_database="HQTCSDL_test",
        web_origin="http://127.0.0.1:5173",
    )
    service, _ = make_service(monkeypatch, tmp_path, settings=settings)
    app = create_app(settings)
    app.state.simulator = service
    headers = {
        "Origin": settings.web_origin,
        "X-HQ-Client": "web",
        "X-CSRF-Token": "csrf",
    }

    with TestClient(app) as client:
        client.cookies.set("hq_session", "cookie")
        response = client.post(
            "/api/v1/simulator/workspaces",
            headers=headers,
            json={"farm_id": "7", "gateway_id": "9", "name": "Web API"},
        )
        assert response.status_code == 201
        assert response.headers["Cache-Control"] == "no-store"
        workspace_id = response.json()["id"]

        queued = client.post(
            f"/api/v1/simulator/workspaces/{workspace_id}/records",
            headers=headers,
            json={"record": sample_record(), "priority": "online"},
        )
        assert queued.status_code == 201
        assert queued.json()["record"]["seq"] == 1

        replay = client.post(
            f"/api/v1/simulator/workspaces/{workspace_id}/timeline/replay",
            headers=headers,
            json={},
        )
        assert replay.status_code == 200
        assert isinstance(replay.json()["replay_anchor_epoch"], int)
        timeout = client.post(
            f"/api/v1/simulator/workspaces/{workspace_id}/timeline/timeout",
            headers=headers,
            json={"wait_seconds": 60},
        )
        assert timeout.status_code == 200
        assert timeout.json()["timeout_wait_seconds"] == 60

        checked = client.patch(
            f"/api/v1/simulator/workspaces/{workspace_id}/checks/report/snapshot",
            headers=headers,
            json={"status": "NOT_RUN", "note": "Chờ SQL test"},
        )
        assert checked.status_code == 200
        assert checked.json()["note"] == "Chờ SQL test"

        restored = client.get(f"/api/v1/simulator/workspaces/{workspace_id}")
        assert restored.status_code == 200
        assert restored.json()["pending"][0]["entry_id"] == queued.json()["entry_id"]
        assert restored.json()["timeline"] == timeout.json()
        assert restored.json()["checks"] == [checked.json()]

        catalog = client.get("/api/v1/simulator/scenarios")
        assert catalog.status_code == 200
        assert {item["id"] for item in catalog.json()["items"]} >= {"report", "lifecycle"}

        real_client = simulator_service.GatewaySimulatorClient

        def acknowledge(_request):
            return httpx.Response(
                200,
                json={
                    "results": [
                        {
                            "index": 0,
                            "device_id": "NODE-TEST",
                            "boot_id": 100,
                            "seq": 1,
                            "status": "STORED",
                            "ack": True,
                        }
                    ]
                },
            )

        monkeypatch.setattr(
            simulator_service,
            "GatewaySimulatorClient",
            lambda **kwargs: real_client(**kwargs, transport=httpx.MockTransport(acknowledge)),
        )
        sent = client.post(
            f"/api/v1/simulator/workspaces/{workspace_id}/send",
            headers=headers,
            json={"api_key": "route-secret-key", "max_batch_size": 1},
        )
        assert sent.status_code == 202
        operation = sent.json()
        assert operation["records"][0]["status"] == "STORED"
        assert "route-secret-key" not in sent.text

        fetched = client.get(
            f"/api/v1/simulator/workspaces/{workspace_id}/operations/{operation['id']}"
        )
        assert fetched.status_code == 200
        assert fetched.json() == operation

        restarted, _ = make_service(monkeypatch, tmp_path, settings=settings)
        app.state.simulator = restarted
        after_restart = client.get(f"/api/v1/simulator/workspaces/{workspace_id}").json()
        assert after_restart["pending"] == []
        assert after_restart["released"][0]["entry_id"] == queued.json()["entry_id"]
        assert after_restart["latest_operation"] == operation
        assert "route-secret-key" not in next(tmp_path.glob("*.json")).read_text(encoding="utf-8")


def sample_record():
    return {
        "device_id": "NODE-TEST",
        "boot_id": 100,
        "seq": 1,
        "t_node": 1_700_000_000,
        "time_status": "VALID",
        "recv_time": 1_700_000_002,
        "measurements": {
            "temperature": {"value": 0, "status": "OK"},
            "airHumidity": {"value": 75.24, "status": "OK"},
            "pressure": {"value": 1008.42, "status": "OK"},
            "light": {"value": None, "status": "READ_ERROR"},
            "soilMoisture": {"value": None, "status": "INVALID_VALUE"},
        },
    }


def test_enqueued_record_survives_new_store_and_generation_is_guarded(monkeypatch, tmp_path):
    service, _ = make_service(monkeypatch, tmp_path)
    workspace = service.create_workspace(
        "cookie", "csrf", WorkspaceCreate(farm_id="7", gateway_id="9", name="A")
    )
    body = RecordEnqueue.model_validate({"record": sample_record(), "priority": "backlog"})
    entry = service.enqueue_record("cookie", "csrf", workspace["id"], body)

    assert entry["record"]["measurements"]["temperature"]["value"] == 0
    assert entry["record"]["measurements"]["light"]["value"] is None
    assert entry["priority"] == "backlog"

    restarted, _ = make_service(monkeypatch, tmp_path)
    assert restarted.get_workspace("cookie", workspace["id"])["pending"] == [entry]
    with pytest.raises(WebError) as forbidden:
        restarted.store.get(workspace["id"], "different-admin")
    assert forbidden.value.code == "WORKSPACE_NOT_FOUND"

    newer, _ = make_service(
        monkeypatch,
        tmp_path,
        settings=Settings(
            env="test",
            simulator_enabled=True,
            simulator_expect_database="HQTCSDL_test",
            dataset_generation="2",
        ),
    )
    with pytest.raises(WebError) as error:
        newer.enqueue_record("cookie", "csrf", workspace["id"], body)
    assert error.value.code == "DATASET_GENERATION_CHANGED"
    assert restarted.get_workspace("cookie", workspace["id"])["pending"] == [entry]


def test_queue_limit_and_record_shape_are_enforced(monkeypatch, tmp_path):
    service, _ = make_service(monkeypatch, tmp_path)
    workspace = service.create_workspace(
        "cookie", "csrf", WorkspaceCreate(farm_id="7", gateway_id="9", name="A")
    )
    body = RecordEnqueue.model_validate({"record": sample_record()})
    monkeypatch.setattr(simulator_service, "MAX_QUEUE_ENTRIES", 1)
    service.enqueue_record("cookie", "csrf", workspace["id"], body)
    with pytest.raises(WebError) as error:
        service.enqueue_record("cookie", "csrf", workspace["id"], body)
    assert error.value.code == "WORKSPACE_LIMIT_REACHED"

    invalid = sample_record()
    invalid["time_status"] = "UNKNOWN"
    with pytest.raises(ValidationError):
        RecordEnqueue.model_validate({"record": invalid})

    invalid = sample_record()
    invalid["measurements"]["temperature"]["value"] = float("nan")
    with pytest.raises(ValidationError):
        RecordEnqueue.model_validate({"record": invalid})


def test_send_persists_operation_before_http_and_applies_mixed_ack2(monkeypatch, tmp_path):
    service, _ = make_service(monkeypatch, tmp_path)
    workspace = service.create_workspace(
        "cookie", "csrf", WorkspaceCreate(farm_id="7", gateway_id="9", name="ACK2")
    )
    for seq in (1, 2, 3):
        record = sample_record()
        record["seq"] = seq
        service.enqueue_record(
            "cookie", "csrf", workspace["id"], RecordEnqueue.model_validate({"record": record})
        )

    real_client = simulator_service.GatewaySimulatorClient

    def handler(request):
        # Nếu process chết ngay tại đây, operation trên đĩa đã ghi IN_FLIGHT.
        saved = next(tmp_path.glob("*.json")).read_text(encoding="utf-8")
        assert '"state":"IN_FLIGHT"' in saved
        assert "secret-test-key" not in saved
        sent = request.read()
        assert b'"gateway_id":"GW-TEST"' in sent
        return httpx.Response(
            200,
            json={
                "results": [
                    {
                        "index": 0,
                        "device_id": "NODE-TEST",
                        "boot_id": 100,
                        "seq": 1,
                        "status": "STORED",
                        "ack": True,
                    },
                    {
                        "index": 1,
                        "device_id": "NODE-TEST",
                        "boot_id": 100,
                        "seq": 2,
                        "status": "REJECTED",
                        "ack": False,
                        "error": {"code": "RECORD_CONFLICT", "message": "conflict"},
                    },
                    {
                        "index": 2,
                        "device_id": "NODE-TEST",
                        "boot_id": 100,
                        "seq": 3,
                        "status": "RETRY_LATER",
                        "ack": False,
                        "retryable": True,
                        "error": {"code": "RECEIVING_DISABLED", "message": "disabled"},
                    },
                ]
            },
        )

    def client_with_transport(**kwargs):
        return real_client(**kwargs, transport=httpx.MockTransport(handler))

    monkeypatch.setattr(simulator_service, "GatewaySimulatorClient", client_with_transport)
    operation = service.send(
        "cookie", "csrf", workspace["id"], SendRequest(api_key="secret-test-key")
    )
    restored = service.get_workspace("cookie", workspace["id"])
    assert operation["state"] == "COMPLETED"
    assert (
        operation["sent_count"],
        operation["released"],
        operation["quarantined"],
        operation["kept_pending"],
    ) == (3, 1, 1, 1)
    assert [row["action"] for row in operation["records"]] == ["RELEASE", "QUARANTINE", "RETRY"]
    assert [entry["record"]["seq"] for entry in restored["pending"]] == [3]
    assert [entry["record"]["seq"] for entry in restored["quarantine"]] == [2]
    assert [entry["record"]["seq"] for entry in restored["released"]] == [1]
    assert "secret-test-key" not in next(tmp_path.glob("*.json")).read_text(encoding="utf-8")


def test_lost_ack_keeps_original_pending_and_retry_is_already_exists(monkeypatch, tmp_path):
    service, _ = make_service(monkeypatch, tmp_path)
    workspace = service.create_workspace(
        "cookie", "csrf", WorkspaceCreate(farm_id="7", gateway_id="9", name="Lost ACK")
    )
    entry = service.enqueue_record(
        "cookie",
        "csrf",
        workspace["id"],
        RecordEnqueue.model_validate({"record": sample_record()}),
    )
    real_client = simulator_service.GatewaySimulatorClient
    statuses = iter(("STORED", "ALREADY_EXISTS"))

    def handler(_request):
        return httpx.Response(
            200,
            json={
                "results": [
                    {
                        "index": 0,
                        "device_id": "NODE-TEST",
                        "boot_id": 100,
                        "seq": 1,
                        "status": next(statuses),
                        "ack": True,
                    }
                ]
            },
        )

    monkeypatch.setattr(
        simulator_service,
        "GatewaySimulatorClient",
        lambda **kwargs: real_client(**kwargs, transport=httpx.MockTransport(handler)),
    )
    lost = service.send(
        "cookie",
        "csrf",
        workspace["id"],
        SendRequest(api_key="secret-test-key", simulate_lost_response=True),
    )
    assert lost["state"] == "UNCERTAIN"
    assert lost["error_code"] == "LOST_RESPONSE"
    assert (
        service.get_workspace("cookie", workspace["id"])["pending"][0]["record"] == entry["record"]
    )

    retried = service.send(
        "cookie", "csrf", workspace["id"], SendRequest(api_key="secret-test-key")
    )
    assert retried["records"][0]["status"] == "ALREADY_EXISTS"
    assert service.get_workspace("cookie", workspace["id"])["pending"] == []


def test_restart_marks_in_flight_operation_uncertain_without_releasing(monkeypatch, tmp_path):
    service, _ = make_service(monkeypatch, tmp_path)
    workspace = service.create_workspace(
        "cookie", "csrf", WorkspaceCreate(farm_id="7", gateway_id="9", name="Restart")
    )
    entry = service.enqueue_record(
        "cookie",
        "csrf",
        workspace["id"],
        RecordEnqueue.model_validate({"record": sample_record()}),
    )
    service.store.update(
        workspace["id"],
        "42",
        lambda data: data["operations"].append(
            {
                "id": "op-test",
                "state": "IN_FLIGHT",
                "sent_entry_ids": [entry["entry_id"]],
            }
        ),
    )

    restarted, _ = make_service(monkeypatch, tmp_path)
    restored = restarted.get_workspace("cookie", workspace["id"])
    assert restored["latest_operation"]["state"] == "UNCERTAIN"
    assert restored["latest_operation"]["error_code"] == "WEB_RESPONSE_UNKNOWN"
    assert restored["pending"] == [entry]


def test_two_writers_cannot_change_the_same_workspace(monkeypatch, tmp_path):
    service, _ = make_service(monkeypatch, tmp_path)
    workspace = service.create_workspace(
        "cookie", "csrf", WorkspaceCreate(farm_id="7", gateway_id="9", name="Two tabs")
    )
    entered = Event()
    release = Event()

    def hold_writer():
        with service.store.writer(workspace["id"]):
            entered.set()
            release.wait(timeout=5)

    other_tab = Thread(target=hold_writer)
    other_tab.start()
    try:
        assert entered.wait(timeout=5)
        with pytest.raises(WebError) as error:
            service.enqueue_record(
                "cookie",
                "csrf",
                workspace["id"],
                RecordEnqueue.model_validate({"record": sample_record()}),
            )
        assert error.value.code == "WORKSPACE_BUSY"
        assert service.get_workspace("cookie", workspace["id"])["pending"] == []
    finally:
        release.set()
        other_tab.join(timeout=5)
    assert not other_tab.is_alive()


@pytest.mark.parametrize(
    ("status", "error_code", "retry_after"),
    [
        (401, "AUTHENTICATION_FAILED", None),
        (413, "PAYLOAD_TOO_LARGE", None),
        (429, "RATE_LIMITED", 5),
    ],
)
def test_request_level_http_errors_keep_every_record_pending(
    monkeypatch, tmp_path, status, error_code, retry_after
):
    service, _ = make_service(monkeypatch, tmp_path)
    workspace = service.create_workspace(
        "cookie", "csrf", WorkspaceCreate(farm_id="7", gateway_id="9", name="HTTP")
    )
    entry = service.enqueue_record(
        "cookie",
        "csrf",
        workspace["id"],
        RecordEnqueue.model_validate({"record": sample_record()}),
    )
    real_client = simulator_service.GatewaySimulatorClient

    def handler(_request):
        headers = {"Retry-After": "5"} if retry_after is not None else {}
        return httpx.Response(
            status, json={"error": {"code": error_code, "message": "safe"}}, headers=headers
        )

    monkeypatch.setattr(
        simulator_service,
        "GatewaySimulatorClient",
        lambda **kwargs: real_client(**kwargs, transport=httpx.MockTransport(handler)),
    )
    operation = service.send("cookie", "csrf", workspace["id"], SendRequest(api_key="wrong-key"))
    assert operation["http_status"] == status
    assert operation["error_code"] == error_code
    assert operation["retry_after_seconds"] == retry_after
    assert operation["records"] == []
    assert service.get_workspace("cookie", workspace["id"])["pending"] == [entry]


def test_identical_and_conflict_copies_preserve_identity(monkeypatch, tmp_path):
    service, _ = make_service(monkeypatch, tmp_path)
    workspace = service.create_workspace(
        "cookie", "csrf", WorkspaceCreate(farm_id="7", gateway_id="9", name="Copies")
    )
    original = service.enqueue_record(
        "cookie",
        "csrf",
        workspace["id"],
        RecordEnqueue.model_validate({"record": sample_record()}),
    )
    identical = service.copy_record(
        "cookie",
        "csrf",
        workspace["id"],
        original["entry_id"],
        RecordCopy(mode="identical"),
    )
    assert identical["entry_id"] != original["entry_id"]
    assert identical["record"] == original["record"]

    conflict = service.copy_record(
        "cookie",
        "csrf",
        workspace["id"],
        original["entry_id"],
        RecordCopy.model_validate(
            {
                "mode": "conflict",
                "patch": {"measurements": {"temperature": {"status": "OK", "value": 35}}},
            }
        ),
    )
    assert conflict["record"]["device_id"] == original["record"]["device_id"]
    assert conflict["record"]["boot_id"] == original["record"]["boot_id"]
    assert conflict["record"]["seq"] == original["record"]["seq"]
    assert conflict["record"]["measurements"]["temperature"]["value"] == 35
    assert service.get_workspace("cookie", workspace["id"])["pending"][0] == original

    with pytest.raises(WebError) as unchanged:
        service.copy_record(
            "cookie",
            "csrf",
            workspace["id"],
            original["entry_id"],
            RecordCopy.model_validate(
                {
                    "mode": "conflict",
                    "patch": {"measurements": {"temperature": {"status": "OK", "value": 0}}},
                }
            ),
        )
    assert unchanged.value.code == "INPUT_INVALID"
    assert len(service.get_workspace("cookie", workspace["id"])["pending"]) == 3


def test_manual_check_is_workspace_scoped_and_survives_restart(monkeypatch, tmp_path):
    service, _ = make_service(monkeypatch, tmp_path)
    first = service.create_workspace(
        "cookie", "csrf", WorkspaceCreate(farm_id="7", gateway_id="9", name="First")
    )
    second = service.create_workspace(
        "cookie", "csrf", WorkspaceCreate(farm_id="7", gateway_id="9", name="Second")
    )
    saved = service.update_check(
        "cookie",
        "csrf",
        first["id"],
        "source",
        "invalid_key",
        ScenarioCheckUpdate(status="FAIL", note="HTTP 401; pending còn nguyên"),
    )
    assert saved["status"] == "FAIL"
    restarted, _ = make_service(monkeypatch, tmp_path)
    assert restarted.get_workspace("cookie", first["id"])["checks"] == [saved]
    assert restarted.get_workspace("cookie", second["id"])["checks"] == []

    with pytest.raises(WebError) as unknown:
        restarted.update_check(
            "cookie",
            "csrf",
            first["id"],
            "source",
            "nonexistent",
            ScenarioCheckUpdate(status="PASS", note=""),
        )
    assert unknown.value.code == "SCENARIO_NOT_FOUND"


def test_replay_anchor_and_timeout_clock_survive_restart(monkeypatch, tmp_path):
    service, _ = make_service(monkeypatch, tmp_path)
    workspace = service.create_workspace(
        "cookie", "csrf", WorkspaceCreate(farm_id="7", gateway_id="9", name="Timeline")
    )

    replay = service.start_replay_timeline("cookie", "csrf", workspace["id"])
    timeout = service.start_timeout_clock(
        "cookie", "csrf", workspace["id"], TimeoutClockStart(wait_seconds=120)
    )
    assert replay["replay_anchor_epoch"] == timeout["replay_anchor_epoch"]
    assert timeout["timeout_wait_seconds"] == 120
    assert timeout["timeout_started_at"].endswith("Z")

    restarted, _ = make_service(monkeypatch, tmp_path)
    assert restarted.get_workspace("cookie", workspace["id"])["timeline"] == timeout

    newer, _ = make_service(
        monkeypatch,
        tmp_path,
        settings=Settings(
            env="test",
            simulator_enabled=True,
            simulator_expect_database="HQTCSDL_test",
            dataset_generation="2",
        ),
    )
    with pytest.raises(WebError) as error:
        newer.start_replay_timeline("cookie", "csrf", workspace["id"])
    assert error.value.code == "DATASET_GENERATION_CHANGED"
