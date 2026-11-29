from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse

from app.core.errors import WebError
from app.core.web import check_request_shape, require_json_mutation
from app.modules.simulator.schemas import (
    EmptyAction,
    RecordCopy,
    RecordEnqueue,
    ScenarioCheckUpdate,
    SendRequest,
    TimeoutClockStart,
    WorkspaceCreate,
)

router = APIRouter(prefix="/api/v1/simulator", tags=["simulator"])


def _mutation_guard(request: Request) -> None:
    require_json_mutation(request)
    if request.headers.get("x-hq-client") != "web":
        raise WebError(403, "CSRF_INVALID", "Client không hợp lệ")


@router.get("/capabilities")
def capabilities(request: Request):
    check_request_shape(request, set())
    return request.app.state.simulator.capabilities(request.cookies.get("hq_session"))


@router.get("/workspaces")
def list_workspaces(request: Request):
    check_request_shape(request, set())
    return request.app.state.simulator.list_workspaces(request.cookies.get("hq_session"))


@router.post("/workspaces")
def create_workspace(body: WorkspaceCreate, request: Request):
    _mutation_guard(request)
    result = request.app.state.simulator.create_workspace(
        request.cookies.get("hq_session"), request.headers.get("x-csrf-token"), body
    )
    return JSONResponse(
        result,
        status_code=201,
        headers={"Location": f"/api/v1/simulator/workspaces/{result['id']}"},
    )


@router.get("/workspaces/{workspace_id}")
def get_workspace(workspace_id: str, request: Request):
    check_request_shape(request, set())
    return request.app.state.simulator.get_workspace(
        request.cookies.get("hq_session"), workspace_id
    )


@router.post("/workspaces/{workspace_id}/records")
def enqueue_record(workspace_id: str, body: RecordEnqueue, request: Request):
    _mutation_guard(request)
    result = request.app.state.simulator.enqueue_record(
        request.cookies.get("hq_session"),
        request.headers.get("x-csrf-token"),
        workspace_id,
        body,
    )
    return JSONResponse(result, status_code=201)


@router.post("/workspaces/{workspace_id}/send", status_code=202)
def send(workspace_id: str, body: SendRequest, request: Request):
    _mutation_guard(request)
    return request.app.state.simulator.send(
        request.cookies.get("hq_session"),
        request.headers.get("x-csrf-token"),
        workspace_id,
        body,
    )


@router.get("/workspaces/{workspace_id}/operations/{operation_id}")
def get_operation(workspace_id: str, operation_id: str, request: Request):
    check_request_shape(request, set())
    return request.app.state.simulator.get_operation(
        request.cookies.get("hq_session"), workspace_id, operation_id
    )


@router.post("/workspaces/{workspace_id}/records/{entry_id}/copies")
def copy_record(workspace_id: str, entry_id: str, body: RecordCopy, request: Request):
    _mutation_guard(request)
    result = request.app.state.simulator.copy_record(
        request.cookies.get("hq_session"),
        request.headers.get("x-csrf-token"),
        workspace_id,
        entry_id,
        body,
    )
    return JSONResponse(result, status_code=201)


@router.get("/scenarios")
def scenarios(request: Request):
    check_request_shape(request, set())
    return request.app.state.simulator.scenarios(request.cookies.get("hq_session"))


@router.patch("/workspaces/{workspace_id}/checks/{scenario_id}/{step_id}")
def update_check(
    workspace_id: str,
    scenario_id: str,
    step_id: str,
    body: ScenarioCheckUpdate,
    request: Request,
):
    _mutation_guard(request)
    return request.app.state.simulator.update_check(
        request.cookies.get("hq_session"),
        request.headers.get("x-csrf-token"),
        workspace_id,
        scenario_id,
        step_id,
        body,
    )


@router.post("/workspaces/{workspace_id}/timeline/replay")
def start_replay_timeline(workspace_id: str, body: EmptyAction, request: Request):
    _mutation_guard(request)
    return request.app.state.simulator.start_replay_timeline(
        request.cookies.get("hq_session"), request.headers.get("x-csrf-token"), workspace_id
    )


@router.post("/workspaces/{workspace_id}/timeline/timeout")
def start_timeout_clock(workspace_id: str, body: TimeoutClockStart, request: Request):
    _mutation_guard(request)
    return request.app.state.simulator.start_timeout_clock(
        request.cookies.get("hq_session"),
        request.headers.get("x-csrf-token"),
        workspace_id,
        body,
    )
