"""Local HTTP and WebSocket entry points for the M0 backend."""

from collections.abc import Callable

from fastapi import FastAPI, Request, WebSocket
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, ConfigDict
from starlette.background import BackgroundTask
from starlette.responses import JSONResponse, Response

from backend.config import PROTOCOL_VERSION, Settings
from backend.security import TOKEN_HEADER, host_allowed, valid_token
from backend.ws import ShutdownReason, WindowConnections


class ShutdownRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    reason: ShutdownReason = "app_exit"


def create_app(
    settings: Settings, active_pack_id: str, request_exit: Callable[[], None]
) -> CORSMiddleware:
    app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)
    windows = WindowConnections(settings, active_pack_id)

    @app.middleware("http")
    async def authenticate(request: Request, call_next):
        origins = request.headers.getlist("origin")
        if not host_allowed(request.headers) or (
            origins and (len(origins) != 1 or origins[0] not in settings.origins)
        ):
            return JSONResponse({"detail": "Host or origin is not allowed"}, status_code=403)
        if request.method == "OPTIONS":
            return Response(status_code=204)
        tokens = request.headers.getlist(TOKEN_HEADER)
        if len(tokens) != 1 or not valid_token(tokens[0], settings.auth_token):
            return JSONResponse({"detail": "Invalid or missing DAAM token"}, status_code=401)
        return await call_next(request)

    @app.exception_handler(RequestValidationError)
    async def invalid_request(request: Request, error: RequestValidationError):
        return JSONResponse({"detail": "Invalid request body"}, status_code=422)

    @app.get("/health")
    async def health():
        return {
            "status": "shutting_down" if windows.stopping else "ok",
            "protocol_version": PROTOCOL_VERSION,
            "llm_mode": settings.llm_mode,
        }

    async def finish_shutdown(reason: ShutdownReason) -> None:
        try:
            await windows.close_all(reason)
        finally:
            request_exit()

    @app.post("/internal/shutdown")
    async def shutdown(body: ShutdownRequest):
        if windows.stopping:
            return JSONResponse({"status": "shutting_down"}, status_code=202)
        windows.stopping = True
        return JSONResponse(
            {"status": "shutting_down"},
            status_code=202,
            background=BackgroundTask(finish_shutdown, body.reason),
        )

    @app.websocket("/ws")
    async def window_connection(socket: WebSocket):
        await windows.handle(socket)

    # Wrap the completed app so even ServerErrorMiddleware responses get CORS.
    return CORSMiddleware(
        app,
        allow_origins=settings.origins,
        allow_methods=["GET", "POST", "OPTIONS"],
        allow_headers=[TOKEN_HEADER, "Content-Type"],
    )
