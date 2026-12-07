import { DEFAULT_SAMPLE_PACK } from '../config/samplePack';
import { useRuntimeStore } from '../store/runtimeStore';
import { runtimeSession } from '../transport/client';
import { StatusBadge } from './StatusBadge';

export function BubbleView() {
  const phase = useRuntimeStore((s) => s.phase);
  const snapshot = useRuntimeStore((s) => s.snapshot);
  const lastFeedback = useRuntimeStore((s) => s.lastFeedback);
  const errorDetail = useRuntimeStore((s) => s.errorDetail);

  const activeBubble = snapshot?.active_bubble ?? null;
  const fallbackText =
    errorDetail ??
    DEFAULT_SAMPLE_PACK.l0_templates?.greeting ??
    '本地桌面助手已就绪，随时可以开始今天的工作。';

  const canRetry =
    phase === 'auth_failed' ||
    phase === 'ipc_error' ||
    phase === 'disconnected' ||
    phase === 'stopped';

  return (
    <main
      data-testid="bubble-window-view"
      className="flex min-h-[132px] w-full max-w-[330px] flex-col justify-between rounded-xl border p-3 shadow-lg"
      style={{
        backgroundColor: DEFAULT_SAMPLE_PACK.theme.surface_color,
        color: DEFAULT_SAMPLE_PACK.theme.text_color,
        borderColor: DEFAULT_SAMPLE_PACK.theme.bubble_border_color,
      }}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-semibold text-sky-300">
          {DEFAULT_SAMPLE_PACK.display_name}
        </span>
        <StatusBadge phase={phase} compact />
      </div>

      <section className="my-2 space-y-1">
        <p data-testid="bubble-message" className="text-xs leading-relaxed text-slate-100">
          {activeBubble ? activeBubble.text : fallbackText}
        </p>
        {lastFeedback && (
          <p
            data-testid="bubble-feedback"
            className="rounded border border-amber-500/40 bg-amber-500/10 px-2 py-1 text-[11px] text-amber-200"
          >
            {lastFeedback.code}: {lastFeedback.message}
          </p>
        )}
      </section>

      <div className="flex flex-wrap items-center gap-1.5">
        {activeBubble && activeBubble.actions.length > 0 ? (
          activeBubble.actions.map((action) => (
            <button
              key={action.action_id}
              type="button"
              disabled={phase !== 'connected'}
              onClick={() =>
                runtimeSession.sendBubbleAction(activeBubble.bubble_id, action.action_id)
              }
              className="rounded border border-sky-500/60 bg-sky-500/20 px-2.5 py-1 text-[11px] font-medium text-sky-200 hover:bg-sky-500/30 disabled:cursor-not-allowed disabled:opacity-45"
            >
              {action.label}
            </button>
          ))
        ) : (
          <>
            <button
              type="button"
              disabled={phase !== 'connected'}
              onClick={() => runtimeSession.sendStateSyncRequest()}
              className="rounded border border-sky-500/60 bg-sky-500/20 px-2.5 py-1 text-[11px] font-medium text-sky-200 hover:bg-sky-500/30 disabled:cursor-not-allowed disabled:opacity-45"
            >
              同步状态
            </button>
            <button
              type="button"
              disabled={phase !== 'connected'}
              onClick={() => runtimeSession.sendBubbleAction('m0-preview', 'ack')}
              className="rounded border border-slate-600 bg-slate-800 px-2.5 py-1 text-[11px] text-slate-200 hover:border-slate-400 disabled:cursor-not-allowed disabled:opacity-45"
            >
              确认消息
            </button>
          </>
        )}
        {canRetry && (
          <button
            type="button"
            onClick={() => runtimeSession.retry()}
            className="ml-auto rounded border border-amber-500/60 bg-amber-500/15 px-2.5 py-1 text-[11px] font-medium text-amber-200 hover:bg-amber-500/25"
          >
            重试连接
          </button>
        )}
      </div>
    </main>
  );
}
