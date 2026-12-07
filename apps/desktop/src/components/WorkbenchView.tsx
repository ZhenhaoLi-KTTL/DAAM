import { DEFAULT_SAMPLE_PACK } from '../config/samplePack';
import { useRuntimeStore } from '../store/runtimeStore';
import { runtimeSession } from '../transport/client';
import { StatusBadge } from './StatusBadge';

export function WorkbenchView() {
  const phase = useRuntimeStore((s) => s.phase);
  const sourceMode = useRuntimeStore((s) => s.sourceMode);
  const windowLabel = useRuntimeStore((s) => s.windowLabel);
  const windowRole = useRuntimeStore((s) => s.windowRole);
  const runtimeSummary = useRuntimeStore((s) => s.runtimeSummary);
  const health = useRuntimeStore((s) => s.health);
  const unauthProbe = useRuntimeStore((s) => s.unauthProbe);
  const connectionId = useRuntimeStore((s) => s.connectionId);
  const snapshot = useRuntimeStore((s) => s.snapshot);
  const lastPongTs = useRuntimeStore((s) => s.lastPongTs);
  const lastFeedback = useRuntimeStore((s) => s.lastFeedback);
  const shutdownInfo = useRuntimeStore((s) => s.shutdownInfo);
  const errorDetail = useRuntimeStore((s) => s.errorDetail);
  const protocolLog = useRuntimeStore((s) => s.protocolLog);

  const canRetry =
    phase === 'auth_failed' ||
    phase === 'ipc_error' ||
    phase === 'disconnected' ||
    phase === 'stopped';

  return (
    <main
      data-testid="workbench-window-view"
      className="mx-auto flex w-full max-w-4xl flex-col gap-4 p-4 text-slate-100"
    >
      <header className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-700/90 bg-slate-900/90 px-4 py-3">
        <div>
          <div className="flex items-center gap-2.5">
            <h1 className="text-base font-semibold tracking-wide text-slate-50">
              DAAM M0 桌面工作台
            </h1>
            <StatusBadge phase={phase} />
          </div>
          <p className="mt-1 text-xs text-slate-400">
            运行来源: {sourceMode ?? '未知'} · 窗口标签: {windowLabel ?? '未解析'} (WS 角色:{' '}
            {windowRole ?? '-'}) · 角色包: {DEFAULT_SAMPLE_PACK.display_name} (
            {snapshot?.active_pack_id ?? DEFAULT_SAMPLE_PACK.id})
          </p>
        </div>
        <button
          type="button"
          onClick={() => runtimeSession.retry()}
          className="rounded-lg border border-slate-600 bg-slate-800 px-3 py-1.5 text-xs font-medium text-slate-100 hover:border-sky-400"
        >
          {canRetry ? '手动重试连接' : '重新握手连接'}
        </button>
      </header>

      {(errorDetail || shutdownInfo) && (
        <section
          data-testid="diagnostic-banner"
          className={`rounded-xl border px-4 py-3 text-xs ${
            phase === 'auth_failed' || phase === 'ipc_error'
              ? 'border-amber-500/60 bg-amber-500/10 text-amber-100'
              : 'border-slate-600 bg-slate-800/80 text-slate-200'
          }`}
        >
          <div className="font-semibold">
            {phase === 'stopped'
              ? '会话已按后端关停通知结束（不自动重连）'
              : phase === 'auth_failed'
                ? '鉴权未通过（已停止自动重连，请核对令牌后手动重试）'
                : '运行诊断信息'}
          </div>
          {errorDetail && <p className="mt-1">{errorDetail}</p>}
          {shutdownInfo && (
            <p data-testid="shutdown-evidence" className="mt-1 font-mono text-[11px] text-sky-300">
              reason={shutdownInfo.reason ?? '-'} · closeCode=
              {shutdownInfo.closeCode === null ? 'pending' : shutdownInfo.closeCode} · ts=
              {shutdownInfo.ts}
            </p>
          )}
        </section>
      )}

      <section className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
        <div className="rounded-xl border border-slate-800 bg-slate-900/75 p-3">
          <div className="text-[11px] text-slate-400">后端端点 (127.0.0.1)</div>
          <div data-testid="backend-endpoint" className="mt-1 font-mono text-xs text-sky-300">
            {runtimeSummary?.httpBaseUrl ?? '-'}
          </div>
          <div className="mt-1 font-mono text-[11px] text-slate-400">
            {runtimeSummary?.wsUrl ?? '-'}
          </div>
        </div>

        <div className="rounded-xl border border-slate-800 bg-slate-900/75 p-3">
          <div className="text-[11px] text-slate-400">HTTP /health 与鉴权凭据</div>
          <div data-testid="health-summary" className="mt-1 text-xs font-medium text-slate-100">
            {health
              ? `HTTP ${health.httpStatus} · ${health.status} · ${health.protocol_version}`
              : '尚未完成 /health 校验'}
          </div>
          <div className="mt-1 text-[11px] text-slate-400">
            X-DAAM-Token: {runtimeSummary?.tokenLoaded ? '已加载 [已脱敏]' : '未加载'}
          </div>
        </div>

        <div className="rounded-xl border border-slate-800 bg-slate-900/75 p-3">
          <div className="text-[11px] text-slate-400">运行模式与快照状态</div>
          <div data-testid="snapshot-summary" className="mt-1 text-xs font-medium text-slate-100">
            LLM={snapshot?.llm_mode ?? health?.llm_mode ?? '-'} · 健康=
            {snapshot?.runtime_health ?? '-'} · 总闸={snapshot?.kill_switch_mode ?? '-'}
          </div>
          <div className="mt-1 text-[11px] text-slate-400">
            头像状态: {snapshot?.avatar_state ?? '-'} · 会话 ID:{' '}
            {connectionId ? connectionId.slice(0, 12) : '-'}
          </div>
        </div>
      </section>

      <section className="flex flex-wrap items-center gap-2 rounded-xl border border-slate-800 bg-slate-900/75 p-3">
        <button
          type="button"
          onClick={() => void runtimeSession.refreshHealth()}
          className="rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs hover:border-sky-400"
        >
          刷新 /health (带令牌)
        </button>
        <button
          type="button"
          onClick={() => void runtimeSession.probeUnauthenticatedHealth()}
          className="rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs hover:border-amber-400"
        >
          无令牌 401/CORS 诊断
        </button>
        <button
          type="button"
          disabled={phase !== 'connected'}
          onClick={() => runtimeSession.sendPing()}
          className="rounded-lg border border-sky-500/60 bg-sky-500/20 px-3 py-1.5 text-xs text-sky-200 hover:bg-sky-500/30 disabled:cursor-not-allowed disabled:opacity-45"
        >
          发送 Ping
        </button>
        <button
          type="button"
          disabled={phase !== 'connected'}
          onClick={() => runtimeSession.sendStateSyncRequest()}
          className="rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs hover:border-sky-400 disabled:cursor-not-allowed disabled:opacity-45"
        >
          请求 state.sync_request
        </button>
        <button
          type="button"
          disabled={phase !== 'connected'}
          onClick={() => runtimeSession.sendPetInteract('poke')}
          className="rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs hover:border-amber-400 disabled:cursor-not-allowed disabled:opacity-45"
        >
          测试动作 (pet.interact)
        </button>
        {lastPongTs && (
          <span data-testid="last-pong" className="ml-auto font-mono text-[11px] text-emerald-300">
            pong @ {lastPongTs}
          </span>
        )}
      </section>

      {(lastFeedback || unauthProbe) && (
        <section className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          {lastFeedback && (
            <div
              data-testid="workbench-feedback"
              className="rounded-xl border border-amber-500/50 bg-amber-500/10 p-3 text-xs text-amber-100"
            >
              <div className="font-semibold">动作反馈 ({lastFeedback.code})</div>
              <p className="mt-1">{lastFeedback.message}</p>
            </div>
          )}
          {unauthProbe && (
            <div
              data-testid="unauth-probe-result"
              className="rounded-xl border border-slate-700 bg-slate-900/90 p-3 text-xs text-slate-200"
            >
              <div className="font-semibold">
                无令牌 /health 探测结果：HTTP {unauthProbe.httpStatus ?? 'ERR'} · CORS{' '}
                {unauthProbe.corsReadable ? '响应头可读' : '不可读'}
              </div>
              <p className="mt-1 text-slate-400">{unauthProbe.detail}</p>
            </div>
          )}
        </section>
      )}

      <section className="rounded-xl border border-slate-800 bg-slate-950/90 p-3">
        <div className="mb-2 flex items-center justify-between text-xs text-slate-400">
          <span>协议消息序列（已脱敏）</span>
          <span>数据目录: {runtimeSummary?.dataDir ?? '-'}</span>
        </div>
        <ol
          data-testid="protocol-log"
          className="max-h-52 space-y-1 overflow-y-auto font-mono text-[11px]"
        >
          {protocolLog.map((entry) => (
            <li key={entry.id} className="text-slate-300">
              <span className="text-slate-500">[{entry.at}]</span>{' '}
              <span className="text-sky-400">[{entry.direction}]</span> {entry.summary}
            </li>
          ))}
        </ol>
      </section>
    </main>
  );
}
