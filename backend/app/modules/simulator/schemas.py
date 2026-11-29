import math
from typing import Literal

from pydantic import SecretStr, field_validator, model_validator

from app.core.schemas import WebModel
from app.modules.devices.schemas import code, identity


class WorkspaceCreate(WebModel):
    farm_id: str
    gateway_id: str
    name: str

    _farm = field_validator("farm_id")(identity)
    _gateway = field_validator("gateway_id")(identity)

    @field_validator("name")
    @classmethod
    def valid_name(cls, value: str) -> str:
        name = value.strip()
        if not 1 <= len(name) <= 80:
            raise ValueError("Workspace name must be 1-80 characters")
        return name


MAX_SAFE_WEB_INTEGER = 9_007_199_254_740_991
MAX_EPOCH_SECONDS = 253_402_300_799


class MetricDraft(WebModel):
    value: int | float | None
    status: Literal["OK", "READ_ERROR", "INVALID_VALUE"]

    @field_validator("value")
    @classmethod
    def finite_value(cls, value: int | float | None) -> int | float | None:
        if isinstance(value, float) and not math.isfinite(value):
            raise ValueError("Metric value must be finite")
        return value

    @model_validator(mode="after")
    def consistent_value(self):
        if self.status == "OK" and self.value is None:
            raise ValueError("OK requires a value")
        if self.status != "OK" and self.value is not None:
            raise ValueError("Sensor error requires value=null")
        return self


class FiveMetrics(WebModel):
    temperature: MetricDraft
    airHumidity: MetricDraft
    pressure: MetricDraft
    light: MetricDraft
    soilMoisture: MetricDraft


class MeasurementDraft(WebModel):
    device_id: str
    boot_id: int
    seq: int
    t_node: int | None
    time_status: Literal["VALID", "UNKNOWN"]
    recv_time: int
    rssi: int | float | None = None
    measurements: FiveMetrics

    _device = field_validator("device_id")(code)

    @field_validator("rssi")
    @classmethod
    def finite_rssi(cls, value: int | float | None) -> int | float | None:
        if isinstance(value, float) and not math.isfinite(value):
            raise ValueError("RSSI must be finite")
        return value

    @field_validator("boot_id")
    @classmethod
    def valid_boot_id(cls, value: int) -> int:
        if not 0 <= value <= MAX_SAFE_WEB_INTEGER:
            raise ValueError("boot_id outside safe web integer range")
        return value

    @field_validator("seq")
    @classmethod
    def valid_seq(cls, value: int) -> int:
        if not 1 <= value <= MAX_SAFE_WEB_INTEGER:
            raise ValueError("seq outside safe web integer range")
        return value

    @field_validator("t_node", "recv_time")
    @classmethod
    def valid_epoch(cls, value: int | None) -> int | None:
        if value is not None and not 0 <= value <= MAX_EPOCH_SECONDS:
            raise ValueError("Timestamp outside supported epoch range")
        return value

    @model_validator(mode="after")
    def consistent_time(self):
        if self.time_status == "VALID" and self.t_node is None:
            raise ValueError("VALID requires t_node")
        if self.time_status == "UNKNOWN" and self.t_node is not None:
            raise ValueError("UNKNOWN requires t_node=null")
        return self


class RecordEnqueue(WebModel):
    record: MeasurementDraft
    priority: Literal["online", "backlog"] = "online"


class SendRequest(WebModel):
    api_key: SecretStr
    max_batch_size: int = 50
    simulate_lost_response: bool = False

    @field_validator("max_batch_size")
    @classmethod
    def valid_batch_size(cls, value: int) -> int:
        if not 1 <= value <= 50:
            raise ValueError("max_batch_size must be 1..50")
        return value

    @field_validator("api_key")
    @classmethod
    def non_empty_key(cls, value: SecretStr) -> SecretStr:
        raw = value.get_secret_value()
        if not raw or len(raw) > 256 or not raw.isascii() or any(ord(char) < 33 for char in raw):
            raise ValueError("api_key must be a non-empty printable ASCII token")
        return value


class ConflictPatch(WebModel):
    measurements: dict[
        Literal["temperature", "airHumidity", "pressure", "light", "soilMoisture"], MetricDraft
    ]

    @field_validator("measurements")
    @classmethod
    def one_metric(cls, value: dict) -> dict:
        if len(value) != 1:
            raise ValueError("Change exactly one metric for a conflict")
        return value


class RecordCopy(WebModel):
    mode: Literal["identical", "conflict"]
    patch: ConflictPatch | None = None

    @model_validator(mode="after")
    def consistent_patch(self):
        if self.mode == "identical" and self.patch is not None:
            raise ValueError("Identical copy cannot have a patch")
        if self.mode == "conflict" and self.patch is None:
            raise ValueError("Conflict copy requires a metric patch")
        return self


class ScenarioCheckUpdate(WebModel):
    status: Literal["PASS", "FAIL", "NOT_RUN"]
    note: str = ""

    @field_validator("note")
    @classmethod
    def valid_note(cls, value: str) -> str:
        if len(value) > 500:
            raise ValueError("Scenario note must be at most 500 characters")
        return value


class EmptyAction(WebModel):
    pass


class TimeoutClockStart(WebModel):
    wait_seconds: int

    @field_validator("wait_seconds")
    @classmethod
    def valid_wait(cls, value: int) -> int:
        if not 60 <= value <= 86_400:
            raise ValueError("wait_seconds must be between 60 and 86400")
        return value
