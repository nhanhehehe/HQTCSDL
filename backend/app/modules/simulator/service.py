"""Authenticated and DB-gated workspace operations."""

from copy import deepcopy
from dataclasses import asdict
from datetime import UTC, datetime
from pathlib import Path
from uuid import uuid4

from sqlalchemy import text

from app.core.config import BACKEND_DIR
from app.core.errors import WebError
from app.core.web import web_session_transaction
from app.modules.simulator.catalog import SCENARIOS, STEP_IDS
from app.modules.simulator.cli_bridge import GatewaySimulatorClient
from app.modules.simulator.queue import WorkspaceQueue
from app.modules.simulator.store import MAX_QUEUE_ENTRIES, WorkspaceStore

EXPECTED_SCHEMA_REVISION = "e7c4b6a10d53"


def _now() -> str:
    return datetime.now(UTC).isoformat(timespec="milliseconds").replace("+00:00", "Z")


class SimulatorService:
    def __init__(self, database, settings, worker, root: Path | None = None):
        self.database = database
        self.settings = settings
        self.worker = worker
        self.store = WorkspaceStore(root or BACKEND_DIR / ".simulator" / "workspaces")

    def _context(self, cookie: str | None, csrf: str | None = None, *, mutation: bool = False):
        # Chỉ giữ phiên SQL trong lúc xác minh. File và HTTP ingestion nằm ngoài transaction.
        with web_session_transaction(
            self.database,
            self.settings,
            cookie,
            csrf,
            require_csrf=mutation,
            lock_session=False,
        ) as (session, auth):
            name = session.execute(text("SELECT DB_NAME()")).scalar_one()
            reason = "READY"
            revision = None
            if not self.settings.simulator_enabled:
                reason = "FLAG_DISABLED"
            elif self.settings.env != "test":
                reason = "WRONG_ENV"
            elif (
                not self.settings.simulator_expect_database
                or name != self.settings.simulator_expect_database
            ):
                reason = "DB_MISMATCH"
            else:
                try:
                    revision = session.execute(
                        text("SELECT version_num FROM dbo.alembic_version")
                    ).scalar_one()
                except Exception:
                    reason = "SCHEMA_MISMATCH"
                if revision != EXPECTED_SCHEMA_REVISION:
                    reason = "SCHEMA_MISMATCH"
            return str(auth["admin_id"]), {
                "enabled": reason == "READY",
                "reason": reason,
                "database_name": name,
                "schema_revision": revision,
                "dataset_generation": self.settings.dataset_generation,
                "monitoring": self.worker.health_status(),
            }

    def capabilities(self, cookie):
        return self._context(cookie)[1]

    def _ready(self, cookie, csrf=None, *, mutation=False):
        owner, capabilities = self._context(cookie, csrf, mutation=mutation)
        if not capabilities["enabled"]:
            raise WebError(503, "SIMULATOR_UNAVAILABLE", "Simulator chưa sẵn sàng")
        return owner

    def list_workspaces(self, cookie):
        owner = self._ready(cookie)
        items = []
        for data in self.store.list(owner):
            items.append(self._summary(data))
        return {"items": items}

    def _summary(self, data):
        return {
            **{
                key: data[key]
                for key in (
                    "id",
                    "name",
                    "farm_id",
                    "gateway_id",
                    "gateway_code",
                    "owner_admin_id",
                    "dataset_generation",
                    "created_at",
                    "updated_at",
                )
            },
            "stale": data["dataset_generation"] != self.settings.dataset_generation,
            "counts": {
                "pending": len(data["pending"]),
                "quarantine": len(data["quarantine"]),
                "released": len(data["released"]),
            },
        }

    def _detail(self, data):
        return {
            **self._summary(data),
            "pending": data["pending"],
            "quarantine": data["quarantine"],
            "released": data["released"],
            "latest_operation": data["operations"][-1] if data["operations"] else None,
            "checks": data["checks"],
            "timeline": data.get(
                "timeline",
                {
                    "replay_anchor_epoch": None,
                    "timeout_started_at": None,
                    "timeout_wait_seconds": None,
                },
            ),
        }

    def get_workspace(self, cookie, workspace_id):
        owner = self._ready(cookie)
        return self._detail(self.store.recover(workspace_id, owner))

    def create_workspace(self, cookie, csrf, body):
        owner = self._ready(cookie, csrf, mutation=True)
        with web_session_transaction(self.database, self.settings, cookie) as (session, _):
            gateway = (
                session.execute(
                    text("SELECT gateway_code, farm_id FROM dbo.Gateway WHERE gateway_id = :id"),
                    {"id": int(body.gateway_id)},
                )
                .mappings()
                .first()
            )
            if gateway is None or str(gateway["farm_id"]) != body.farm_id:
                raise WebError(404, "GATEWAY_NOT_FOUND", "Gateway không thuộc Farm")
            gateway_code = str(gateway["gateway_code"])
        now = _now()
        data = self.store.create(
            owner,
            {
                "name": body.name,
                "farm_id": body.farm_id,
                "gateway_id": body.gateway_id,
                "gateway_code": gateway_code,
                "dataset_generation": self.settings.dataset_generation,
                "created_at": now,
                "updated_at": now,
                "pending": [],
                "quarantine": [],
                "released": [],
                "operations": [],
                "checks": [],
                "timeline": {
                    "replay_anchor_epoch": None,
                    "timeout_started_at": None,
                    "timeout_wait_seconds": None,
                },
            },
        )
        return self._detail(data)

    def enqueue_record(self, cookie, csrf, workspace_id, body):
        owner = self._ready(cookie, csrf, mutation=True)
        now = _now()
        entry = {
            "entry_id": uuid4().hex,
            "priority": body.priority,
            "record": body.record.model_dump(),
            "attempts": 0,
            "state": "pending",
            "created_at": now,
        }

        def add(data):
            if data["dataset_generation"] != self.settings.dataset_generation:
                raise WebError(409, "DATASET_GENERATION_CHANGED", "Workspace thuộc generation cũ")
            if len(data["pending"]) + len(data["quarantine"]) >= MAX_QUEUE_ENTRIES:
                raise WebError(409, "WORKSPACE_LIMIT_REACHED", "Queue đã đạt giới hạn")
            # Snapshot record chỉ được ghi sau khi người dùng xác nhận thêm.
            data["pending"].append(entry)
            data["updated_at"] = now

        self.store.update(workspace_id, owner, add)
        return entry

    def _check_gateway(self, cookie, workspace):
        with web_session_transaction(self.database, self.settings, cookie) as (session, _):
            gateway = (
                session.execute(
                    text("SELECT gateway_code, farm_id FROM dbo.Gateway WHERE gateway_id = :id"),
                    {"id": int(workspace["gateway_id"])},
                )
                .mappings()
                .first()
            )
            if (
                gateway is None
                or str(gateway["farm_id"]) != workspace["farm_id"]
                or gateway["gateway_code"] != workspace["gateway_code"]
            ):
                raise WebError(409, "GATEWAY_CONTEXT_CHANGED", "Gateway không còn khớp workspace")

    def send(self, cookie, csrf, workspace_id, body):
        owner = self._ready(cookie, csrf, mutation=True)
        with self.store.writer(workspace_id):
            workspace = self.store.get(workspace_id, owner)
            if workspace["dataset_generation"] != self.settings.dataset_generation:
                raise WebError(409, "DATASET_GENERATION_CHANGED", "Workspace thuộc generation cũ")
            if not workspace["pending"]:
                raise WebError(409, "QUEUE_EMPTY", "Queue không có bản chờ gửi")
            if workspace["operations"] and workspace["operations"][-1]["state"] == "IN_FLIGHT":
                raise WebError(409, "OPERATION_UNCERTAIN", "Tải lại operation trước khi gửi")
            self._check_gateway(cookie, workspace)

            queue = WorkspaceQueue(workspace)
            operation = {
                "id": uuid4().hex,
                "workspace_id": workspace_id,
                "state": "IN_FLIGHT",
                "created_at": _now(),
                "finished_at": None,
                "sent_entry_ids": [],
                "http_status": None,
                "sent_count": 0,
                "released": 0,
                "kept_pending": 0,
                "quarantined": 0,
                "error_code": None,
                "retry_after_seconds": None,
                "records": [],
            }

            def before_send(batch):
                operation["sent_entry_ids"] = [entry["entry_id"] for entry in batch]
                operation["sent_count"] = len(batch)

                def begin(data):
                    queue.write_into(data)
                    data["operations"].append(operation)
                    data["operations"] = data["operations"][-100:]
                    data["updated_at"] = _now()

                # Operation phải nằm trên đĩa trước khi request ingestion rời process.
                self.store.update(workspace_id, owner, begin)

            client = GatewaySimulatorClient(
                base_url=self.settings.simulator_ingestion_base_url,
                gateway_id=workspace["gateway_code"],
                api_key=body.api_key.get_secret_value(),
                store=queue,
                max_batch_size=body.max_batch_size,
            )
            result = client.sync_once(
                simulate_lost_response=body.simulate_lost_response,
                before_send=before_send,
            )
            safe_result = asdict(result)
            operation.update(
                {
                    key: safe_result[key]
                    for key in (
                        "http_status",
                        "sent_count",
                        "released",
                        "kept_pending",
                        "quarantined",
                        "error_code",
                        "retry_after_seconds",
                    )
                }
            )
            operation["records"] = [
                {"entry_id": operation["sent_entry_ids"][row["index"]], **row}
                for row in safe_result["records"]
            ]
            operation["state"] = (
                "UNCERTAIN"
                if result.error_code in {"NETWORK_ERROR", "LOST_RESPONSE", "INVALID_RESPONSE_JSON"}
                else "COMPLETED"
            )
            operation["finished_at"] = _now()

            def finish(data):
                queue.write_into(data)
                data["operations"][-1] = operation
                data["updated_at"] = operation["finished_at"]

            self.store.update(workspace_id, owner, finish)
            return operation

    def get_operation(self, cookie, workspace_id, operation_id):
        owner = self._ready(cookie)
        data = self.store.recover(workspace_id, owner)
        for operation in data["operations"]:
            if operation["id"] == operation_id:
                return operation
        raise WebError(404, "OPERATION_NOT_FOUND", "Không tìm thấy operation")

    def copy_record(self, cookie, csrf, workspace_id, entry_id, body):
        owner = self._ready(cookie, csrf, mutation=True)
        now = _now()
        copied = None

        def add_copy(data):
            nonlocal copied
            if data["dataset_generation"] != self.settings.dataset_generation:
                raise WebError(409, "DATASET_GENERATION_CHANGED", "Workspace thuộc generation cũ")
            if len(data["pending"]) + len(data["quarantine"]) >= MAX_QUEUE_ENTRIES:
                raise WebError(409, "WORKSPACE_LIMIT_REACHED", "Queue đã đạt giới hạn")
            source = next(
                (
                    item
                    for kind in ("pending", "quarantine", "released")
                    for item in data[kind]
                    if item["entry_id"] == entry_id
                ),
                None,
            )
            if source is None:
                raise WebError(404, "RECORD_NOT_FOUND", "Không tìm thấy bản đo")
            record = deepcopy(source["record"])
            if body.mode == "conflict":
                for code, metric in body.patch.measurements.items():
                    record["measurements"][code] = metric.model_dump()
                if record == source["record"]:
                    raise WebError(400, "INPUT_INVALID", "Bản xung đột phải khác nội dung gốc")
            copied = {
                "entry_id": uuid4().hex,
                "priority": source["priority"],
                "record": record,
                "attempts": 0,
                "state": "pending",
                "created_at": now,
            }
            data["pending"].append(copied)
            data["updated_at"] = now

        self.store.update(workspace_id, owner, add_copy)
        return copied

    def scenarios(self, cookie):
        self._ready(cookie)
        return {"items": SCENARIOS}

    def update_check(self, cookie, csrf, workspace_id, scenario_id, step_id, body):
        owner = self._ready(cookie, csrf, mutation=True)
        if (scenario_id, step_id) not in STEP_IDS:
            raise WebError(404, "SCENARIO_NOT_FOUND", "Không tìm thấy bước kiểm tra")
        now = _now()
        check = {
            "scenario_id": scenario_id,
            "step_id": step_id,
            "status": body.status,
            "note": body.note,
            "updated_at": now,
        }

        def save(data):
            if data["dataset_generation"] != self.settings.dataset_generation:
                raise WebError(409, "DATASET_GENERATION_CHANGED", "Workspace thuộc generation cũ")
            data["checks"] = [
                item
                for item in data["checks"]
                if (item["scenario_id"], item["step_id"]) != (scenario_id, step_id)
            ]
            data["checks"].append(check)
            data["updated_at"] = now

        self.store.update(workspace_id, owner, save)
        return check

    def start_replay_timeline(self, cookie, csrf, workspace_id):
        owner = self._ready(cookie, csrf, mutation=True)
        anchor = int(datetime.now(UTC).timestamp()) - 5

        def save(data):
            if data["dataset_generation"] != self.settings.dataset_generation:
                raise WebError(409, "DATASET_GENERATION_CHANGED", "Workspace thuộc generation cũ")
            data.setdefault("timeline", {})["replay_anchor_epoch"] = anchor
            data["updated_at"] = _now()

        data = self.store.update(workspace_id, owner, save)
        return self._detail(data)["timeline"]

    def start_timeout_clock(self, cookie, csrf, workspace_id, body):
        owner = self._ready(cookie, csrf, mutation=True)
        started_at = _now()

        def save(data):
            if data["dataset_generation"] != self.settings.dataset_generation:
                raise WebError(409, "DATASET_GENERATION_CHANGED", "Workspace thuộc generation cũ")
            timeline = data.setdefault("timeline", {})
            timeline["timeout_started_at"] = started_at
            timeline["timeout_wait_seconds"] = body.wait_seconds
            data["updated_at"] = started_at

        data = self.store.update(workspace_id, owner, save)
        return self._detail(data)["timeline"]
