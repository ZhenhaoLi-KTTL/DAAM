"""Authenticated window connections and shared desktop WebSocket state."""

import asyncio
from collections.abc import Callable
from contextlib import suppress
from dataclasses import dataclass, field
from datetime import UTC, datetime
from random import choice
from typing import Annotated, Literal
from uuid import uuid4

from fastapi import WebSocket, WebSocketDisconnect
from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, TypeAdapter

from backend.config import PROTOCOL_VERSION, TOKEN_PATTERN, Settings
from backend.core.db import Database
from backend.persona_memory.packs import CharacterPack
from backend.security import host_allowed, valid_token

Window = Literal["pet", "bubble", "workbench"]
KillSwitchMode = Literal["normal", "dnd", "kill"]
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
    def __init__(self, settings: Settings, active_pack: CharacterPack | None):
        self.settings = settings
        self.active_pack = active_pack
        self.avatar_state = "idle"
        self.active_bubble: dict | None = None
        self._state_lock = asyncio.Lock()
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

    async def handle(
        self, socket: WebSocket, health_status: Callable[[], tuple[str, str, str]]
    ) -> None:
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
        if not permitted:
            with suppress(WebSocketDisconnect):
                await socket.accept()
                await socket.close(4003)
            return
        await socket.accept()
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
                await self.reply(peer, auth.window, frame, health_status)
        except WebSocketDisconnect:
            pass
        finally:
            self.peers.discard(peer)

    async def reply(
        self,
        peer: Peer,
        window: Window,
        frame: Ping | WindowReady | StateSyncRequest | PetInteract | BubbleAction,
        health_status: Callable[[], tuple[str, str, str]],
    ) -> None:
        if isinstance(frame, WindowReady) and frame.window != window:
            await peer.close(4002)
        elif isinstance(frame, Ping):
            await peer.send({"type": "pong"})
        else:
            async with self._state_lock:
                if self.stopping:
                    return
                if isinstance(frame, (StateSyncRequest, WindowReady)):
                    health, mode, provider = await asyncio.to_thread(health_status)
                    await peer.send(
                        {
                            "type": "state.snapshot",
                            "avatar_state": self.avatar_state,
                            "active_pack_id": self.active_pack_id,
                            "runtime_health": health,
                            "kill_switch_mode": mode,
                            "llm_mode": self.settings.llm_mode,
                            "active_bubble": self.active_bubble,
                            "safe_mode": self.settings.safe_mode,
                            "active_provider": provider,
                        }
                    )
                elif isinstance(frame, PetInteract):
                    await self.pet_interact(frame)
                elif isinstance(frame, BubbleAction):
                    await self.bubble_action(peer, frame)

    @property
    def active_pack_id(self) -> str:
        # The frozen snapshot and list schemas require a nonempty ID even without a valid pack.
        return self.active_pack.id if self.active_pack else "unavailable"

    async def broadcast(self, *messages: dict) -> None:
        async def send_to(peer: Peer) -> None:
            try:
                async with asyncio.timeout(0.5):
                    for message in messages:
                        await peer.send(message)
            except (OSError, RuntimeError, TimeoutError, WebSocketDisconnect):
                self.peers.discard(peer)
                with suppress(TimeoutError):
                    async with asyncio.timeout(0.5):
                        await peer.close(1001)

        await asyncio.gather(*(send_to(peer) for peer in tuple(self.peers) if peer.authenticated))

    async def switch_pack(self, pack: CharacterPack, database: Database) -> str:
        async with self._state_lock:
            previous = self.active_pack_id
            if self.active_pack is pack:
                return previous
            database.set_state("active_pack_id", pack.id)
            self.active_pack = pack
            messages = [{"type": "pack.switched", "pack_id": pack.id, "previous_pack_id": previous}]
            if self.active_bubble:
                messages.append(self.dismiss_bubble("replaced"))
            if self.avatar_state != "idle":
                messages.append(self.set_avatar("idle", "pack.switched"))
            await self.broadcast(*messages)
            return previous

    def set_avatar(self, state: str, reason: str) -> dict:
        previous = self.avatar_state
        self.avatar_state = state
        return {
            "type": "avatar.state_changed",
            "state": state,
            "previous_state": previous,
            "reason": reason,
        }

    async def chat_event(self, pack: CharacterPack, state: str | None, frame: dict | None = None):
        async with self._state_lock:
            messages = [frame] if frame else []
            if state and self.active_pack is pack:
                avatar = self.set_avatar(state, "chat")
                messages.insert(len(messages) if state == "idle" else 0, avatar)
            await self.broadcast(*messages)

    def dismiss_bubble(self, reason: str) -> dict:
        assert self.active_bubble is not None
        bubble_id = self.active_bubble["bubble_id"]
        self.active_bubble = None
        return {"type": "bubble.dismiss", "bubble_id": bubble_id, "reason": reason}

    def show_bubble(self, text: str) -> list[dict]:
        messages = []
        if self.active_bubble:
            messages.append(self.dismiss_bubble("replaced"))
        self.active_bubble = {
            "bubble_id": uuid4().hex,
            "text": text,
            "severity": "info",
            "actions": [
                {"action_id": "acknowledge", "label": "知道了", "style": "primary"},
                {"action_id": "dismiss", "label": "关闭", "style": "secondary"},
            ],
        }
        return [*messages, {"type": "bubble.show", "bubble": self.active_bubble}]

    async def today_event(self, frame: dict, *, feedback: tuple[str, str] | None = None) -> None:
        async with self._state_lock:
            messages = [frame]
            if feedback is not None:
                category, entry_type = feedback
                templates = self.active_pack.templates if self.active_pack else None
                state = "happy"
                if entry_type == "grace_shield":
                    text = choice(templates["grace_shield_used"]) if templates else "已使用请假盾。"
                elif entry_type == "skip":
                    text = "已记录跳过。"
                    state = "idle"
                elif templates:
                    success = templates["checkin_success"]
                    text = choice(success.get(category, success["default"]))
                else:
                    text = "打卡已记录。"
                messages.append(self.set_avatar(state, "habits.check_in"))
                messages.extend(self.show_bubble(text))
            await self.broadcast(*messages)

    async def pet_interact(self, frame: PetInteract) -> None:
        state = {
            "poke": "happy",
            "click": "happy",
            "double_click": "listening",
            "drag_start": "listening",
            "drag_end": "idle",
        }[frame.action]
        text = None
        pack = self.active_pack
        if pack and frame.action in ("poke", "click"):
            key = "poke" if frame.action == "poke" else "greeting"
            if pack.templates:
                template = choice(pack.templates[key])
                if key == "poke":
                    state = template.get("avatar_state", state)
                    text = template["text"]
                else:
                    text = template
            elif pack.manifest:
                text = pack.manifest.get("l0_templates", {}).get(key)

        messages = [self.set_avatar(state, frame.action)]
        if text:
            messages.extend(self.show_bubble(text))
        elif frame.action == "double_click":
            messages.append({"type": "workbench.navigate", "route": "today"})
        await self.broadcast(*messages)

    async def bubble_action(self, peer: Peer, frame: BubbleAction) -> None:
        bubble = self.active_bubble
        action_id = "acknowledge" if frame.action_id == "ack" else frame.action_id
        if (
            bubble
            and bubble["bubble_id"] == frame.bubble_id
            and any(action["action_id"] == action_id for action in bubble["actions"])
        ):
            await self.broadcast(self.dismiss_bubble("user_action"))
        else:
            reply = {
                "type": "error",
                "code": "bubble_action_unavailable",
                "message": "The bubble or action is no longer available.",
            }
            if frame.request_id:
                reply["request_id"] = frame.request_id
            await peer.send(reply)
