"""Authenticated window connections and the M0 WebSocket messages."""

import asyncio
from contextlib import suppress
from dataclasses import dataclass, field
from datetime import UTC, datetime
from typing import Annotated, Literal
from uuid import uuid4

from fastapi import WebSocket, WebSocketDisconnect
from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, TypeAdapter

from backend.config import PROTOCOL_VERSION, TOKEN_PATTERN, Settings
from backend.security import host_allowed, valid_token

Window = Literal["pet", "bubble", "workbench"]
ShutdownReason = Literal["app_exit", "restart", "panic"]
NonemptyText = Annotated[str, Field(min_length=1)]
FORBIDDEN_QUERY_PARAMS = {"token", "auth", "access_token", "x-daam-token"}
AUTH_TIMEOUT = 3


def timestamp() -> str:
    return datetime.now(UTC).isoformat()


class Frame(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)


class Auth(Frame):
    type: Literal["auth"]
    token: Annotated[str, Field(repr=False, pattern=TOKEN_PATTERN)]
    window: Window
    client_id: NonemptyText = ""


class Ping(Frame):
    type: Literal["ping"]
    ts: AwareDatetime = Field(default_factory=lambda: datetime.now(UTC))


class WindowReady(Frame):
    type: Literal["window.ready"]
    window: Window


class StateSyncRequest(Frame):
    type: Literal["state.sync_request"]
    request_id: NonemptyText = ""


class PetInteract(Frame):
    type: Literal["pet.interact"]
    action: Literal["poke", "click", "double_click", "drag_start", "drag_end"]
    request_id: NonemptyText = ""


class BubbleAction(Frame):
    type: Literal["bubble.action"]
    bubble_id: NonemptyText
    action_id: NonemptyText
    request_id: NonemptyText = ""


ClientFrame = TypeAdapter(
    Annotated[
        Ping | WindowReady | StateSyncRequest | PetInteract | BubbleAction,
        Field(discriminator="type"),
    ]
)


async def receive_text(socket: WebSocket) -> str:
    event = await socket.receive()
    if event["type"] == "websocket.disconnect":
        raise WebSocketDisconnect(event["code"])
    if (text := event.get("text")) is None:
        raise ValueError("a text frame is required")
    return text


@dataclass(eq=False)
class Peer:
    socket: WebSocket
    lock: asyncio.Lock = field(default_factory=asyncio.Lock)
    authenticated: bool = False
    closed: bool = False

    async def send(self, message: dict, *, auth_ok: bool = False) -> None:
        async with self.lock:
            if not self.closed:
                await self.socket.send_json({**message, "ts": timestamp()})
                if auth_ok:
                    self.authenticated = True

    async def close(self, code: int, *, shutdown_reason: ShutdownReason | None = None) -> None:
        async with self.lock:
            if self.closed:
                return
            self.closed = True
            try:
                with suppress(OSError, RuntimeError, WebSocketDisconnect):
                    if shutdown_reason and self.authenticated:
                        await self.socket.send_json(
                            {
                                "type": "system.shutdown",
                                "reason": shutdown_reason,
                                "ts": timestamp(),
                            }
                        )
            finally:
                with suppress(OSError, RuntimeError, WebSocketDisconnect):
                    await self.socket.close(code)


class WindowConnections:
    def __init__(self, settings: Settings, active_pack_id: str):
        self.settings = settings
        self.active_pack_id = active_pack_id
        self.peers: set[Peer] = set()
        self.stopping = False

    async def close_all(self, reason: ShutdownReason) -> None:
        async def close(peer: Peer) -> None:
            try:
                async with asyncio.timeout(0.5):
                    await peer.close(1001, shutdown_reason=reason)
            except TimeoutError:
                # Uvicorn closes any remaining transport as it exits.
                pass

        await asyncio.gather(*(close(peer) for peer in tuple(self.peers)), return_exceptions=True)

    async def handle(self, socket: WebSocket) -> None:
        origins = socket.headers.getlist("origin")
        forbidden_query = any(
            key.casefold() in FORBIDDEN_QUERY_PARAMS for key, _ in socket.query_params.multi_items()
        )
        permitted = (
            host_allowed(socket.headers)
            and len(origins) == 1
            and origins[0] in self.settings.origins
            and not forbidden_query
        )
        # Upgrade only long enough to deliver the contract close code on rejected transport.
        await socket.accept()
        if not permitted:
            await socket.close(4003)
            return
        if self.stopping:
            await socket.close(1001)
            return
        peer = Peer(socket)
        self.peers.add(peer)
        try:
            try:
                async with asyncio.timeout(AUTH_TIMEOUT):
                    auth = Auth.model_validate_json(await receive_text(socket))
            except (TimeoutError, ValueError):
                await peer.close(4001)
                return
            if not valid_token(auth.token, self.settings.auth_token):
                await peer.close(4001)
                return
            await peer.send(
                {
                    "type": "auth_ok",
                    "protocol_version": PROTOCOL_VERSION,
                    "window": auth.window,
                    "connection_id": uuid4().hex,
                },
                auth_ok=True,
            )
            while not peer.closed:
                try:
                    frame = ClientFrame.validate_json(await receive_text(socket))
                except ValueError:
                    await peer.close(4002)
                    return
                await self.reply(peer, auth.window, frame)
        except WebSocketDisconnect:
            pass
        finally:
            self.peers.discard(peer)

    async def reply(
        self,
        peer: Peer,
        window: Window,
        frame: Ping | WindowReady | StateSyncRequest | PetInteract | BubbleAction,
    ) -> None:
        if isinstance(frame, WindowReady) and frame.window != window:
            await peer.close(4002)
        elif isinstance(frame, Ping):
            await peer.send({"type": "pong"})
        elif isinstance(frame, (StateSyncRequest, WindowReady)):
            await peer.send(
                {
                    "type": "state.snapshot",
                    "avatar_state": "idle",
                    "active_pack_id": self.active_pack_id,
                    "runtime_health": "green",
                    "kill_switch_mode": "normal",
                    "llm_mode": self.settings.llm_mode,
                    "active_bubble": None,
                }
            )
        else:
            reply = {
                "type": "error",
                "code": "action_unavailable",
                "message": "This action is not available in the M0 transport.",
            }
            if frame.request_id:
                reply["request_id"] = frame.request_id
            await peer.send(reply)
