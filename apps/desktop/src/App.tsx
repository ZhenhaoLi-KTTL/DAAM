import { useEffect, useState } from 'react';
import { BubbleView } from './components/BubbleView';
import { DevRoleBar } from './components/DevRoleBar';
import { PetView } from './components/PetView';
import { StatusBadge } from './components/StatusBadge';
import { WorkbenchView } from './components/WorkbenchView';
import { subscribeRuntimeRestarted } from './config/desktopIpc';
import { detectInitialWindowRole } from './config/runtimeConfig';
import { useRuntimeStore } from './store/runtimeStore';
import { runtimeSession } from './transport/client';
import type { WindowRole } from './types/protocol';

export function App() {
  const [initialRole] = useState<WindowRole | null>(() => detectInitialWindowRole());
  const sourceMode = useRuntimeStore((s) => s.sourceMode);
  const windowRole = useRuntimeStore((s) => s.windowRole);
  const phase = useRuntimeStore((s) => s.phase);
  const errorDetail = useRuntimeStore((s) => s.errorDetail);

  useEffect(() => {
    const unsubscribeRestarted = subscribeRuntimeRestarted((payload) => {
      void runtimeSession.handleRuntimeRestarted(payload.reason);
    });
    void runtimeSession.start();
    return () => {
      unsubscribeRestarted();
      runtimeSession.dispose();
    };
  }, []);

  const role = windowRole ?? initialRole;
  const isWorkbench = role === 'workbench';

  return (
    <div
      className={
        isWorkbench
          ? 'flex min-h-screen flex-col bg-slate-950 text-slate-100'
          : 'flex h-screen flex-col overflow-hidden bg-slate-950 text-slate-100'
      }
    >
      {__DAAM_DEV_CONFIG__?.enabled && sourceMode === 'chrome-dev' && role && (
        <DevRoleBar activeRole={role} />
      )}
      <div
        className={
          isWorkbench
            ? 'flex-1'
            : 'flex min-h-0 flex-1 items-center justify-center overflow-hidden p-1'
        }
      >
        {role === 'pet' && <PetView />}
        {role === 'bubble' && <BubbleView />}
        {role === 'workbench' && <WorkbenchView />}
        {role === null && (
          <main
            data-testid="window-role-fallback"
            className="flex max-h-full w-full max-w-[320px] flex-col gap-2 overflow-hidden rounded-xl border border-slate-700/90 bg-slate-900/90 p-3 text-xs text-slate-200 shadow-lg"
          >
            <div className="flex shrink-0 items-center justify-between gap-2">
              <span className="font-semibold text-sky-300">DAAM</span>
              <StatusBadge phase={phase} compact />
            </div>
            <p className="min-h-0 flex-1 overflow-y-auto break-words text-[11px] leading-snug text-slate-300">
              {errorDetail ?? '正在解析窗口角色…'}
            </p>
            {phase !== 'initializing' && (
              <button
                type="button"
                onClick={() => runtimeSession.retry()}
                className="shrink-0 self-end rounded border border-slate-600 bg-slate-800 px-2.5 py-1 text-[11px] text-slate-200 hover:border-slate-400"
              >
                重试
              </button>
            )}
          </main>
        )}
      </div>
    </div>
  );
}

export default App;
