import { DEFAULT_SAMPLE_PACK } from '../config/samplePack';
import { useRuntimeStore } from '../store/runtimeStore';
import { runtimeSession } from '../transport/client';
import { StatusBadge } from './StatusBadge';

export function PetView() {
  const phase = useRuntimeStore((s) => s.phase);
  const snapshot = useRuntimeStore((s) => s.snapshot);
  const lastFeedback = useRuntimeStore((s) => s.lastFeedback);
  const errorDetail = useRuntimeStore((s) => s.errorDetail);

  const avatarState = snapshot?.avatar_state ?? DEFAULT_SAMPLE_PACK.avatar.default_state;
  const stateAsset = DEFAULT_SAMPLE_PACK.avatar.fsm_states[avatarState];
  const canRetry =
    phase === 'auth_failed' ||
    phase === 'ipc_error' ||
    phase === 'disconnected' ||
    phase === 'stopped';

  const noticeText = errorDetail
    ? errorDetail
    : lastFeedback
      ? `${lastFeedback.code}: ${lastFeedback.message}`
      : null;
  const isErrorNotice = Boolean(errorDetail);
  const fsmSummary = `FSM: ${avatarState} · ${snapshot?.active_pack_id ?? DEFAULT_SAMPLE_PACK.id}`;

  return (
    <main
      data-testid="pet-window-view"
      className="flex h-full max-h-[212px] w-full max-w-[172px] flex-col gap-1.5 overflow-hidden rounded-xl border border-slate-700/90 p-2 shadow-lg"
      style={{
        backgroundColor: DEFAULT_SAMPLE_PACK.theme.surface_color,
        color: DEFAULT_SAMPLE_PACK.theme.text_color,
        borderColor: DEFAULT_SAMPLE_PACK.theme.bubble_border_color,
      }}
    >
      <div className="flex shrink-0 items-center justify-between gap-1">
        <span className="truncate text-[11px] font-semibold text-sky-300">
          {DEFAULT_SAMPLE_PACK.name}
        </span>
        <span className="shrink-0 whitespace-nowrap">
          <StatusBadge phase={phase} compact />
        </span>
      </div>

      <section className="flex min-h-0 flex-1 flex-col items-center justify-center overflow-hidden rounded-lg border border-slate-700/70 bg-slate-900/80 px-1.5 py-1.5 text-center">
        <div
          data-testid="avatar-glyph"
          className="rounded-md border px-2 py-0.5 font-mono text-xs font-bold leading-tight tracking-wider"
          style={{
            borderColor: DEFAULT_SAMPLE_PACK.theme.accent_color,
            color: DEFAULT_SAMPLE_PACK.theme.accent_color,
          }}
        >
          {stateAsset.fallback_glyph}
        </div>
        <div
          data-testid="avatar-state"
          className="mt-1 max-w-full truncate text-[11px] font-medium leading-tight"
        >
          {stateAsset.caption ?? avatarState}
        </div>
        <div
          title={fsmSummary}
          className="max-w-full truncate text-[10px] leading-tight text-slate-400"
        >
          {fsmSummary}
        </div>
      </section>

      <div className="shrink-0 space-y-1">
        {noticeText && (
          <p
            data-testid="pet-feedback"
            title={noticeText}
            className={`max-h-11 overflow-y-auto break-words rounded px-1.5 py-0.5 text-[10px] leading-[13px] ${
              isErrorNotice
                ? 'border border-rose-500/40 bg-rose-500/15 text-rose-200'
                : 'bg-slate-800/90 text-amber-200'
            }`}
          >
            {noticeText}
          </p>
        )}
        <div className="flex items-center gap-1">
          <button
            type="button"
            disabled={phase !== 'connected'}
            onClick={() => runtimeSession.sendPetInteract('poke')}
            className="flex-1 rounded border border-sky-500/60 bg-sky-500/20 px-2 py-1 text-[11px] font-medium leading-tight text-sky-200 hover:bg-sky-500/30 disabled:cursor-not-allowed disabled:opacity-45"
          >
            轻戳
          </button>
          {canRetry && (
            <button
              type="button"
              onClick={() => runtimeSession.retry()}
              className="shrink-0 rounded border border-slate-600 bg-slate-800 px-2 py-1 text-[11px] leading-tight text-slate-200 hover:border-slate-400"
            >
              重试
            </button>
          )}
        </div>
      </div>
    </main>
  );
}
