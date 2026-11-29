"""Opt-in smoke through a real loopback HTTP server, simulator and SQL Server."""

import csv
import json
import os
import socket
import sys
import threading
import time
from pathlib import Path
from uuid import uuid4

import httpx
import pytest
import uvicorn
from pydantic import SecretStr
from sqlalchemy import text
from test_sql_g4_api import sql_g4_api_env as sql_g4_api_env

from app.core.config import NodeTimeProfile
from app.main import create_app

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))

from tools.gateway_simulator.cli import build_sample_record, main  # noqa: E402
from tools.gateway_simulator.client import GatewaySimulatorClient  # noqa: E402
from tools.gateway_simulator.queue_store import DurableQueueStore  # noqa: E402

pytestmark = pytest.mark.skipif(
    os.environ.get("HQ_RUN_SQL_TESTS") != "1", reason="SQL writes require explicit opt-in"
)

METRICS = ["temperature", "airHumidity", "pressure", "light", "soilMoisture"]


def wait_for(probe, label, *, timeout=15):
    limit = time.monotonic() + timeout
    while time.monotonic() < limit:
        result = probe()
        if result:
            return result
        time.sleep(0.2)
    pytest.fail(f"Smoke condition timed out: {label}")


@pytest.fixture
def live_app(sql_g4_api_env):
    engine, settings, _, tag, _, _, farm_ids = sql_g4_api_env
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        origin = f"http://127.0.0.1:{sock.getsockname()[1]}"
        settings = settings.model_copy(
            update={
                "database_url": settings.auth_test_database_url,
                "env": "test",
                "web_origin": origin,
                "cookie_secure": False,
                "monitoring_enabled": True,
                "monitoring_tick_seconds": 1,
                "report_secret": SecretStr(uuid4().hex + uuid4().hex),
                "node_time_profiles": {
                    f"{tag}-N1": NodeTimeProfile(
                        sampling_interval_seconds=10, normal_delivery_budget_seconds=5
                    )
                },
            }
        )
        server = uvicorn.Server(
            uvicorn.Config(create_app(settings), log_level="critical", access_log=False)
        )
        thread = threading.Thread(target=server.run, kwargs={"sockets": [sock]}, daemon=True)
        thread.start()
        try:
            wait_for(lambda: server.started, "HTTP server startup")
            with httpx.Client(base_url=origin, timeout=8, trust_env=False) as web:
                wait_for(
                    lambda: web.get("/health/ready").json().get("monitoring") == "running",
                    "worker and SQL readiness (the test DB must have no other monitoring worker)",
                )
                yield engine, tag, farm_ids, web
        finally:
            server.should_exit = True
            thread.join(timeout=35)
            assert not thread.is_alive(), "Smoke server did not stop"


