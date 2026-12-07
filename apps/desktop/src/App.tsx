import { useEffect } from 'react';
import { BubbleView } from './components/BubbleView';
import { DevRoleBar } from './components/DevRoleBar';
import { PetView } from './components/PetView';
import { WorkbenchView } from './components/WorkbenchView';
import { useRuntimeStore } from './store/runtimeStore';
import { runtimeSession } from './transport/client';

export function App() {
  const sourceMode = useRuntimeStore((s) => s.sourceMode);
  const windowRole = useRuntimeStore((s) => s.windowRole);

  useEffect(() => {
    void runtimeSession.start();
    return () => {
      runtimeSession.dispose();
    };
  }, []);

  const role = windowRole ?? 'workbench';

  return (
    <div className="flex min-h-screen flex-col bg-slate-950 text-slate-100">
      {__DAAM_DEV_CONFIG__?.enabled && sourceMode === 'chrome-dev' && (
        <DevRoleBar activeRole={role} />
      )}
      <div
        className={role === 'workbench' ? 'flex-1' : 'flex flex-1 items-center justify-center p-1'}
      >
        {role === 'pet' && <PetView />}
        {role === 'bubble' && <BubbleView />}
        {role === 'workbench' && <WorkbenchView />}
      </div>
    </div>
  );
}

export default App;
