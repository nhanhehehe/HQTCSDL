from pydantic import field_validator

from app.core.schemas import WebModel
from app.modules.devices.schemas import identity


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
