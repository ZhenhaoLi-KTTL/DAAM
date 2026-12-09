import { invoke, isTauri } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { createAsyncEventSubscription, sanitizeRestartPayload } from '../ops/opsState';
import type { RuntimeRestartedPayload } from '../types/protocol';

function currentWindowLabel(): string | null {
  if (!isTauri()) {
    return null;
  }
  try {
    return getCurrentWindow().label;
  } catch {
    return null;
  }
}

export async function startPetDragging(): Promise<boolean> {
  if (currentWindowLabel() !== 'pet_window') {
    return false;
  }
  await getCurrentWindow().startDragging();
  return true;
}

export async function syncBubbleAnchor(options: {
  visible: boolean;
  width?: number;
  height?: number;
}): Promise<boolean> {
  const label = currentWindowLabel();
  if (label !== 'pet_window' && label !== 'bubble_window') {
    return false;
  }
  const payload: { visible: boolean; width?: number; height?: number } = {
    visible: options.visible,
  };
  if (typeof options.width === 'number' && Number.isFinite(options.width)) {
    payload.width = Math.min(600, Math.max(120, Math.round(options.width)));
  }
  if (typeof options.height === 'number' && Number.isFinite(options.height)) {
    payload.height = Math.min(480, Math.max(80, Math.round(options.height)));
  }
  await invoke('sync_bubble_anchor', payload);
  return true;
}

export async function openWorkbenchWindow(): Promise<boolean> {
  const label = currentWindowLabel();
  if (label !== 'pet_window' && label !== 'bubble_window') {
    return false;
  }
  await invoke('open_workbench_window');
  return true;
}

export async function recallPetWindow(): Promise<boolean> {
  if (currentWindowLabel() !== 'workbench_window') {
    return false;
  }
  await invoke('recall_pet_window');
  return true;
}

export function subscribeRuntimeRestarted(
  onRestarted: (payload: RuntimeRestartedPayload) => void,
): () => void {
  if (!isTauri()) {
    return () => {};
  }
  return createAsyncEventSubscription<unknown>(
    (handler) => listen<unknown>('daam://runtime-restarted', (event) => handler(event.payload)),
    (rawPayload) => {
      const payload = sanitizeRestartPayload(rawPayload);
      if (payload) {
        onRestarted(payload);
      }
    },
  );
}
