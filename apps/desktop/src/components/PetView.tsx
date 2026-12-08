import { useEffect, useRef, type PointerEvent as ReactPointerEvent } from 'react';
import { openWorkbenchWindow, startPetDragging, syncBubbleAnchor } from '../config/desktopIpc';
import { DEFAULT_SAMPLE_PACK } from '../config/samplePack';
import { useRuntimeStore } from '../store/runtimeStore';
import { runtimeSession } from '../transport/client';
import { AvatarCanvas } from './AvatarCanvas';
import { StatusBadge } from './StatusBadge';

const DRAG_THRESHOLD_PX = 5;
const DOUBLE_CLICK_DELAY_MS = 240;
const BUTTON_RELEASE_GUARD_MS = 120;
const STATIONARY_END_MS = 600;
const POST_DRAG_CLICK_SUPPRESS_MS = 250;

export function PetView() {
  const phase = useRuntimeStore((s) => s.phase);
  const sourceMode = useRuntimeStore((s) => s.sourceMode);
  const snapshot = useRuntimeStore((s) => s.snapshot);
  const activeManifest = useRuntimeStore((s) => s.activeManifest);
  const lastFeedback = useRuntimeStore((s) => s.lastFeedback);
  const errorDetail = useRuntimeStore((s) => s.errorDetail);

  const clickTimerRef = useRef<number | null>(null);
  const lastDragEndedAtRef = useRef<number>(0);
  const cleanupInteractionRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    return () => {
      if (clickTimerRef.current !== null) {
        window.clearTimeout(clickTimerRef.current);
        clickTimerRef.current = null;
      }
      cleanupInteractionRef.current?.();
      cleanupInteractionRef.current = null;
    };
  }, []);

  const manifest = activeManifest ?? DEFAULT_SAMPLE_PACK;
  const packId = snapshot?.active_pack_id ?? manifest.id;
  const avatarState = snapshot?.avatar_state ?? manifest.avatar.default_state;
  const stateAsset = manifest.avatar.fsm_states[avatarState] ?? manifest.avatar.fsm_states.idle;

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
  const fsmSummary = `FSM: ${avatarState} · ${packId}`;

  const handleStageTap = () => {
    if (performance.now() - lastDragEndedAtRef.current < POST_DRAG_CLICK_SUPPRESS_MS) {
      return;
    }
    if (clickTimerRef.current !== null) {
      window.clearTimeout(clickTimerRef.current);
      clickTimerRef.current = null;
      if (useRuntimeStore.getState().phase === 'connected') {
        runtimeSession.sendPetInteract('double_click');
      }
      void openWorkbenchWindow();
      return;
    }
    clickTimerRef.current = window.setTimeout(() => {
      clickTimerRef.current = null;
      if (useRuntimeStore.getState().phase === 'connected') {
        runtimeSession.sendPetInteract('click');
      }
    }, DOUBLE_CLICK_DELAY_MS);
  };

  const handlePointerDown = (event: ReactPointerEvent<HTMLElement>) => {
    if (event.button !== 0) {
      return;
    }
    const target = event.target as HTMLElement | null;
    if (target?.closest('button')) {
      return;
    }

    cleanupInteractionRef.current?.();

    const startX = event.clientX;
    const startY = event.clientY;
    const onStage = Boolean(target?.closest('[data-pet-stage="true"]'));
    let dragging = false;
    let finished = false;
    let dragStartedAt = 0;
    let initialScreenX = window.screenX;
    let initialScreenY = window.screenY;
    let lastScreenX = window.screenX;
    let lastScreenY = window.screenY;
    let movedNativeWindow = false;
    let lastMovedAt = 0;
    let stationaryTimer: number | null = null;

    const detach = () => {
      if (stationaryTimer !== null) {
        window.clearInterval(stationaryTimer);
        stationaryTimer = null;
      }
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('mousemove', onMouseMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('mouseup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      window.removeEventListener('blur', onBlur);
      window.removeEventListener('keydown', onKeyDown);
      if (cleanupInteractionRef.current === detach) {
        cleanupInteractionRef.current = null;
      }
    };

    const completeDrag = () => {
      if (finished) {
        return;
      }
      finished = true;
      detach();
      lastDragEndedAtRef.current = performance.now();
      const current = useRuntimeStore.getState();
      if (current.phase === 'connected') {
        runtimeSession.sendPetInteract('drag_end');
      }
      if (current.snapshot?.active_bubble) {
        void syncBubbleAnchor({ visible: true });
      }
    };

    const beginDrag = () => {
      if (dragging || finished) {
        return;
      }
      dragging = true;
      if (clickTimerRef.current !== null) {
        window.clearTimeout(clickTimerRef.current);
        clickTimerRef.current = null;
      }
      const current = useRuntimeStore.getState();
      if (current.phase === 'connected') {
        runtimeSession.sendPetInteract('drag_start');
      }
      if (current.sourceMode === 'tauri') {
        dragStartedAt = performance.now();
        initialScreenX = window.screenX;
        initialScreenY = window.screenY;
        lastScreenX = initialScreenX;
        lastScreenY = initialScreenY;
        movedNativeWindow = false;
        lastMovedAt = dragStartedAt;

        stationaryTimer = window.setInterval(() => {
          const sx = window.screenX;
          const sy = window.screenY;
          if (sx !== initialScreenX || sy !== initialScreenY) {
            movedNativeWindow = true;
          }
          if (sx !== lastScreenX || sy !== lastScreenY) {
            lastScreenX = sx;
            lastScreenY = sy;
            lastMovedAt = performance.now();
          } else if (movedNativeWindow && performance.now() - lastMovedAt >= STATIONARY_END_MS) {
            completeDrag();
          }
        }, 120);

        void startPetDragging().catch(() => {
          completeDrag();
        });
      }
    };

    const handleMoveSample = (clientX: number, clientY: number, buttons: number) => {
      if (finished) {
        return;
      }
      if (!dragging) {
        if ((buttons & 1) === 0) {
          detach();
          return;
        }
        if (Math.hypot(clientX - startX, clientY - startY) >= DRAG_THRESHOLD_PX) {
          beginDrag();
        }
        return;
      }
      if ((buttons & 1) === 0 && performance.now() - dragStartedAt > BUTTON_RELEASE_GUARD_MS) {
        completeDrag();
      }
    };

    function onMove(moveEvent: PointerEvent) {
      handleMoveSample(moveEvent.clientX, moveEvent.clientY, moveEvent.buttons);
    }

    function onMouseMove(moveEvent: MouseEvent) {
      handleMoveSample(moveEvent.clientX, moveEvent.clientY, moveEvent.buttons);
    }

    function onUp() {
      if (finished) {
        return;
      }
      if (dragging) {
        completeDrag();
        return;
      }
      finished = true;
      detach();
      if (onStage) {
        handleStageTap();
      }
    }

    function onCancel() {
      if (finished) {
        return;
      }
      // Tao's startDragging() calls ReleaseCapture(), which emits a synthetic pointercancel.
      if (dragging && useRuntimeStore.getState().sourceMode === 'tauri') {
        return;
      }
      if (dragging) {
        completeDrag();
      } else {
        finished = true;
        detach();
      }
    }

    function onBlur() {
      if (finished) {
        return;
      }
      if (dragging) {
        completeDrag();
      } else {
        finished = true;
        detach();
      }
    }

    function onKeyDown(keyEvent: KeyboardEvent) {
      if (keyEvent.key === 'Escape' && dragging) {
        completeDrag();
      }
    }

    cleanupInteractionRef.current = detach;
    window.addEventListener('pointermove', onMove);
    window.addEventListener('mousemove', onMouseMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('mouseup', onUp);
    window.addEventListener('pointercancel', onCancel);
    window.addEventListener('blur', onBlur);
    window.addEventListener('keydown', onKeyDown);
  };

  return (
    <main
      data-testid="pet-window-view"
      onPointerDown={handlePointerDown}
      className="flex h-full max-h-[212px] w-full max-w-[172px] select-none flex-col gap-1.5 overflow-hidden rounded-xl border border-slate-700/90 p-2 shadow-lg"
      style={{
        backgroundColor: manifest.theme.surface_color,
        color: manifest.theme.text_color,
        borderColor: manifest.theme.bubble_border_color,
      }}
    >
      <div className="flex shrink-0 cursor-grab items-center justify-between gap-1 active:cursor-grabbing">
        <span
          className="truncate text-[11px] font-semibold"
          style={{ color: manifest.theme.accent_color }}
        >
          {manifest.name}
        </span>
        <span className="shrink-0 whitespace-nowrap">
          <StatusBadge phase={phase} compact />
        </span>
      </div>

      <section
        data-pet-stage="true"
        title="点击问候 · 双击打开工作台 · 按住拖动"
        className="flex min-h-0 flex-1 cursor-pointer flex-col items-center justify-center overflow-hidden rounded-lg border border-slate-700/70 bg-slate-900/80 px-1.5 py-1.5 text-center"
      >
        <AvatarCanvas
          packId={packId}
          manifest={manifest}
          avatarState={avatarState}
          enabled={phase === 'connected'}
          compact
        />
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
          {canRetry ? (
            <button
              type="button"
              onClick={() => runtimeSession.retry()}
              className="shrink-0 rounded border border-slate-600 bg-slate-800 px-2 py-1 text-[11px] leading-tight text-slate-200 hover:border-slate-400"
            >
              重试
            </button>
          ) : (
            sourceMode === 'tauri' && (
              <button
                type="button"
                onClick={() => void openWorkbenchWindow()}
                className="shrink-0 rounded border border-slate-600 bg-slate-800 px-2 py-1 text-[11px] leading-tight text-slate-200 hover:border-sky-400"
              >
                工作台
              </button>
            )
          )}
        </div>
      </div>
    </main>
  );
}
