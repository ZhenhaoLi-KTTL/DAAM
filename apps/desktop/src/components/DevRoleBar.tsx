import type { WindowRole } from '../types/protocol';

const ROLES: { role: WindowRole; label: string }[] = [
  { role: 'pet', label: 'pet_window (桌宠)' },
  { role: 'bubble', label: 'bubble_window (气泡)' },
  { role: 'workbench', label: 'workbench_window (工作台)' },
];

export function DevRoleBar({ activeRole }: { activeRole: WindowRole }) {
  return (
    <nav
      aria-label="Chrome 开发模式窗口角色切换"
      className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-700/80 bg-slate-900/95 px-3 py-1.5 text-xs text-slate-300"
    >
      <span className="font-medium text-sky-300">Chrome Dev 角色入口</span>
      <div className="flex flex-wrap items-center gap-1.5">
        {ROLES.map((item) => {
          const active = item.role === activeRole;
          return (
            <a
              key={item.role}
              href={`?window=${item.role}`}
              className={`rounded border px-2 py-0.5 transition ${
                active
                  ? 'border-sky-400 bg-sky-500/20 font-semibold text-sky-200'
                  : 'border-slate-700 bg-slate-800/80 text-slate-300 hover:border-slate-500'
              }`}
            >
              {item.label}
            </a>
          );
        })}
      </div>
    </nav>
  );
}
