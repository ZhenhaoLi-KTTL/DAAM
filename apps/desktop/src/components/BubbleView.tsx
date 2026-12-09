import { useEffect, useRef } from 'react';
import { openWorkbenchWindow, syncBubbleAnchor } from '../config/desktopIpc';
import { DEFAULT_SAMPLE_PACK } from '../config/samplePack';
import { useRuntimeStore } from '../store/runtimeStore';
import { runtimeSession } from '../transport/client';
import type { BubbleAction } from '../types/protocol';
import { StatusBadge } from './StatusBadge';

function actionButtonClass(style?: BubbleAction['style']): string {
  if (style === 'danger') {
    return 'rounded border border-rose-500/60 bg-rose-500/20 px-2.5 py-1 text-[11px] font-medium text-rose-200 hover:bg-rose-500/30 disabled:cursor-not-allowed disabled:opacity-45';
  }
  if (style === 'secondary') {
    return 'rounded border border-slate-600 bg-slate-800 px-2.5 py-1 text-[11px] text-slate-200 hover:border-slate-400 disabled:cursor-not-allowed disabled:opacity-45';
  }
  return 'rounded border border-sky-500/60 bg-sky-500/20 px-2.5 py-1 text-[11px] font-medium text-sky-200 hover:bg-sky-500/30 disabled:cursor-not-allowed disabled:opacity-45';
}

export function BubbleView() {
  const phase = useRuntimeStore((s) => s.phase);
  const sourceMode = useRuntimeStore((s) => s.sourceMode);
  const windowRole = useRuntimeStore((s) => s.windowRole);
  const snapshot = useRuntimeStore((s) => s.snapshot);
  const activeManifest = useRuntimeStore((s) => s.activeManifest);
  const lastFeedback = useRuntimeStore((s) => s.lastFeedback);
  const errorDetail = useRuntimeStore((s) => s.errorDetail);
  const bubbleSyncSeq = useRuntimeStore((s) => s.bubbleSyncSeq);

  const cardRef = useRef<HTMLElement | null>(null);
  const hadActiveBubbleRef = useRef(false);

  useEffect(() => {
    if (windowRole !== 'bubble' || bubbleSyncSeq === 0) {
      return;
    }
    const active = useRuntimeStore.getState().snapshot?.active_bubble ?? null;
    if (!active) {
      if (hadActiveBubbleRef.current) {
        hadActiveBubbleRef.current = false;
        void syncBubbleAnchor({ visible: false });
      }
      return;
    }

    hadActiveBubbleRef.current = true;

    const frame = window.requestAnimationFrame(() => {
      const el = cardRef.current;
      const measuredHeight = el ? Math.ceil(el.scrollHeight + 8) : 140;
      const height = Math.min(480, Math.max(120, measuredHeight));
      void syncBubbleAnchor({ visible: true, width: 330, height });
    });

    return () => {
      window.cancelAnimationFrame(frame);
    };
  }, [bubbleSyncSeq, windowRole]);

  const manifest = activeManifest ?? DEFAULT_SAMPLE_PACK;
  const activeBubble = snapshot?.active_bubble ?? null;
  const fallbackText =
    errorDetail ??
    manifest.l0_templates?.greeting ??
    DEFAULT_SAMPLE_PACK.l0_templates?.greeting ??
    '本地桌面助手已就绪，随时可以开始今天的工作。';

  const canRetry =
    phase === 'auth_failed' ||
    phase === 'ipc_error' ||
    phase === 'disconnected' ||
    phase === 'stopped';

  const severityBadge =
    activeBubble?.severity === 'warning'
      ? '提示'
      : activeBubble?.severity === 'reminder'
        ? '提醒'
        : activeBubble?.severity === 'proposal'
          ? '建议'
          : null;

  return (
    <main
      ref={cardRef}
      data-testid="bubble-window-view"
      className="flex max-h-full min-h-[120px] w-full max-w-[330px] flex-col justify-between rounded-xl border p-3 shadow-lg"
      style={{
        backgroundColor: manifest.theme.surface_color,
        color: manifest.theme.text_color,
        borderColor: manifest.theme.bubble_border_color,
      }}
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <span
            className="truncate text-xs font-semibold"
            style={{ color: manifest.theme.accent_color }}
          >
            {manifest.display_name}
          </span>
          {severityBadge && (
            <span className="shrink-0 rounded border border-slate-600/80 bg-slate-800/90 px-1.5 py-0.5 text-[10px] text-slate-300">
              {severityBadge}
            </span>
          )}
        </div>
        <StatusBadge phase={phase} compact />
      </div>

      <section className="my-2 min-h-0 flex-1 space-y-1 overflow-y-auto">
        <p data-testid="bubble-message" className="break-words text-xs leading-relaxed">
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
              className={actionButtonClass(action.style)}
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
              className={actionButtonClass('primary')}
            >
              同步状态
            </button>
            {sourceMode === 'tauri' && (
              <>
                <button
                  type="button"
                  onClick={() => void openWorkbenchWindow()}
                  className={actionButtonClass('secondary')}
                >
                  打开工作台
                </button>
                <button
                  type="button"
                  onClick={() => void syncBubbleAnchor({ visible: false })}
                  className={actionButtonClass('secondary')}
                >
                  隐藏
                </button>
              </>
            )}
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
