import { useEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import {
  describeAiReason,
  getPackBucket,
  getVisibleChatItems,
  type VisibleChatItem,
} from '../chat/chatState';
import { DEFAULT_SAMPLE_PACK } from '../config/samplePack';
import { useRuntimeStore } from '../store/runtimeStore';
import { runtimeSession } from '../transport/client';
import type { ChatTurnModeOverride } from '../types/protocol';
import { AvatarCanvas } from './AvatarCanvas';

const MAX_MESSAGE_CHARS = 4000;

function providerLabel(provider: string | null | undefined): string {
  switch (provider) {
    case 'antigravity':
      return 'Antigravity';
    case 'openai_compat':
      return 'OpenAI 兼容备用';
    case 'l0_template':
      return '本地 L0 模板';
    case 'mock':
      return 'Mock 离线';
    case 'replay':
      return 'Replay 回放';
    default:
      return provider ?? '未知通道';
  }
}

function outcomeBadge(item: VisibleChatItem): { text: string; toneClass: string } | null {
  if (!item.outcome) {
    return null;
  }
  switch (item.outcome.status) {
    case 'completed':
      return null;
    case 'cancelled':
      return {
        text: item.content ? '已停止生成（已保留部分回复）' : '已取消生成',
        toneClass: 'border-amber-500/50 bg-amber-500/10 text-amber-200',
      };
    case 'fallback': {
      const reason = describeAiReason(item.outcome.fallbackReason);
      return {
        text: reason ? `已降级 · ${reason}` : '已切换备用或本地回复',
        toneClass: 'border-sky-500/50 bg-sky-500/10 text-sky-200',
      };
    }
    case 'error': {
      const reason = describeAiReason(item.outcome.fallbackReason);
      return {
        text: reason ? `生成异常（已保留当前文本）· ${reason}` : '生成异常（已保留当前文本）',
        toneClass: 'border-rose-500/50 bg-rose-500/10 text-rose-200',
      };
    }
  }
}

export function ChatPanel() {
  const phase = useRuntimeStore((s) => s.phase);
  const connectionId = useRuntimeStore((s) => s.connectionId);
  const health = useRuntimeStore((s) => s.health);
  const snapshot = useRuntimeStore((s) => s.snapshot);
  const activeManifest = useRuntimeStore((s) => s.activeManifest);
  const chat = useRuntimeStore((s) => s.chat);

  const [draft, setDraft] = useState('');
  const [modeOverride, setModeOverride] = useState<ChatTurnModeOverride>('auto');
  const [localValidationError, setLocalValidationError] = useState<string | null>(null);

  const lastLoadedRef = useRef<{ packId: string; connectionId: string | null } | null>(null);
  const listBottomRef = useRef<HTMLDivElement | null>(null);

  const activePackId = snapshot?.active_pack_id ?? activeManifest?.id ?? null;
  const hasValidPack = Boolean(
    activePackId && activePackId !== 'unavailable' && activeManifest !== null,
  );
  const manifest = activeManifest ?? DEFAULT_SAMPLE_PACK;
  const avatarState = snapshot?.avatar_state ?? manifest.avatar.default_state;
  const stateAsset = manifest.avatar.fsm_states[avatarState] ?? manifest.avatar.fsm_states.idle;
  const actualProvider = snapshot?.active_provider ?? health?.active_provider ?? null;
  const safeMode = snapshot?.safe_mode ?? health?.safe_mode ?? false;
  const killSwitchMode = snapshot?.kill_switch_mode ?? health?.kill_switch_mode ?? 'normal';

  const bucket = getPackBucket(chat, activePackId);
  const items = useMemo(() => getVisibleChatItems(chat, activePackId), [chat, activePackId]);

  const activeTurn = chat.activeTurnId ? (chat.boundTurns[chat.activeTurnId] ?? null) : null;
  const isCrossPackTurn = Boolean(
    activeTurn && activePackId && activeTurn.characterId !== activePackId,
  );

  useEffect(() => {
    if (phase !== 'connected' || !activePackId || activePackId === 'unavailable') {
      runtimeSession.selectChatPack(null);
      return;
    }
    const prev = lastLoadedRef.current;
    lastLoadedRef.current = { packId: activePackId, connectionId };
    if (prev && prev.packId === activePackId && prev.connectionId !== connectionId) {
      void runtimeSession.fetchChatMessages(activePackId, { mode: 'replace' });
      return;
    }
    runtimeSession.selectChatPack(activePackId);
  }, [activePackId, phase, connectionId]);

  const lastItem = items[items.length - 1];
  useEffect(() => {
    if (lastItem?.streaming) {
      listBottomRef.current?.scrollIntoView({ block: 'end' });
    }
  }, [lastItem?.id, lastItem?.content, lastItem?.streaming]);

  const oldestPersisted = bucket.messages[0] ?? null;
  const trimmedNonEmpty = draft.trim().length > 0;
  const lengthValid = draft.length >= 1 && draft.length <= MAX_MESSAGE_CHARS;
  const canSend =
    phase === 'connected' &&
    hasValidPack &&
    !chat.submitting &&
    chat.activeTurnId === null &&
    !chat.needsReconcile &&
    trimmedNonEmpty &&
    lengthValid;

  const submitCurrentDraft = async () => {
    if (chat.submitting || chat.activeTurnId || chat.needsReconcile) {
      return;
    }
    if (!trimmedNonEmpty || !lengthValid) {
      setLocalValidationError(`请输入 1–${MAX_MESSAGE_CHARS} 个非空白字符后再发送。`);
      return;
    }
    setLocalValidationError(null);
    const result = await runtimeSession.submitChatTurn(draft, modeOverride);
    if (result.ok) {
      setDraft('');
    }
  };

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    void submitCurrentDraft();
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      if (canSend) {
        void submitCurrentDraft();
      }
    }
  };

  const handleLoadOlder = () => {
    if (!activePackId || !oldestPersisted || bucket.loadingOlder) {
      return;
    }
    void runtimeSession.fetchChatMessages(activePackId, {
      beforeHlc: oldestPersisted.updated_hlc,
      mode: 'prepend',
    });
  };

  return (
    <div data-testid="chat-panel" className="space-y-3">
      <section className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-800 bg-slate-900/80 p-3">
        <div className="flex items-center gap-3">
          <AvatarCanvas
            packId={activePackId}
            manifest={manifest}
            avatarState={avatarState}
            enabled={phase === 'connected' && hasValidPack}
            compact
          />
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-sm font-semibold text-slate-100">{manifest.display_name}</span>
              <span
                data-testid="chat-avatar-state"
                className="rounded border border-slate-700 bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] text-sky-300"
              >
                {stateAsset.caption ?? avatarState} ({avatarState})
              </span>
              {safeMode && (
                <span className="rounded border border-amber-500/50 bg-amber-500/15 px-1.5 py-0.5 text-[10px] text-amber-200">
                  安全模式
                </span>
              )}
              {killSwitchMode !== 'normal' && (
                <span className="rounded border border-rose-500/50 bg-rose-500/15 px-1.5 py-0.5 text-[10px] text-rose-200">
                  总闸={killSwitchMode}
                </span>
              )}
            </div>
            <div className="mt-1 text-[11px] text-slate-400">
              实际提供方：{providerLabel(actualProvider)} · 运行模式：
              {snapshot?.llm_mode ?? health?.llm_mode ?? '-'} · 角色隔离：{activePackId ?? '-'}
            </div>
          </div>
        </div>

        <button
          type="button"
          data-testid="chat-refresh-button"
          disabled={phase !== 'connected' || !hasValidPack || bucket.loadingInitial}
          onClick={() => {
            if (activePackId) {
              void runtimeSession.fetchChatMessages(activePackId, { mode: 'replace' });
            }
          }}
          className="rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1 text-[11px] text-slate-200 hover:border-sky-400 disabled:cursor-not-allowed disabled:opacity-45"
        >
          {bucket.loadingInitial ? '同步中…' : '刷新历史'}
        </button>
      </section>

      {isCrossPackTurn && activeTurn && (
        <section
          data-testid="chat-cross-pack-banner"
          className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-sky-500/50 bg-sky-500/10 px-3 py-2 text-xs text-sky-100"
        >
          <span>
            角色 <span className="font-mono">{activeTurn.characterId}</span>{' '}
            正在生成回复（共享桌面会话），完成后可发送新消息。
          </span>
          <button
            type="button"
            disabled={activeTurn.cancelling}
            onClick={() => void runtimeSession.cancelChatTurn(activeTurn.turnId)}
            className="rounded-lg border border-rose-500/60 bg-rose-500/20 px-2.5 py-1 text-[11px] font-medium text-rose-200 hover:bg-rose-500/30 disabled:cursor-not-allowed disabled:opacity-45"
          >
            {activeTurn.cancelling ? '停止中…' : '停止生成'}
          </button>
        </section>
      )}

      {chat.needsReconcile && (
        <section
          data-testid="chat-reconcile-banner"
          className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-500/60 bg-amber-500/10 px-3 py-2 text-xs text-amber-100"
        >
          <span>
            存在未确认的发送或断线重连状态，请先与后端持久化记录对齐后再继续发送（不会自动重复提交）。
          </span>
          <button
            type="button"
            data-testid="chat-reconcile-button"
            disabled={phase !== 'connected'}
            onClick={() => void runtimeSession.reconcileChat(activePackId)}
            className="rounded-lg border border-amber-400/60 bg-amber-500/20 px-2.5 py-1 text-[11px] font-medium text-amber-100 hover:bg-amber-500/30 disabled:cursor-not-allowed disabled:opacity-45"
          >
            同步持久化历史
          </button>
        </section>
      )}

      <section className="flex flex-col rounded-xl border border-slate-800 bg-slate-950/85">
        <div className="flex items-center justify-between border-b border-slate-800/80 px-3 py-2 text-[11px] text-slate-400">
          <span>对话记录（按角色独立保存）</span>
          {bucket.hasMore && oldestPersisted && (
            <button
              type="button"
              data-testid="chat-load-older"
              disabled={phase !== 'connected' || bucket.loadingOlder}
              onClick={handleLoadOlder}
              className="rounded border border-slate-700 bg-slate-800 px-2 py-0.5 text-[11px] text-sky-300 hover:border-sky-400 disabled:cursor-not-allowed disabled:opacity-45"
            >
              {bucket.loadingOlder ? '加载更早消息中…' : '加载更早消息'}
            </button>
          )}
        </div>

        {bucket.error && (
          <div
            data-testid="chat-history-error"
            className="mx-3 mt-2 rounded-lg border border-rose-500/50 bg-rose-500/10 px-3 py-2 text-xs text-rose-200"
          >
            {bucket.error}
          </div>
        )}

        <div
          data-testid="chat-message-list"
          className="max-h-96 min-h-[220px] space-y-2.5 overflow-y-auto p-3"
        >
          {items.length === 0 ? (
            <div
              data-testid="chat-empty-state"
              className="flex h-44 flex-col items-center justify-center text-center text-xs text-slate-500"
            >
              {!hasValidPack
                ? '当前没有激活的有效角色包，请先前往“角色包与状态机”启用一个角色。'
                : bucket.loadingInitial
                  ? '正在加载历史对话…'
                  : '还没有对话记录，发一句话打个招呼吧。'}
            </div>
          ) : (
            items.map((item) => {
              const isUser = item.role === 'user';
              const badge = outcomeBadge(item);
              return (
                <article
                  key={item.id}
                  data-testid={`chat-msg-${item.id}`}
                  data-role={item.role}
                  className={`flex flex-col ${isUser ? 'items-end' : 'items-start'}`}
                >
                  <div
                    className={`max-w-[85%] rounded-xl border px-3 py-2 text-xs leading-relaxed ${
                      isUser
                        ? 'border-sky-500/40 bg-sky-500/15 text-slate-100'
                        : 'border-slate-700/80 bg-slate-900/90 text-slate-100'
                    }`}
                  >
                    <div className="mb-1 flex flex-wrap items-center gap-1.5 text-[10px] text-slate-400">
                      <span className="font-medium text-slate-300">
                        {isUser ? '你' : manifest.name}
                      </span>
                      {!isUser && item.provider && (
                        <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-sky-300">
                          {providerLabel(item.provider)}
                        </span>
                      )}
                      {item.streaming && (
                        <span className="text-emerald-300">
                          {item.cancelling ? '正在停止…' : '生成中…'}
                        </span>
                      )}
                    </div>

                    <div className="whitespace-pre-wrap break-words">
                      {item.content || (item.streaming ? '…' : '（无文本内容）')}
                    </div>

                    {badge && (
                      <div
                        data-testid={`chat-outcome-${item.id}`}
                        className={`mt-2 rounded border px-2 py-1 text-[11px] ${badge.toneClass}`}
                      >
                        {badge.text}
                      </div>
                    )}

                    {item.usage &&
                      (item.usage.input_tokens !== null || item.usage.output_tokens !== null) && (
                        <div className="mt-1 font-mono text-[10px] text-slate-500">
                          tokens: in={item.usage.input_tokens ?? '-'} / out=
                          {item.usage.output_tokens ?? '-'}
                        </div>
                      )}
                  </div>
                </article>
              );
            })
          )}
          <div ref={listBottomRef} />
        </div>
      </section>

      <form
        onSubmit={handleSubmit}
        className="space-y-2 rounded-xl border border-slate-800 bg-slate-900/80 p-3"
      >
        {(localValidationError || chat.submitError || chat.cancelNotice) && (
          <div
            data-testid="chat-submit-feedback"
            className={`rounded-lg border px-3 py-2 text-xs ${
              localValidationError || chat.submitError
                ? 'border-rose-500/50 bg-rose-500/10 text-rose-200'
                : 'border-slate-700 bg-slate-800/90 text-slate-200'
            }`}
          >
            {localValidationError ?? chat.submitError ?? chat.cancelNotice}
          </div>
        )}

        <textarea
          data-testid="chat-input"
          rows={3}
          value={draft}
          onChange={(event) => {
            setDraft(event.target.value);
            if (localValidationError) {
              setLocalValidationError(null);
            }
          }}
          onKeyDown={handleKeyDown}
          placeholder={
            hasValidPack
              ? `对 ${manifest.name} 说点什么…（Enter 发送，Shift+Enter 换行）`
              : '请先激活一个有效角色包…'
          }
          className="w-full resize-y rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-100 placeholder:text-slate-500 focus:border-sky-400 focus:outline-none"
        />

        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-400">
            <label className="flex items-center gap-1.5">
              <span>路由覆盖</span>
              <select
                data-testid="chat-mode-override"
                value={modeOverride}
                onChange={(event) => setModeOverride(event.target.value as ChatTurnModeOverride)}
                className="rounded border border-slate-700 bg-slate-950 px-2 py-1 text-[11px] text-slate-200"
              >
                <option value="auto">auto（按运行模式）</option>
                <option value="l0">l0（本地模板）</option>
                <option value="live">live（主通道流式）</option>
                <option value="fallback">fallback（备用通道）</option>
              </select>
            </label>
            <span className={draft.length > MAX_MESSAGE_CHARS ? 'text-rose-300' : 'text-slate-400'}>
              {draft.length} / {MAX_MESSAGE_CHARS}
            </span>
          </div>

          <div className="flex items-center gap-2">
            {activeTurn && (
              <button
                type="button"
                data-testid="chat-stop-button"
                disabled={activeTurn.cancelling}
                onClick={() => void runtimeSession.cancelChatTurn(activeTurn.turnId)}
                className="rounded-lg border border-rose-500/60 bg-rose-500/20 px-3 py-1.5 text-xs font-medium text-rose-200 hover:bg-rose-500/30 disabled:cursor-not-allowed disabled:opacity-45"
              >
                {activeTurn.cancelling ? '正在停止…' : '停止生成'}
              </button>
            )}
            <button
              type="submit"
              data-testid="chat-send-button"
              disabled={!canSend}
              className="rounded-lg border border-sky-500/60 bg-sky-500/20 px-4 py-1.5 text-xs font-medium text-sky-200 hover:bg-sky-500/30 disabled:cursor-not-allowed disabled:opacity-45"
            >
              {chat.submitting ? '发送中…' : chat.submitError ? '重试发送' : '发送'}
            </button>
          </div>
        </div>
      </form>
    </div>
  );
}
