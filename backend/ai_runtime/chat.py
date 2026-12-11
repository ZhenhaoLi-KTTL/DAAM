"""One desktop chat session, with durable, character-scoped history."""

import asyncio
from contextlib import aclosing
from dataclasses import asdict, dataclass
from typing import Annotated
from uuid import uuid4

from fastapi import APIRouter, HTTPException, Query
from pydantic import BaseModel, ConfigDict, Field

from backend.ai_runtime.adapter import AiConfigUpdate, LLMProviderAdapter, Override, Reply
from backend.ai_runtime.providers import ProviderError
from backend.core.db import Database
from backend.persona_memory.packs import PACK_ID_PATTERN, CharacterPack
from backend.ws import WindowConnections, timestamp


class ChatRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    message: Annotated[str, Field(min_length=1, max_length=4000)]
    request_id: Annotated[str, Field(min_length=1)] = ""
    mode_override: Override = "auto"


@dataclass
class Turn:
    id: str
    assistant_id: str
    pack: CharacterPack
    reply: Reply
    task: asyncio.Task | None = None
    generation: asyncio.Task | None = None
    cancelling: bool = False
    finished: bool = False


class ChatService:
    def __init__(self, database: Database, adapter: LLMProviderAdapter, windows: WindowConnections):
        self.database = database
        self.adapter = adapter
        self.windows = windows
        self.active: Turn | None = None

    def messages(
        self, pack_id: str, limit: int, before_hlc: str | None = None, *, for_prompt: bool = False
    ):
        sql = "SELECT * FROM character_chat_logs WHERE character_id=? AND deleted_at IS NULL"
        params = [pack_id]
        if for_prompt:
            sql += " AND content <> ''"
        if before_hlc is not None:
            sql += " AND updated_hlc < ?"
            params.append(before_hlc)
        with self.database.read() as connection:
            cursor = connection.execute(
                sql + " ORDER BY updated_hlc DESC LIMIT ?", [*params, limit + 1]
            )
            names = [column[0] for column in cursor.description]
            rows = cursor.fetchall()
        return {
            "character_id": pack_id,
            "has_more": len(rows) > limit,
            "messages": [dict(zip(names, row)) for row in reversed(rows[:limit])],
        }

    def _insert(self, connection, turn, role, text):
        user = role == "user"
        reply = turn.reply
        connection.execute(
            "INSERT INTO character_chat_logs (id,character_id,role,content,provider,llm_mode,"
            "input_tokens,output_tokens,created_at,updated_hlc,device_id) "
            "VALUES (?,?,?,?,?,?,?,?,?,?,?)",
            (
                turn.id if user else turn.assistant_id,
                turn.pack.id,
                role,
                text,
                None if user else reply.provider,
                self.adapter.settings.llm_mode,
                None if user else reply.usage.input_tokens,
                None if user else reply.usage.output_tokens,
                timestamp(),
                self.database.next_hlc(connection),
                self.database.device_id,
            ),
        )

    def start(self, request: ChatRequest):
        if self.active or self.windows.stopping:
            raise HTTPException(409, "Chat session is busy")
        pack = self.windows.active_pack
        if not pack:
            raise HTTPException(409, "No valid character pack is active")
        reply = self.adapter.route(request.mode_override)
        turn = Turn(uuid4().hex, uuid4().hex, pack, reply)
        with self.database.write() as connection:
            self._insert(connection, turn, "user", request.message)
        # Route handlers run on one event loop. No await between admission and registration.
        self.active = turn
        self.adapter.last_provider = reply.provider
        turn.task = asyncio.create_task(self._run(turn))
        return {
            "turn_id": turn.id,
            "character_id": pack.id,
            "user_message_id": turn.id,
            "assistant_message_id": turn.assistant_id,
            "provider": reply.provider,
            "llm_mode": self.adapter.settings.llm_mode,
        }

    async def _generate(self, turn, chunks):
        history = self.messages(turn.pack.id, 12, for_prompt=True)["messages"]
        async with aclosing(self.adapter.stream(turn.reply, turn.pack, history)) as stream:
            async for delta in stream:
                seq = len(chunks)
                chunks.append(delta)
                frame = {
                    "type": "chat.delta",
                    "turn_id": turn.id,
                    "message_id": turn.assistant_id,
                    "delta": delta,
                    "seq": seq,
                    "provider": turn.reply.provider,
                }
                await self.windows.chat_event(turn.pack, "speaking" if seq == 0 else None, frame)

    async def _run(self, turn: Turn):
        chunks = []
        reply = turn.reply
        status = "completed"
        try:
            await self.windows.chat_event(turn.pack, "thinking")
            try:
                if turn.cancelling:
                    status = "cancelled"
                else:
                    turn.generation = asyncio.create_task(self._generate(turn, chunks))
                    await turn.generation
                    if turn.cancelling:
                        status = "cancelled"
                    elif reply.reason:
                        status = "fallback"
            except asyncio.CancelledError:
                status = "cancelled"
            except ProviderError as error:
                reply.reason = str(error)
                status = "error"
            except Exception:
                # Never expose an upstream body, header, prompt or traceback to a window.
                reply.reason = "runtime_error"
                status = "error"

            full_text = "".join(chunks)
            try:
                with self.database.write() as connection:
                    self._insert(connection, turn, "assistant", full_text)
                    reply.record_usage(connection)
            except Exception:
                reply.reason = "persistence_failed"
                status = "error"
            turn.finished = True
            done = {
                "type": "chat.done",
                "turn_id": turn.id,
                "message_id": turn.assistant_id,
                "status": status,
                "full_text": full_text,
                "provider": reply.provider,
                "fallback_reason": reply.reason,
                "usage": asdict(reply.usage),
            }
            await self.windows.chat_event(turn.pack, "idle", done)
        finally:
            self.active = None

    async def cancel(self, turn_id):
        turn = self.active
        if turn and turn.id == turn_id and not turn.finished:
            if not turn.cancelling:
                turn.cancelling = True
                if turn.generation:
                    turn.generation.cancel()
            await asyncio.shield(turn.task)
            status = "cancelled"
        else:
            with self.database.read() as connection:
                known = connection.execute(
                    "SELECT 1 FROM character_chat_logs WHERE id=? AND role='user'", (turn_id,)
                ).fetchone()
            if not known:
                raise HTTPException(404, "Unknown chat turn")
            status = "already_finished"
        return {"turn_id": turn_id, "status": status}

    async def shutdown(self):
        self.windows.stopping = True
        if turn := self.active:
            await self.cancel(turn.id)
            await asyncio.shield(turn.task)

    def router(self):
        router = APIRouter(prefix="/api/v1")

        @router.get("/chat/messages")
        async def messages(
            pack_id: Annotated[str | None, Query(pattern=PACK_ID_PATTERN)] = None,
            limit: Annotated[int, Query(ge=1, le=100)] = 40,
            before_hlc: str | None = None,
        ):
            return self.messages(pack_id or self.windows.active_pack_id, limit, before_hlc)

        @router.post("/chat/turns", status_code=202)
        async def start(body: ChatRequest):
            return self.start(body)

        @router.post("/chat/turns/{turn_id}/cancel")
        async def cancel(turn_id: str):
            return await self.cancel(turn_id)

        @router.get("/ai/config")
        async def config():
            return self.adapter.public_config()

        @router.put("/ai/config")
        async def update(body: AiConfigUpdate):
            return self.adapter.update_config(body)

        @router.post("/ai/test-fallback")
        async def test_fallback():
            return await self.adapter.test_fallback()

        return router