def test_live_simulator_acceptance(live_app, tmp_path, monkeypatch, capsys):
    engine, tag, farm_ids, web = live_app
    origin = str(web.base_url).rstrip("/")
    web.headers.update({"Origin": origin, "X-HQ-Client": "web"})

    def api(method, route, expected=200, **kwargs):
        response = web.request(method, f"/api/v1{route}", **kwargs)
        # Discard response bodies on failure to avoid displaying credentials.
        if response.status_code != expected:
            pytest.fail(f"{method} {route}: HTTP {response.status_code}, expected {expected}")
        return response.json() if response.content else None

    session = api("POST", "/auth/login", json={"username": tag, "password": "fixture-password"})
    web.headers["X-CSRF-Token"] = session["csrf_token"]
    farm = api("POST", "/farms", 201, json={"code": f"{tag}-F", "name": "Simulator Farm"})
    farm_ids.append(int(farm["id"]))
    farm_path = f"/farms/{farm['id']}"
    zones = [
        api("POST", f"{farm_path}/zones", 201, json={"code": f"{tag}-Z{i}", "name": f"Zone {i}"})
        for i in (1, 2)
    ]
    gateway = api(
        "POST",
        "/gateways",
        201,
        json={"gateway_id": f"{tag}-GW", "farm_id": farm["id"], "name": "Gateway"},
    )
    other_gateway = api(
        "POST",
        "/gateways",
        201,
        json={"gateway_id": f"{tag}-OTHER", "farm_id": farm["id"], "name": "Wrong source"},
    )
    nodes = [
        api(
            "POST",
            "/nodes",
            201,
            json={"device_id": f"{tag}-N{i}", "zone_id": z["id"], "name": f"Node {i}"},
        )
        for i, z in enumerate(zones, 1)
    ]
    node_path = f"/nodes/{nodes[0]['id']}"
    gateway_path = f"/gateways/{gateway['id']}"
    credential_path = f"{gateway_path}/credentials"
    old = api("POST", credential_path, 201, json={})
    current = api("POST", credential_path, 201, json={})
    wrong = api("POST", f"/gateways/{other_gateway['id']}/credentials", 201, json={})
    assert api("POST", credential_path, 409, json={})["error"]["code"] == "CREDENTIAL_LIMIT_REACHED"
    entry = api("GET", f"{credential_path}/{current['credential']['id']}")
    assert "api_key" not in entry and "key_hash" not in entry

    store_path = tmp_path / "simulator.json"
    active_key = current["api_key"]

    def sync(*records, key=active_key):
        store = DurableQueueStore(store_path)
        for record in records:
            store.enqueue(record)
        return GatewaySimulatorClient(
            base_url=origin, gateway_id=gateway["gateway_id"], api_key=key, store=store
        ).sync_once()

    def record(seq, *, node=0, stamp=None, temp=24, unknown=False):
        item = build_sample_record(
            device_id=nodes[node]["device_id"],
            boot_id=1,
            seq=seq,
            t_node=stamp,
            time_status="UNKNOWN" if unknown else "VALID",
            recv_time=int(time.time()),
        )
        item["measurements"]["temperature"]["value"] = temp
        return item

    def outcome(result, status, reason=None):
        assert result.http_status == 200
        assert [item.status for item in result.records] == [status]
        if reason:
            assert result.records[0].reason == reason

    def dashboard():
        result = api("GET", "/dashboard", params={"farm_id": farm["id"]})
        assert result["scope"]["kind"] == "FARM"
        return result

    def episode(kind):
        return next(
            (
                alert
                for n in dashboard()["nodes"]
                for alert in n["active_alerts"]
                if n["profile"]["id"] == nodes[0]["id"] and alert["kind"] == kind
            ),
            None,
        )

    def alert_detail(alert):
        return api("GET", f"/alerts/{alert['id']}")["episode"]

    def receiving(path, enabled):
        profile = api("GET", path)
        return api(
            "PATCH",
            f"{path}/receiving",
            json={"expected_row_version": profile["row_version"], "receiving_enabled": enabled},
        )

    def area_action(path, action, expected=200):
        version = api("GET", path)["row_version"]
        return api("POST", f"{path}/{action}", expected, json={"expected_row_version": version})

    def runtime_snapshot():
        with engine.connect() as conn:
            return tuple(
                conn.execute(
                    text(
                        "SELECT r.last_new_persisted_at, e.desired_generation, "
                        "(SELECT COUNT(*) FROM dbo.Measurement m WHERE m.node_id = r.node_id) "
                        "FROM dbo.NodeRuntime r "
                        "JOIN dbo.EvaluationState e ON e.node_id = r.node_id "
                        "WHERE r.node_id = :node"
                    ),
                    {"node": int(nodes[0]["id"])},
                ).one()
            )

    # E2E-01 and 02: credential errors keep pending, then valid auth exposes source rules.
    unpaired = record(1)
    assert sync(unpaired, key="invalid").http_status == 401
    assert sync(key=wrong["api_key"]).http_status == 403
    api("POST", f"{credential_path}/{old['credential']['id']}/revoke", json={})
    assert sync(key=old["api_key"]).http_status == 403
    assert len(DurableQueueStore(store_path).pending) == 1
    outcome(sync(), "REJECTED", "INVALID_SOURCE")
    with engine.begin() as conn:
        for node in nodes:
            linked = conn.execute(
                text(
                    "UPDATE n SET gateway_id = g.gateway_id FROM dbo.Node n "
                    "JOIN dbo.Zone z ON z.zone_id = n.zone_id "
                    "JOIN dbo.Farm f ON f.farm_id = z.farm_id "
                    "JOIN dbo.Gateway g ON g.farm_id = f.farm_id "
                    "WHERE n.node_id = :node AND g.gateway_id = :gateway AND f.farm_id = :farm "
                    "AND f.archived_at IS NULL AND z.archived_at IS NULL AND n.gateway_id IS NULL"
                ),
                {"node": int(node["id"]), "gateway": int(gateway["id"]), "farm": int(farm["id"])},
            )
            assert linked.rowcount == 1
    monkeypatch.setenv("HQ_SIM_API_KEY", active_key)
    cli = ["--state", str(store_path)]
    assert (
        main(
            [
                *cli,
                "enqueue",
                "--device-id",
                nodes[0]["device_id"],
                "--seq",
                "1",
                "--t-node",
                str(unpaired["t_node"]),
                "--recv-time",
                str(unpaired["recv_time"]),
                "--metric",
                "temperature=24",
            ]
        )
        == 0
    )
    capsys.readouterr()
    send_cli = [*cli, "sync", "--base-url", origin, "--gateway-id", gateway["gateway_id"], "--json"]
    assert main([*send_cli, "--simulate-lost-response"]) == 1
    lost = json.loads(capsys.readouterr().out)
    assert lost["error_code"] == "LOST_RESPONSE" and len(DurableQueueStore(store_path).pending) == 1
    before_retry = runtime_snapshot()
    assert before_retry[2] == 1
    assert main(send_cli) == 0
    retried = json.loads(capsys.readouterr().out)
    assert retried["released"] == 1 and retried["records"][0]["status"] == "ALREADY_EXISTS"
    assert not DurableQueueStore(store_path).pending
    assert runtime_snapshot() == before_retry
    conflict = record(1, stamp=unpaired["t_node"], temp=25)
    other = record(1, node=1, temp=22)
    partial = sync(conflict, other)
    assert (partial.released, partial.quarantined, partial.kept_pending) == (1, 1, 0)
    assert [(r.status, r.reason) for r in partial.records] == [
        ("REJECTED", "RECORD_CONFLICT"),
        ("STORED", "STORED"),
    ]

    # E2E-03: only new records are blocked. Recover pending after re-enable.
    assert area_action(farm_path, "archive", 409)["error"]["code"] == "AREA_IN_USE"
    receiving(node_path, False)
    blocked = record(2)
    outcome(sync(blocked), "RETRY_LATER", "RECEIVING_DISABLED")
    result = sync(unpaired)
    assert [r.status for r in result.records] == ["RETRY_LATER", "ALREADY_EXISTS"]
    receiving(gateway_path, False)
    receiving(f"/gateways/{other_gateway['id']}", False)
    result = sync(record(2, node=1))
    assert [(r.status, r.reason) for r in result.records] == [
        ("RETRY_LATER", "RECEIVING_DISABLED"),
        ("RETRY_LATER", "RECEIVING_DISABLED"),
    ]
    zone_paths = [f"/zones/{z['id']}" for z in zones]
    receiving(f"/nodes/{nodes[1]['id']}", False)
    for path in zone_paths:
        area_action(path, "archive")
    area_action(farm_path, "archive")
    assert len(dashboard()["nodes"]) == 2
    assert all(r.reason == "CONFIGURATION_INVALID" for r in sync().records)
    area_action(farm_path, "restore")
    for path in zone_paths:
        area_action(path, "restore")
    assert not api("GET", gateway_path)["receiving_enabled"]
    assert not api("GET", node_path)["receiving_enabled"]
    receiving(gateway_path, True)
    for node in nodes:
        receiving(f"/nodes/{node['id']}", True)
    assert [r.status for r in sync().records] == ["STORED", "STORED"]

    # E2E-04: distinct identities at equal Event Time, late data and diagnostic samples.
    now = int(time.time())
    latest = record(3, stamp=now, temp=26)
    late = record(4, stamp=now - 30, temp=0)
    late["measurements"]["light"] = {"value": None, "status": "READ_ERROR"}
    late["measurements"]["soilMoisture"] = {"value": None, "status": "INVALID_VALUE"}
    second_at_now = record(5, stamp=now, temp=27)
    unknown = record(6, unknown=True)
    assert sync(latest, late, second_at_now, unknown).released == 4
    by_node = {n["profile"]["id"]: n for n in dashboard()["nodes"]}
    current = by_node[nodes[0]["id"]]["current"]["measurement"]
    assert current["identity"]["seq"] == "5" and list(current["measurements"]) == METRICS
    assert by_node[nodes[1]["id"]]["current"]["state"] == "AVAILABLE"
    history_path = f"{node_path}/measurements"
    known = api("GET", history_path, params={"page_size": 2})
    assert known["next_cursor"]
    known_rows = list(known["items"])
    next_cursor = known["next_cursor"]
    while next_cursor:
        page = api("GET", history_path, params={"cursor": next_cursor, "page_size": 2})
        known_rows.extend(page["items"])
        next_cursor = page["next_cursor"]
    chart = api("GET", f"{history_path}/chart", params={"view_token": known["view_token"]})
    indexed = {p["identity"]["seq"]: p for p in chart["points"]}
    assert list(indexed) == [item["identity"]["seq"] for item in reversed(known_rows)]
    assert indexed["3"]["event_time"] == indexed["5"]["event_time"]
    assert indexed["4"]["measurements"]["temperature"]["value"] == "0"
    assert indexed["4"]["measurements"]["light"]["status"] == "READ_ERROR"
    assert indexed["4"]["measurements"]["soilMoisture"]["status"] == "INVALID_VALUE"
    unknown_page = api("GET", history_path, params={"time_mode": "unknown"})
    assert [item["identity"]["seq"] for item in unknown_page["items"]] == ["6"]

    # E2E-05: profile errors, threshold boundary, LOW, HIGH, ack and late replay.
    config_path = f"{node_path}/monitoring"
    missing = api(
        "PATCH",
        f"/nodes/{nodes[1]['id']}/monitoring",
        400,
        json={"expected_timeout_config_id": None, "timeout_minutes": 1},
    )
    assert missing["error"]["code"] == "PROFILE_MISSING"
    api(
        "PATCH",
        f"/nodes/{nodes[1]['id']}/monitoring",
        json={
            "expected_threshold_config_id": None,
            "thresholds": {"temperature": {"enabled": True, "lower": 18, "upper": 30}},
        },
    )
    invalid = api(
        "PATCH",
        config_path,
        422,
        json={
            "expected_threshold_config_id": None,
            "thresholds": {"temperature": {"enabled": True, "lower": 18.001, "upper": 30}},
        },
    )
    assert invalid["error"]["details"]["field"].endswith("lower")
    cfg = api(
        "PATCH",
        config_path,
        json={
            "expected_threshold_config_id": None,
            "expected_timeout_config_id": None,
            "timeout_minutes": 1,
            "thresholds": {"temperature": {"enabled": True, "lower": 18, "upper": 30}},
        },
    )
    assert cfg["timeout_state"] == "ACTIVE"
    event = int(time.time())

    def timed_sample(seq, temp, *, stamp=None):
        nonlocal event
        if stamp is None:
            event = wait_for(
                lambda: int(time.time()) if int(time.time()) > event else None,
                "next Event Time",
            )
            stamp = event
        sample = record(seq, stamp=stamp, temp=temp)
        outcome(sync(sample), "STORED")
        return sample

    def evaluated():
        return dashboard()["nodes"][0]["evaluation"]["status"] == "UP_TO_DATE"

    timed_sample(7, 18)
    timed_sample(8, 30)
    wait_for(evaluated, "threshold boundaries evaluated")
    assert episode("THRESHOLD") is None
    timed_sample(9, 17)
    low = wait_for(lambda: episode("THRESHOLD"), "LOW")
    assert low["direction"] == "LOW"
    timed_sample(10, 35)
    high = wait_for(
        lambda: (alert := episode("THRESHOLD")) and alert["direction"] == "HIGH" and alert,
        "HIGH",
    )
    assert alert_detail(low)["end_reason"] == "DIRECTION_CHANGED"
    ack_path = f"/alerts/{high['id']}/acknowledgements"
    ack_payload = {
        "acknowledgement_version": high["acknowledgement_version"],
        "viewed_revision_no": high["current_revision_no"],
    }
    api("POST", ack_path, 201, json=ack_payload)
    audit = api(
        "GET",
        f"/alerts/{high['id']}",
        params={
            "audit_kind": "acknowledgements",
            "acknowledgement_version": ack_payload["acknowledgement_version"],
        },
    )
    assert len(audit["audit"]["items"]) == 1
    api("POST", ack_path, json=ack_payload)
    assert alert_detail(high)["acknowledged"] and alert_detail(high)["lifecycle_status"] == "OPEN"
    timed_sample(11, 25)
    wait_for(lambda: alert_detail(high)["end_reason"] == "RECOVERED", "threshold recovery")
    timed_sample(12, 35, stamp=event - 1)
    wait_for(evaluated, "late replay")
    assert alert_detail(high)["lifecycle_status"] == "CLOSED"
    opened = timed_sample(13, 35)
    high = wait_for(lambda: episode("THRESHOLD"), "open threshold before disable")
    live_config = api("GET", config_path)
    api(
        "PATCH",
        config_path,
        json={
            "expected_threshold_config_id": live_config["threshold_config_id"],
            "thresholds": {"temperature": {"enabled": False}},
        },
    )
    wait_for(lambda: alert_detail(high)["end_reason"] == "THRESHOLD_DISABLED", "disable threshold")

    # E2E-06: live worker wait, duplicate leaves TIMEOUT open, new sample closes it.
    timeout = wait_for(lambda: episode("TIMEOUT"), "timeout after silence", timeout=75)
    snapshot = runtime_snapshot()
    outcome(sync(opened), "ALREADY_EXISTS")
    assert runtime_snapshot() == snapshot and alert_detail(timeout)["lifecycle_status"] == "OPEN"
    assert dashboard()["nodes"][0]["current"]["measurement"]["identity"]["seq"] == "13"
    outcome(sync(record(14, temp=26, stamp=int(time.time()))), "STORED")
    wait_for(lambda: alert_detail(timeout)["end_reason"] == "NEW_DATA_STORED", "timeout recovery")

    # E2E-07: export the original report after more data arrives, then revoke web access.
    report = api("POST", "/reports/measurements", json={"node_id": nodes[0]["id"]})
    assert report["N_total"] == "13" and report["rows"][0]["min"] == "0"
    payload = {"snapshot_token": report["snapshot_token"]}
    csv_path = "/api/v1/reports/measurements/csv"
    first = web.post(csv_path, json=payload)
    assert first.status_code == 200 and first.content.startswith(b"\xef\xbb\xbf")
    rows = list(csv.DictReader(first.content.decode("utf-8-sig").splitlines()))
    assert [row["metric"] for row in rows] == METRICS
    assert all(len(row) == 16 and row["total_records"] == report["N_total"] for row in rows)
    for exported, summary in zip(rows, report["rows"], strict=True):
        assert exported["valid_count"] == summary["n_valid"]
        assert exported["invalid_count"] == summary["n_invalid"]
        assert [exported[k] for k in ("min", "max", "avg")] == [
            summary[k] or "" for k in ("min", "max", "avg")
        ]
    outcome(sync(record(15, temp=21, stamp=int(time.time()))), "STORED")
    second = api("POST", "/reports/measurements", json={"node_id": nodes[0]["id"]})
    assert int(second["N_total"]) == int(report["N_total"]) + 1
    assert web.post(csv_path, json=payload).content == first.content

    receiving(gateway_path, False)
    for node, path in zip(nodes, zone_paths, strict=True):
        receiving(f"/nodes/{node['id']}", False)
        area_action(path, "archive")
    area_action(farm_path, "archive")
    history = api("GET", "/alerts", params={"farm_id": farm["id"], "view": "history"})
    assert {high["id"], timeout["id"]}.issubset({row["id"] for row in history["items"]})
    assert api("GET", f"{history_path}/current")["measurement"]["identity"]["seq"] == "15"
    area_action(farm_path, "restore")
    for path in zone_paths:
        area_action(path, "restore")
    api("POST", "/auth/logout", 204)
    api("GET", "/dashboard", 401, params={"farm_id": farm["id"]})
