"""Authenticated local HTTP and WebSocket entry points."""

import asyncio
import re
from collections.abc import Callable
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Annotated

from fastapi import FastAPI, HTTPException, Request, WebSocket
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, ConfigDict, Field
from starlette.background import BackgroundTask
from starlette.datastructures import Headers
from starlette.responses import FileResponse, JSONResponse, Response

from backend.ai_runtime.adapter import LLMProviderAdapter
from backend.ai_runtime.chat import ChatService
from backend.config import PROTOCOL_VERSION, Settings
from backend.core.db import Database
from backend.core.secrets import SecretsUnavailable
from backend.ops.routes import Operations
from backend.persona_memory.packs import (
    IMAGE_TYPES,
    PACK_ID_PATTERN,
    REPO_ROOT,
    discover_packs,
    pack_file,
)
from backend.security import TOKEN_HEADER, host_allowed, valid_token
from backend.today.routes import today_router
from backend.today.service import TodayService
from backend.ws import ShutdownReason, WindowConnections


class ShutdownRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    reason: ShutdownReason = "app_exit"


class SetActivePackRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    pack_id: Annotated[str, Field(pattern=PACK_ID_PATTERN)]


def local_transport_allowed(headers: Headers, allowed_origins: tuple[str, ...]) -> bool:
    origins = headers.getlist("origin")
    return host_allowed(headers) and (
        not origins or (len(origins) == 1 and origins[0] in allowed_origins)
    )


class LocalCORS(CORSMiddleware):
    def preflight_response(self, request_headers: Headers) -> Response:
        # CORS short-circuits browser preflights before FastAPI's authentication runs.
        if not local_transport_allowed(request_headers, self.allow_origins):
            response = JSONResponse({"detail": "Host or origin is not allowed"}, status_code=403)
            origins = request_headers.getlist("origin")
            if len(origins) == 1 and self.is_allowed_origin(origins[0]):
                self.allow_explicit_origin(response.headers, origins[0])
            return response
        return super().preflight_response(request_headers)


def create_app(
    settings: Settings,
    database: Database,
    request_exit: Callable[[], None],
    *,
    repo_root: Path = REPO_ROOT,
) -> CORSMiddleware:
    packs = discover_packs(repo_root)
    available = {pack.id: pack for pack in packs if pack.manifest is not None}
    stored_pack_id = database.get_state("active_pack_id")
    active = available.get(stored_pack_id) if isinstance(stored_pack_id, str) else None
    if active is None and available:
        active = next(iter(available.values()))
        database.set_state("active_pack_id", active.id)
    adapter = LLMProviderAdapter(settings, database)
    windows = WindowConnections(settings, active)
    chat = ChatService(database, adapter, windows)
    ops = Operations(settings, database, chat, packs)

    @asynccontextmanager
    async def lifespan(_app):
        backup = asyncio.create_task(asyncio.to_thread(ops.startup_backup))
        try:
            yield
        finally:
            await chat.shutdown()
            await backup

    app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None, lifespan=lifespan)
    app.include_router(chat.router())
    app.include_router(ops.router())
    app.include_router(today_router(TodayService(database), windows))

    @app.exception_handler(SecretsUnavailable)
    async def keyring_unavailable(_request, _error):
        return JSONResponse({"detail": "Credential store unavailable"}, status_code=503)

    @app.middleware("http")
    async def authenticate(request: Request, call_next):
        if not local_transport_allowed(request.headers, settings.origins):
            return JSONResponse({"detail": "Host or origin is not allowed"}, status_code=403)
        if request.method == "OPTIONS":
            return Response(status_code=204)
        tokens = request.headers.getlist(TOKEN_HEADER)
        if len(tokens) != 1 or not valid_token(tokens[0], settings.auth_token):
            return JSONResponse({"detail": "Invalid or missing DAAM token"}, status_code=401)
        return await call_next(request)

    @app.exception_handler(RequestValidationError)
    async def invalid_request(request: Request, error: RequestValidationError):
        if request.scope.get("endpoint") is set_active_pack and any(
            issue["type"] == "json_invalid" for issue in error.errors()
        ):
            return JSONResponse({"detail": "Malformed JSON request body"}, status_code=400)
        return JSONResponse({"detail": "Invalid request body"}, status_code=422)

    @app.get("/health")
    async def health():
        return {
            "status": "shutting_down" if windows.stopping else "ok",
            "protocol_version": PROTOCOL_VERSION,
            "llm_mode": settings.llm_mode,
            "active_provider": adapter.active_provider,
            "safe_mode": settings.safe_mode,
            "kill_switch_mode": adapter.kill_switch,
            "active_pack_id": windows.active_pack_id,
        }

    @app.get("/api/v1/packs")
    async def list_packs():
        active_pack_id = windows.active_pack_id
        return {
            "active_pack_id": active_pack_id,
            "packs": [pack.summary(active_pack_id) for pack in packs],
        }

    @app.post("/api/v1/packs/active")
    async def set_active_pack(body: SetActivePackRequest):
        pack = available.get(body.pack_id)
        if pack is None:
            if any(entry.id == body.pack_id for entry in packs):
                raise HTTPException(422, "Character pack failed validation")
            raise HTTPException(404, "Character pack not found")
        previous = await windows.switch_pack(pack, database)
        return {"active_pack_id": pack.id, "previous_pack_id": previous, "manifest": pack.manifest}

    @app.get("/api/v1/packs/{pack_id}/assets/{asset_path:path}")
    def get_asset(pack_id: str, asset_path: str):
        if not re.fullmatch(PACK_ID_PATTERN, pack_id):
            raise HTTPException(400, "Invalid character pack id")
        pack = available.get(pack_id)
        if pack is None:
            raise HTTPException(404, "Character pack not found")
        try:
            path = pack_file(pack.root, asset_path)
        except ValueError as error:
            raise HTTPException(400, "Invalid character pack asset path") from error
        except OSError as error:
            raise HTTPException(404, "Character pack asset not found") from error
        media_type = IMAGE_TYPES.get(path.suffix.lower())
        if media_type is None:
            raise HTTPException(404, "Character pack image not found")
        return FileResponse(
            path,
            media_type=media_type,
            headers={
                "Cache-Control": "no-store",
                "X-Content-Type-Options": "nosniff",
                "Content-Security-Policy": "sandbox; default-src 'none'",
            },
        )

    async def finish_shutdown(reason: ShutdownReason) -> None:
        try:
            await chat.shutdown()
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
        await windows.handle(socket, ops.window_health)

    # Wrap the completed app so even ServerErrorMiddleware responses get CORS.
    return LocalCORS(
        app,
        allow_origins=settings.origins,
        allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
        allow_headers=[TOKEN_HEADER, "Content-Type"],
    )
