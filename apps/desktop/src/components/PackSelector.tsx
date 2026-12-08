import { useRuntimeStore } from '../store/runtimeStore';
import { runtimeSession } from '../transport/client';

export function PackSelector() {
  const phase = useRuntimeStore((s) => s.phase);
  const snapshot = useRuntimeStore((s) => s.snapshot);
  const packs = useRuntimeStore((s) => s.packs);
  const packsLoading = useRuntimeStore((s) => s.packsLoading);
  const packsError = useRuntimeStore((s) => s.packsError);
  const switchingPackId = useRuntimeStore((s) => s.switchingPackId);

  const activePackId = snapshot?.active_pack_id ?? null;

  return (
    <section
      data-testid="pack-selector"
      className="rounded-xl border border-slate-800 bg-slate-900/75 p-3"
    >
      <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-xs font-semibold text-slate-100">角色包选择与校验</h2>
          <p className="text-[11px] text-slate-400">
            仅可切换至已通过契约校验的角色包；跨窗口通过 pack.switched 同步。
          </p>
        </div>
        <button
          type="button"
          disabled={phase !== 'connected' || packsLoading}
          onClick={() => void runtimeSession.fetchPacks()}
          className="rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1 text-[11px] text-slate-200 hover:border-sky-400 disabled:cursor-not-allowed disabled:opacity-45"
        >
          {packsLoading ? '刷新中…' : '刷新列表'}
        </button>
      </div>

      {activePackId === 'unavailable' && (
        <div
          data-testid="pack-unavailable-banner"
          className="mb-2 rounded-lg border border-rose-500/50 bg-rose-500/10 px-3 py-2 text-[11px] text-rose-200"
        >
          当前没有可用的有效角色包（active_pack_id = unavailable），界面已临时回退至内置占位展示。
        </div>
      )}

      {packsError && (
        <div
          data-testid="pack-selector-error"
          className="mb-2 rounded-lg border border-amber-500/50 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-200"
        >
          {packsError}
        </div>
      )}

      {packs.length === 0 ? (
        <p className="rounded-lg border border-slate-800 bg-slate-950/70 px-3 py-2 text-xs text-slate-400">
          {packsLoading ? '正在加载角色包清单…' : '尚未加载到角色包清单，连接就绪后将自动拉取。'}
        </p>
      ) : (
        <ul className="space-y-2">
          {packs.map((pack) => {
            const isCurrent = pack.is_active || (pack.valid && pack.id === activePackId);
            const isSwitching = switchingPackId === pack.id;
            const disabled =
              !pack.valid || isCurrent || phase !== 'connected' || switchingPackId !== null;
            const displayName = pack.manifest?.display_name ?? pack.id;

            return (
              <li
                key={`${pack.source}:${pack.id}:${pack.validation_error ?? 'ok'}`}
                data-testid={`pack-item-${pack.id}`}
                className={`rounded-lg border p-2.5 text-xs ${
                  isCurrent
                    ? 'border-sky-500/60 bg-sky-500/10'
                    : pack.valid
                      ? 'border-slate-800 bg-slate-950/70'
                      : 'border-rose-500/40 bg-rose-950/20'
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="truncate font-semibold text-slate-100">{displayName}</span>
                      <span className="rounded border border-slate-700 bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-300">
                        {pack.source === 'sample' ? '示例包' : '用户包'}
                      </span>
                      {pack.valid ? (
                        <span className="rounded border border-emerald-500/40 bg-emerald-500/15 px-1.5 py-0.5 text-[10px] text-emerald-300">
                          有效
                        </span>
                      ) : (
                        <span className="rounded border border-rose-500/50 bg-rose-500/15 px-1.5 py-0.5 text-[10px] text-rose-300">
                          校验失败
                        </span>
                      )}
                      {isCurrent && (
                        <span className="rounded border border-sky-400/50 bg-sky-500/20 px-1.5 py-0.5 text-[10px] text-sky-200">
                          当前使用
                        </span>
                      )}
                    </div>
                    <div className="mt-0.5 font-mono text-[11px] text-slate-400">
                      id={pack.id}
                      {pack.manifest
                        ? ` · v${pack.manifest.version} · ${pack.manifest.avatar.renderer}`
                        : ''}
                    </div>
                  </div>

                  <button
                    type="button"
                    disabled={disabled}
                    onClick={() => void runtimeSession.switchActivePack(pack.id)}
                    className={`shrink-0 rounded-lg border px-2.5 py-1 text-[11px] font-medium ${
                      isCurrent
                        ? 'border-sky-500/40 bg-sky-500/20 text-sky-200'
                        : 'border-slate-600 bg-slate-800 text-slate-100 hover:border-sky-400'
                    } disabled:cursor-not-allowed disabled:opacity-45`}
                  >
                    {isCurrent
                      ? '已激活'
                      : isSwitching
                        ? '切换中…'
                        : pack.valid
                          ? '切换使用'
                          : '不可选择'}
                  </button>
                </div>

                {!pack.valid && pack.validation_error && (
                  <p
                    data-testid={`pack-error-${pack.id}`}
                    className="mt-1.5 rounded border border-rose-500/40 bg-rose-500/10 px-2 py-1 text-[11px] text-rose-200"
                  >
                    校验错误：{pack.validation_error}
                  </p>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
