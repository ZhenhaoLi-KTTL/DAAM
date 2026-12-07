import type { ConnectionPhase } from '../store/runtimeStore';

const PHASE_META: Record<ConnectionPhase, { label: string; badgeClass: string }> = {
  initializing: {
    label: '初始化中',
    badgeClass: 'bg-slate-700/80 text-slate-200 border-slate-500/50',
  },
  connecting: {
    label: '正在连接',
    badgeClass: 'bg-sky-500/20 text-sky-300 border-sky-400/50',
  },
  connected: {
    label: '已连接',
    badgeClass: 'bg-emerald-500/20 text-emerald-300 border-emerald-400/50',
  },
  auth_failed: {
    label: '鉴权失败',
    badgeClass: 'bg-amber-500/20 text-amber-300 border-amber-400/60',
  },
  ipc_error: {
    label: 'IPC / 配置异常',
    badgeClass: 'bg-rose-500/20 text-rose-300 border-rose-400/60',
  },
  stopped: {
    label: '后端已停止',
    badgeClass: 'bg-slate-600/40 text-slate-300 border-slate-400/50',
  },
  disconnected: {
    label: '连接断开',
    badgeClass: 'bg-rose-500/20 text-rose-300 border-rose-400/50',
  },
};

export function StatusBadge({
  phase,
  compact = false,
}: {
  phase: ConnectionPhase;
  compact?: boolean;
}) {
  const meta = PHASE_META[phase];
  return (
    <span
      data-testid="connection-status"
      data-phase={phase}
      className={`inline-flex items-center rounded border font-medium ${meta.badgeClass} ${
        compact ? 'px-1.5 py-0.5 text-[10px]' : 'px-2.5 py-0.5 text-xs'
      }`}
    >
      {meta.label}
    </span>
  );
}
