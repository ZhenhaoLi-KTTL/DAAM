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

  return (
    <main
      data-testid="pet-window-view"
      className="flex min-h-[212px] w-full max-w-[180px] flex-col justify-between rounded-xl border border-slate-700/90 p-2.5 shadow-lg"
      style={{
        backgroundColor: DEFAULT_SAMPLE_PACK.theme.surface_color,
        color: DEFAULT_SAMPLE_PACK.theme.text_color,
        borderColor: DEFAULT_SAMPLE_PACK.theme.bubble_border_color,
      }}
    >
      <div className="flex items-center justify-between gap-1">
        <span className="truncate text-[11px] font-semibold text-sky-300">
          {DEFAULT_SAMPLE_PACK.name}
        </span>
        <StatusBadge phase={phase} compact />
      </div>

      <section className="my-1.5 flex flex-1 flex-col items-center justify-center rounded-lg border border-slate-700/70 bg-slate-900/80 px-2 py-3 text-center">
        <div
          data-testid="avatar-glyph"
          className="rounded-md border px-2.5 py-1 font-mono text-sm font-bold tracking-wider"
          style={{
            borderColor: DEFAULT_SAMPLE_PACK.theme.accent_color,
            color: DEFAULT_SAMPLE_PACK.theme.accent_color,
          }}
        >
          {stateAsset.fallback_glyph}
        </div>
        <div data-testid="avatar-state" className="mt-1.5 text-xs font-medium">
          {stateAsset.caption ?? avatarState}
        </div>
        <div className="text-[10px] text-slate-400">
          FSM: {avatarState} · {snapshot?.active_pack_id ?? DEFAULT_SAMPLE_PACK.id}
        </div>
      </section>

      <div className="space-y-1">
        {(lastFeedback || errorDetail) && (
          <p
            data-testid="pet-feedback"
            className="max-h-14 overflow-y-auto rounded bg-slate-800/90 px-1.5 py-1 text-[10px] leading-tight text-amber-200"
            title={
              lastFeedback ? `${lastFeedback.code}: ${lastFeedback.message}` : (errorDetail ?? '')
            }
          >
            {lastFeedback ? `${lastFeedback.code}: ${lastFeedback.message}` : errorDetail}
          </p>
        )}
        <div className="flex items-center gap-1">
          <button
            type="button"
            disabled={phase !== 'connected'}
            onClick={() => runtimeSession.sendPetInteract('poke')}
            className="flex-1 rounded border border-sky-500/60 bg-sky-500/20 px-2 py-1 text-[11px] font-medium text-sky-200 hover:bg-sky-500/30 disabled:cursor-not-allowed disabled:opacity-45"
          >
            轻戳
          </button>
          {canRetry && (
            <button
              type="button"
              onClick={() => runtimeSession.retry()}
              className="rounded border border-slate-600 bg-slate-800 px-2 py-1 text-[11px] text-slate-200 hover:border-slate-400"
            >
              重试
            </button>
          )}
        </div>
      </div>
    </main>
  );
}
