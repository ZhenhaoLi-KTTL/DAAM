import { useState } from 'react';
import { recallPetWindow } from '../config/desktopIpc';
import { DEFAULT_SAMPLE_PACK } from '../config/samplePack';
import { RESTART_REASON_LABELS } from '../ops/opsState';
import { useRuntimeStore, type WorkbenchTab } from '../store/runtimeStore';
import { runtimeSession } from '../transport/client';
import type { AvatarState } from '../types/protocol';
import { AiSettingsPanel } from './AiSettingsPanel';
import { AvatarCanvas } from './AvatarCanvas';
import { ChatPanel } from './ChatPanel';
import { OpsHealthPanel } from './OpsHealthPanel';
import { PackSelector } from './PackSelector';
import { StatusBadge } from './StatusBadge';
import { TodayPanel } from './TodayPanel';

const AVATAR_STATES: AvatarState[] = [
  'idle',
  'listening',
  'thinking',
  'speaking',
  'happy',
  'concerned',
  'reminding',
  'sleepy',
];

const WORKBENCH_TABS: Array<{ tab: WorkbenchTab; label: string }> = [
  { tab: 'today', label: '今日日程与打卡' },
  { tab: 'chat', label: '伴侣陪聊' },
  { tab: 'profile', label: '角色包与状态机' },
  { tab: 'quota', label: 'AI 设置与用量' },
  { tab: 'health', label: '运行体检与协议日志' },
];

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
  const activeManifest = useRuntimeStore((s) => s.activeManifest);
  const activeWorkbenchTab = useRuntimeStore((s) => s.activeWorkbenchTab);
  const lastNavigation = useRuntimeStore((s) => s.lastNavigation);
  const lastPongTs = useRuntimeStore((s) => s.lastPongTs);
  const lastFeedback = useRuntimeStore((s) => s.lastFeedback);
  const shutdownInfo = useRuntimeStore((s) => s.shutdownInfo);
  const errorDetail = useRuntimeStore((s) => s.errorDetail);
  const protocolLog = useRuntimeStore((s) => s.protocolLog);
  const ops = useRuntimeStore((s) => s.ops);
  const setWorkbenchTab = useRuntimeStore((s) => s.setWorkbenchTab);

  const [recallNotice, setRecallNotice] = useState<string | null>(null);

  const manifest = activeManifest ?? DEFAULT_SAMPLE_PACK;
  const packId = snapshot?.active_pack_id ?? manifest.id;
  const avatarState = snapshot?.avatar_state ?? manifest.avatar.default_state;
  const stateAsset = manifest.avatar.fsm_states[avatarState] ?? manifest.avatar.fsm_states.idle;
  const actualProvider =
    ops.systemStatus?.active_provider ??
    snapshot?.active_provider ??
    health?.active_provider ??
    '-';
  const safeMode = ops.systemStatus?.safe_mode ?? snapshot?.safe_mode ?? health?.safe_mode ?? false;
  const killSwitchMode =
    ops.systemStatus?.kill_switch_mode ??
    snapshot?.kill_switch_mode ??
    health?.kill_switch_mode ??
    'normal';

  const canRetry =
    phase === 'auth_failed' ||
    phase === 'ipc_error' ||
    phase === 'disconnected' ||
    phase === 'stopped';

  const currentTab: WorkbenchTab =
    activeWorkbenchTab === 'chat' ||
    activeWorkbenchTab === 'profile' ||
    activeWorkbenchTab === 'quota' ||
    activeWorkbenchTab === 'health'
      ? activeWorkbenchTab
      : 'today';

  const handleRecallPet = async () => {
    setRecallNotice(null);
    try {
      const invoked = await recallPetWindow();
      if (invoked) {
        useRuntimeStore.getState().appendLog('sys', 'invoke recall_pet_window 完成');
        setRecallNotice('已将桌宠召回至主显示器工作区中心。');
      } else {
        setRecallNotice('当前处于浏览器直连模式，召回桌宠仅在 Tauri 桌面容器内生效。');
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      useRuntimeStore.getState().appendLog('sys', `invoke recall_pet_window 失败: ${message}`);
      setRecallNotice(`召回桌宠失败：${message}`);
    }
  };

  return (
    <main
      data-testid="workbench-window-view"
      className="mx-auto flex w-full max-w-4xl flex-col gap-4 p-4 text-slate-100"
    >
      <header className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-700/90 bg-slate-900/90 px-4 py-3">
        <div>
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="text-base font-semibold tracking-wide text-slate-50">
              DAAM M1 桌面工作台
            </h1>
            <StatusBadge phase={phase} />
            {safeMode && (
              <span
                data-testid="workbench-safe-mode-badge"
                className="rounded border border-amber-500/60 bg-amber-500/15 px-2 py-0.5 text-[11px] font-medium text-amber-200"
              >
                安全模式
              </span>
            )}
            {killSwitchMode !== 'normal' && (
              <span
                data-testid="workbench-kill-switch-badge"
                className={`rounded border px-2 py-0.5 text-[11px] font-medium ${
                  killSwitchMode === 'kill'
                    ? 'border-rose-500/60 bg-rose-500/15 text-rose-200'
                    : 'border-amber-500/60 bg-amber-500/15 text-amber-200'
                }`}
              >
                {killSwitchMode === 'kill' ? '紧急停止' : '勿扰模式'}
              </span>
            )}
          </div>
          <p className="mt-1 text-xs text-slate-400">
            运行来源: {sourceMode ?? '未知'} · 窗口标签: {windowLabel ?? '未解析'} (WS 角色:{' '}
            {windowRole ?? '-'}) · 角色包: {manifest.display_name} ({packId})
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            data-testid="recall-pet-button"
            onClick={() => void handleRecallPet()}
            className="rounded-lg border border-sky-500/60 bg-sky-500/15 px-3 py-1.5 text-xs font-medium text-sky-200 hover:bg-sky-500/25"
          >
            召回桌宠
          </button>
          <button
            type="button"
            onClick={() => runtimeSession.retry()}
            className="rounded-lg border border-slate-600 bg-slate-800 px-3 py-1.5 text-xs font-medium text-slate-100 hover:border-sky-400"
          >
            {canRetry ? '手动重试连接' : '重新握手连接'}
          </button>
        </div>
      </header>

      {recallNotice && (
        <div
          data-testid="recall-pet-notice"
          className="rounded-xl border border-sky-500/40 bg-sky-500/10 px-4 py-2 text-xs text-sky-100"
        >
          {recallNotice}
        </div>
      )}

      {ops.lastRestartNotice && phase === 'connected' && (
        <div
          data-testid="runtime-restarted-banner"
          className="flex items-center justify-between gap-2 rounded-xl border border-sky-500/50 bg-sky-500/10 px-4 py-2 text-xs text-sky-100"
        >
          <span>
            已响应托盘「{RESTART_REASON_LABELS[ops.lastRestartNotice.reason]}
            」并自动重连新后端（无需刷新页面， safe_mode={safeMode ? 'true' : 'false'}）。
          </span>
          <button
            type="button"
            onClick={() =>
              useRuntimeStore.getState().updateOps((prev) => ({ ...prev, lastRestartNotice: null }))
            }
            className="shrink-0 rounded border border-sky-400/40 px-2 py-0.5 text-[11px] hover:bg-sky-500/20"
          >
            知道了
          </button>
        </div>
      )}

      {lastNavigation && (
        <div
          data-testid="navigation-banner"
          className="rounded-xl border border-emerald-500/40 bg-emerald-500/10 px-4 py-2 text-xs text-emerald-100"
        >
          来自桌面导航：已切换至 <span className="font-mono">{lastNavigation.route}</span>（
          {lastNavigation.ts}）
        </div>
      )}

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

      <nav className="flex flex-wrap items-center gap-2 rounded-xl border border-slate-800 bg-slate-900/75 p-2">
        {WORKBENCH_TABS.map((item) => {
          const active = currentTab === item.tab;
          return (
            <button
              key={item.tab}
              type="button"
              data-testid={`tab-${item.tab}`}
              onClick={() => setWorkbenchTab(item.tab)}
              className={`rounded-lg px-3 py-1.5 text-xs font-medium transition-colors ${
                active
                  ? 'border border-sky-500/60 bg-sky-500/20 text-sky-200'
                  : 'border border-transparent text-slate-300 hover:border-slate-700 hover:bg-slate-800'
              }`}
            >
              {item.label}
            </button>
          );
        })}
      </nav>

      {currentTab === 'today' && (
        <div className="space-y-4">
          <section className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-slate-800 bg-slate-900/75 p-4">
            <div className="flex items-center gap-4">
              <AvatarCanvas
                packId={packId}
                manifest={manifest}
                avatarState={avatarState}
                enabled={phase === 'connected'}
              />
              <div>
                <div className="text-sm font-semibold text-slate-100">{manifest.display_name}</div>
                <div className="mt-0.5 text-xs text-slate-300">
                  当前状态：{stateAsset.caption ?? avatarState}（
                  <span className="font-mono text-sky-300">{avatarState}</span>）
                </div>
                <div className="mt-1 text-[11px] text-slate-400">
                  渲染器：{manifest.avatar.renderer} · 当前提供方：{actualProvider} · 模式：
                  {snapshot?.llm_mode ?? health?.llm_mode ?? '-'} · 安全模式：
                  {safeMode ? '是' : '否'}
                </div>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                data-testid="today-open-chat-button"
                onClick={() => setWorkbenchTab('chat')}
                className="rounded-lg border border-emerald-500/60 bg-emerald-500/15 px-3 py-1.5 text-xs font-medium text-emerald-200 hover:bg-emerald-500/25"
              >
                打开陪聊
              </button>
              <button
                type="button"
                disabled={phase !== 'connected'}
                onClick={() => runtimeSession.sendPetInteract('poke')}
                className="rounded-lg border border-sky-500/60 bg-sky-500/20 px-3 py-1.5 text-xs font-medium text-sky-200 hover:bg-sky-500/30 disabled:cursor-not-allowed disabled:opacity-45"
              >
                轻戳互动
              </button>
              <button
                type="button"
                disabled={phase !== 'connected'}
                onClick={() => runtimeSession.sendPetInteract('click')}
                className="rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs text-slate-200 hover:border-sky-400 disabled:cursor-not-allowed disabled:opacity-45"
              >
                发送问候
              </button>
              <button
                type="button"
                disabled={phase !== 'connected'}
                onClick={() => runtimeSession.sendStateSyncRequest()}
                className="rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs text-slate-200 hover:border-sky-400 disabled:cursor-not-allowed disabled:opacity-45"
              >
                同步三窗状态
              </button>
              <button
                type="button"
                data-testid="today-open-profile-button"
                onClick={() => setWorkbenchTab('profile')}
                className="rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs text-slate-200 hover:border-sky-400"
              >
                切换角色包
              </button>
            </div>
          </section>

          <TodayPanel />
        </div>
      )}

      {currentTab === 'chat' && <ChatPanel />}

      {currentTab === 'quota' && <AiSettingsPanel />}

      {currentTab === 'profile' && (
        <div className="space-y-4">
          <PackSelector />

          <section className="rounded-xl border border-slate-800 bg-slate-900/75 p-3">
            <h2 className="mb-2 text-xs font-semibold text-slate-100">
              当前角色包 8 态头像状态机 ({manifest.id})
            </h2>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
              {AVATAR_STATES.map((stateName) => {
                const entry = manifest.avatar.fsm_states[stateName];
                const isActive = stateName === avatarState;
                return (
                  <div
                    key={stateName}
                    className={`rounded-lg border p-2 text-xs ${
                      isActive
                        ? 'border-sky-500/60 bg-sky-500/10'
                        : 'border-slate-800 bg-slate-950/70'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-1">
                      <span className="font-mono font-semibold text-slate-100">{stateName}</span>
                      <span className="font-mono text-[10px] text-sky-300">
                        {entry.fallback_glyph}
                      </span>
                    </div>
                    <div className="mt-1 text-[11px] text-slate-300">{entry.caption ?? '-'}</div>
                    <div className="mt-0.5 truncate font-mono text-[10px] text-slate-400">
                      {entry.asset ?? '(使用占位徽标)'} · {entry.frames}f/{entry.fps}fps
                    </div>
                  </div>
                );
              })}
            </div>
          </section>
        </div>
      )}

      {currentTab === 'health' && (
        <div className="space-y-4">
          <OpsHealthPanel />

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
              <div
                data-testid="snapshot-summary"
                className="mt-1 text-xs font-medium text-slate-100"
              >
                LLM={snapshot?.llm_mode ?? health?.llm_mode ?? '-'} · 健康=
                {snapshot?.runtime_health ?? '-'} · 总闸={snapshot?.kill_switch_mode ?? '-'}
              </div>
              <div className="mt-1 text-[11px] text-slate-400">
                头像: {snapshot?.avatar_state ?? '-'} · 引擎: {actualProvider} · 安全模式:{' '}
                {safeMode ? '是' : '否'} · 会话: {connectionId ? connectionId.slice(0, 10) : '-'}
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
              <span
                data-testid="last-pong"
                className="ml-auto font-mono text-[11px] text-emerald-300"
              >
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
        </div>
      )}
    </main>
  );
}
