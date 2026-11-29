"""Local workspace persistence; one backend process owns this directory."""

import json
import os
import threading
from collections.abc import Callable
from contextlib import contextmanager
from pathlib import Path
from uuid import UUID, uuid4

from app.core.errors import WebError

MAX_FILE_BYTES = 2 * 1024 * 1024
MAX_WORKSPACES_PER_ADMIN = 20
MAX_QUEUE_ENTRIES = 500


def _workspace_id(raw: str) -> str:
    try:
        parsed = UUID(raw)
    except (TypeError, ValueError):
        raise WebError(404, "WORKSPACE_NOT_FOUND", "Không tìm thấy workspace") from None
    if parsed.version != 4 or str(parsed) != raw:
        raise WebError(404, "WORKSPACE_NOT_FOUND", "Không tìm thấy workspace")
    return raw


class WorkspaceStore:
    def __init__(self, root: Path):
        self.root = root
        self._lock = threading.RLock()
        self._writers: dict[str, threading.RLock] = {}

    @contextmanager
    def writer(self, workspace_id: str):
        _workspace_id(workspace_id)
        with self._lock:
            lock = self._writers.setdefault(workspace_id, threading.RLock())
        if not lock.acquire(blocking=False):
            raise WebError(409, "WORKSPACE_BUSY", "Workspace đang có thao tác ghi")
        try:
            yield
        finally:
            lock.release()

    def _path(self, workspace_id: str) -> Path:
        if self.root.is_symlink():
            raise WebError(503, "WORKSPACE_DAMAGED", "Thư mục workspace không an toàn")
        return self.root / f"{_workspace_id(workspace_id)}.json"

    def _read(self, path: Path) -> dict:
        if path.is_symlink() or not path.is_file():
            raise WebError(404, "WORKSPACE_NOT_FOUND", "Không tìm thấy workspace")
        if path.stat().st_size > MAX_FILE_BYTES:
            raise WebError(503, "WORKSPACE_DAMAGED", "Workspace vượt giới hạn")
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
            if not isinstance(data, dict) or data.get("id") != path.stem:
                raise ValueError("Invalid workspace")
            return data
        except (OSError, UnicodeError, ValueError):
            raise WebError(503, "WORKSPACE_DAMAGED", "Không đọc được workspace") from None

    def get(self, workspace_id: str, owner_id: str) -> dict:
        with self._lock:
            data = self._read(self._path(workspace_id))
            if data.get("owner_admin_id") != owner_id:
                raise WebError(404, "WORKSPACE_NOT_FOUND", "Không tìm thấy workspace")
            return data

    def list(self, owner_id: str) -> list[dict]:
        with self._lock:
            if self.root.is_symlink():
                raise WebError(503, "WORKSPACE_DAMAGED", "Thư mục workspace không an toàn")
            if not self.root.is_dir():
                return []
            result = []
            for path in self.root.glob("*.json"):
                try:
                    _workspace_id(path.stem)
                except WebError:
                    continue
                data = self._read(path)
                if data.get("owner_admin_id") == owner_id:
                    result.append(data)
            return sorted(result, key=lambda item: (item["created_at"], item["id"]))

    def create(self, owner_id: str, data: dict) -> dict:
        with self._lock:
            if len(self.list(owner_id)) >= MAX_WORKSPACES_PER_ADMIN:
                raise WebError(409, "WORKSPACE_LIMIT_REACHED", "Đã đạt giới hạn workspace")
            data = {**data, "id": str(uuid4()), "owner_admin_id": owner_id}
            self._write(data)
            return data

    def _write(self, data: dict) -> None:
        path = self._path(data["id"])
        self.root.mkdir(parents=True, exist_ok=True, mode=0o700)
        raw = json.dumps(data, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        if len(raw) > MAX_FILE_BYTES:
            raise WebError(409, "WORKSPACE_LIMIT_REACHED", "Workspace vượt giới hạn")
        temp = path.with_suffix(f".{uuid4().hex}.tmp")
        try:
            with os.fdopen(os.open(temp, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "wb") as out:
                out.write(raw)
                out.flush()
                os.fsync(out.fileno())
            os.replace(temp, path)
        finally:
            temp.unlink(missing_ok=True)

    def update(self, workspace_id: str, owner_id: str, change: Callable[[dict], None]) -> dict:
        with self.writer(workspace_id), self._lock:
            data = self.get(workspace_id, owner_id)
            change(data)
            self._write(data)
            return data

    def recover(self, workspace_id: str, owner_id: str) -> dict:
        try:
            with self.writer(workspace_id), self._lock:
                data = self.get(workspace_id, owner_id)
                if data["operations"] and data["operations"][-1]["state"] == "IN_FLIGHT":
                    data["operations"][-1]["state"] = "UNCERTAIN"
                    data["operations"][-1]["error_code"] = "WEB_RESPONSE_UNKNOWN"
                    self._write(data)
                return data
        except WebError as exc:
            if exc.code != "WORKSPACE_BUSY":
                raise
            return self.get(workspace_id, owner_id)
