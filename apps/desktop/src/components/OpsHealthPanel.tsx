import { useEffect, useRef, useState } from 'react';
import {
  BACKUP_KIND_LABELS,
  formatBytes,
  formatTableCounts,
  HEALTH_STATUS_LABELS,
  KILL_SWITCH_LABELS,
} from '../ops/opsState';
import { useRuntimeStore } from '../store/runtimeStore';
import { runtimeSession } from '../transport/client';
import type { KillSwitchMode, SnapshotKeyMode, SystemIssueSeverity } from '../types/protocol';

const ISSUE_CARD_STYLE: Record<SystemIssueSeverity, string> = {
  info: 'border-sky-500/40 bg-sky-500/10 text-sky-100',
  yellow: 'border-amber-500/50 bg-amber-500/10 text-amber-100',
  red: 'border-rose-500/60 bg-rose-500/10 text-rose-100',
};

const HEALTH_BADGE_STYLE = {
  green: 'border-emerald-500/50 bg-emerald-500/15 text-emerald-200',
  yellow: 'border-amber-500/50 bg-amber-500/15 text-amber-200',
  red: 'border-rose-500/60 bg-rose-500/15 text-rose-200',
} as const;

export function OpsHealthPanel() {
  const phase = useRuntimeStore((s) => s.phase);
  const connectionId = useRuntimeStore((s) => s.connectionId);
  const snapshot = useRuntimeStore((s) => s.snapshot);
  const health = useRuntimeStore((s) => s.health);
  const ops = useRuntimeStore((s) => s.ops);

  const [exportKeyMode, setExportKeyMode] = useState<SnapshotKeyMode>('master_key');
  const [exportPassphrase, setExportPassphrase] = useState('');
  const [exportOutputPath, setExportOutputPath] = useState('');
  const [exportLocalError, setExportLocalError] = useState<string | null>(null);

  const [importInputPath, setImportInputPath] = useState('');
  const [importPassphrase, setImportPassphrase] = useState('');
  const [importLocalError, setImportLocalError] = useState<string | null>(null);

  const [copyStatus, setCopyStatus] = useState<string | null>(null);

  const autoFetchedConnRef = useRef<string | null>(null);
  const connected = phase === 'connected';

  useEffect(() => {
    if (!connected) {
      return;
    }
    if (
      !ops.systemStatus &&
      !ops.statusLoading &&
      !ops.statusError &&
      autoFetchedConnRef.current !== connectionId
    ) {
      autoFetchedConnRef.current = connectionId;
      void runtimeSession.fetchSystemStatus();
      void runtimeSession.fetchBackups();
    }
  }, [connected, connectionId, ops.systemStatus, ops.statusLoading, ops.statusError]);

  useEffect(() => {
    return () => {
      setExportPassphrase('');
      setImportPassphrase('');
    };
  }, []);

  const status = ops.systemStatus;
  const activeKillSwitch =
    status?.kill_switch_mode ?? snapshot?.kill_switch_mode ?? health?.kill_switch_mode ?? 'normal';
  const activeSafeMode = status?.safe_mode ?? snapshot?.safe_mode ?? health?.safe_mode ?? false;
  const activeHealth = status?.runtime_health ?? snapshot?.runtime_health ?? 'green';
  const activeProvider =
    status?.active_provider ?? snapshot?.active_provider ?? health?.active_provider ?? '-';

  const handleCopyPath = async (pathValue: string, label: string) => {
    setCopyStatus(null);
    if (!navigator.clipboard || typeof navigator.clipboard.writeText !== 'function') {
      setCopyStatus(`当前环境不支持剪贴板 API，请手动复制${label}。`);
      return;
    }
    try {
      await navigator.clipboard.writeText(pathValue);
      setCopyStatus(`已复制${label}到剪贴板。`);
    } catch {
      setCopyStatus(`剪贴板写入未授权，请手动复制${label}。`);
    }
  };

  const handleExportSnapshot = async () => {
    setExportLocalError(null);
    if (exportKeyMode === 'passphrase') {
      if (exportPassphrase.length < 8 || exportPassphrase.length > 256) {
        setExportLocalError('口令导出模式下，请输入 8–256 个字符的口令。');
        return;
      }
    }
    const result = await runtimeSession.exportSnapshot({
      keyMode: exportKeyMode,
      passphrase: exportKeyMode === 'passphrase' ? exportPassphrase : undefined,
      outputPath: exportOutputPath.trim() ? exportOutputPath.trim() : undefined,
    });
    if (result) {
      setExportPassphrase('');
      setExportOutputPath('');
    }
  };

  const handleImportSnapshot = async (dryRun: boolean) => {
    setImportLocalError(null);
    const trimmedPath = importInputPath.trim();
    if (!trimmedPath) {
      setImportLocalError('请填写待导入快照的文件名或本机绝对路径。');
      return;
    }
    if (importPassphrase.length > 256) {
      setImportLocalError('口令长度不能超过 256 个字符。');
      return;
    }
    const result = await runtimeSession.importSnapshot({
      inputPath: trimmedPath,
      passphrase: importPassphrase.length > 0 ? importPassphrase : undefined,
      dryRun,
    });
    if (result && !dryRun) {
      setImportPassphrase('');
    }
  };

  return (
    <div data-testid="ops-health-panel" className="space-y-4">
      <section
        data-testid="system-status-section"
        className="space-y-3 rounded-xl border border-slate-800 bg-slate-900/75 p-4"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-sm font-semibold text-slate-100">系统运行体检与问题卡片</h2>
              <span
                data-testid="ops-runtime-health-badge"
                className={`rounded border px-2 py-0.5 text-[11px] font-medium ${HEALTH_BADGE_STYLE[activeHealth]}`}
              >
                {HEALTH_STATUS_LABELS[activeHealth]}
              </span>
              {activeSafeMode && (
                <span
                  data-testid="ops-safe-mode-badge"
                  className="rounded border border-amber-500/60 bg-amber-500/15 px-2 py-0.5 text-[11px] font-medium text-amber-200"
                >
                  安全模式已开启
                </span>
              )}
            </div>
            <p className="mt-0.5 text-[11px] text-slate-400">
              汇总 /api/v1/system/status、当日配额消耗、最近已验证热备与中文恢复指引
            </p>
          </div>
          <button
            type="button"
            data-testid="ops-refresh-status-button"
            disabled={!connected || ops.statusLoading}
            onClick={() => {
              void runtimeSession.fetchSystemStatus();
              void runtimeSession.fetchBackups();
            }}
            className="rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs text-slate-100 hover:border-sky-400 disabled:cursor-not-allowed disabled:opacity-45"
          >
            {ops.statusLoading ? '刷新中…' : '刷新体检状态'}
          </button>
        </div>

        {ops.statusError && (
          <div
            data-testid="ops-status-error"
            className="rounded-lg border border-rose-500/50 bg-rose-500/10 px-3 py-2 text-xs text-rose-200"
          >
            {ops.statusError}
          </div>
        )}

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4 text-xs">
          <div className="rounded-lg border border-slate-800 bg-slate-950/75 p-2.5">
            <div className="text-[11px] text-slate-400">运行模式与提供方</div>
            <div data-testid="ops-status-provider" className="mt-1 font-medium text-slate-100">
              LLM={status?.llm_mode ?? snapshot?.llm_mode ?? '-'} · {activeProvider}
            </div>
            <div className="mt-0.5 text-[11px] text-slate-400">
              安全模式：{activeSafeMode ? '是' : '否'} · 总闸：
              {KILL_SWITCH_LABELS[activeKillSwitch]}
            </div>
          </div>

          <div className="rounded-lg border border-slate-800 bg-slate-950/75 p-2.5">
            <div className="text-[11px] text-slate-400">角色包与设备库版本</div>
            <div className="mt-1 truncate font-medium text-slate-100">
              {status?.active_pack_id ?? snapshot?.active_pack_id ?? '-'}
            </div>
            <div className="mt-0.5 truncate font-mono text-[11px] text-slate-400">
              schema v{status?.db_user_version ?? '-'} · {status?.device_id ?? '-'}
            </div>
          </div>

          <div className="rounded-lg border border-slate-800 bg-slate-950/75 p-2.5">
            <div className="text-[11px] text-slate-400">当日调用配额与 Token</div>
            <div className="mt-1 font-mono text-slate-100">
              {status
                ? `轻 ${status.today_usage.light_calls}/${status.daily_cap.light} · 规 ${status.today_usage.planning_calls}/${status.daily_cap.planning} · 重 ${status.today_usage.heavy_calls}/${status.daily_cap.heavy}`
                : '-'}
            </div>
            <div className="mt-0.5 font-mono text-[11px] text-slate-400">
              {status
                ? `In ${status.today_usage.input_tokens} / Out ${status.today_usage.output_tokens}`
                : '-'}
            </div>
          </div>

          <div className="rounded-lg border border-slate-800 bg-slate-950/75 p-2.5">
            <div className="text-[11px] text-slate-400">磁盘余量与最近已验证备份</div>
            <div className="mt-1 font-mono text-slate-100">
              {status ? `可用空间 ${formatBytes(status.disk_free_bytes)}` : '-'}
            </div>
            <div className="mt-0.5 truncate text-[11px] text-slate-400">
              {status?.last_backup
                ? `${BACKUP_KIND_LABELS[status.last_backup.backup_kind]} · ${formatBytes(status.last_backup.size_bytes)}`
                : '尚无已验证备份'}
            </div>
          </div>
        </div>

        <div data-testid="system-issues-list" className="space-y-2">
          {!status ? (
            <div className="rounded-lg border border-slate-800 bg-slate-950/60 px-3 py-2 text-xs text-slate-400">
              {ops.statusLoading ? '正在获取系统诊断卡片…' : '连接就绪后将自动加载系统诊断卡片。'}
            </div>
          ) : status.issues.length === 0 ? (
            <div
              data-testid="system-issues-empty"
              className="rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-100"
            >
              当前无异常告警卡片，数据库、凭据存储与运行模式均正常。
            </div>
          ) : (
            status.issues.map((issue) => (
              <article
                key={issue.code}
                data-testid={`issue-card-${issue.code}`}
                className={`space-y-1 rounded-xl border p-3 text-xs ${ISSUE_CARD_STYLE[issue.severity]}`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-semibold">{issue.title}</span>
                  <span className="rounded border border-current/30 px-1.5 py-0.5 font-mono text-[10px]">
                    {issue.code} · {issue.severity}
                  </span>
                </div>
                <p className="text-[11px] opacity-90">说明：{issue.what_happened}</p>
                <p className="text-[11px] opacity-90">影响：{issue.impact}</p>
                <p className="text-[11px] font-medium">建议操作：{issue.recovery_action}</p>
              </article>
            ))
          )}
        </div>
      </section>

      <section
        data-testid="kill-switch-section"
        className="space-y-3 rounded-xl border border-slate-800 bg-slate-900/75 p-4"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold text-slate-100">物理总闸（运行控制）</h2>
            <p className="mt-0.5 text-[11px] text-slate-400">
              切换到「紧急停止 (kill)」会立即取消进行中的伴侣聊天流并把后续对话切到本地 L0
              模板；「勿扰 (dnd)」保留工作台手动操作。
            </p>
          </div>
          <span
            data-testid="kill-switch-current"
            className="rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1 font-mono text-xs text-sky-300"
          >
            服务端确认模式：{KILL_SWITCH_LABELS[activeKillSwitch]} ({activeKillSwitch})
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {(['normal', 'dnd', 'kill'] as KillSwitchMode[]).map((mode) => {
            const active = activeKillSwitch === mode;
            const style =
              mode === 'kill'
                ? active
                  ? 'border-rose-400 bg-rose-500/25 text-rose-100'
                  : 'border-rose-500/40 bg-rose-500/10 text-rose-200 hover:bg-rose-500/20'
                : mode === 'dnd'
                  ? active
                    ? 'border-amber-400 bg-amber-500/25 text-amber-100'
                    : 'border-amber-500/40 bg-amber-500/10 text-amber-200 hover:bg-amber-500/20'
                  : active
                    ? 'border-emerald-400 bg-emerald-500/25 text-emerald-100'
                    : 'border-slate-700 bg-slate-800 text-slate-200 hover:border-emerald-400';
            return (
              <button
                key={mode}
                type="button"
                data-testid={`kill-switch-btn-${mode}`}
                disabled={!connected || ops.killSwitchSaving}
                onClick={() => void runtimeSession.setKillSwitchMode(mode)}
                className={`rounded-lg border px-3 py-1.5 text-xs font-medium disabled:cursor-not-allowed disabled:opacity-45 ${style}`}
              >
                {KILL_SWITCH_LABELS[mode]} ({mode})
              </button>
            );
          })}
        </div>

        {ops.killSwitchError && (
          <p data-testid="kill-switch-error" className="text-xs text-rose-300">
            {ops.killSwitchError}
          </p>
        )}
        {ops.killSwitchNotice && (
          <p data-testid="kill-switch-notice" className="text-xs text-emerald-300">
            {ops.killSwitchNotice}
          </p>
        )}
      </section>

      <section
        data-testid="backups-section"
        className="space-y-3 rounded-xl border border-slate-800 bg-slate-900/75 p-4"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold text-slate-100">SQLite 在线热备与保留策略</h2>
            <p data-testid="backup-retention-policy" className="mt-0.5 text-[11px] text-slate-400">
              保留策略：每日备份保留 {ops.retentionPolicy.daily_days} 天 · 月度备份保留{' '}
              {ops.retentionPolicy.monthly_months} 个月 · 手动备份永久保留直至主动清理
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              data-testid="ops-run-backup-button"
              disabled={!connected || ops.backupRunning}
              onClick={() => void runtimeSession.runBackup('manual')}
              className="rounded-lg border border-sky-500/60 bg-sky-500/20 px-3 py-1.5 text-xs font-medium text-sky-100 hover:bg-sky-500/30 disabled:cursor-not-allowed disabled:opacity-45"
            >
              {ops.backupRunning ? '备份校验中…' : '立即手动备份'}
            </button>
            <button
              type="button"
              data-testid="ops-refresh-backups-button"
              disabled={!connected || ops.backupsLoading}
              onClick={() => void runtimeSession.fetchBackups()}
              className="rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs text-slate-200 hover:border-sky-400 disabled:opacity-45"
            >
              {ops.backupsLoading ? '刷新中…' : '刷新列表'}
            </button>
          </div>
        </div>

        {ops.backupsError && (
          <p data-testid="ops-backups-error" className="text-xs text-rose-300">
            {ops.backupsError}
          </p>
        )}
        {ops.backupNotice && (
          <p data-testid="ops-backups-notice" className="text-xs text-emerald-300">
            {ops.backupNotice}
          </p>
        )}

        {ops.backups.length === 0 ? (
          <div
            data-testid="backup-records-empty"
            className="rounded-lg border border-slate-800 bg-slate-950/60 px-3 py-3 text-xs text-slate-400"
          >
            {ops.backupsLoading
              ? '正在读取备份历史…'
              : '暂无已记录备份，点击「立即手动备份」创建恢复点。'}
          </div>
        ) : (
          <ul data-testid="backup-records-list" className="max-h-52 space-y-1.5 overflow-y-auto">
            {ops.backups.map((record) => (
              <li
                key={record.id}
                data-testid={`backup-record-${record.id}`}
                className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-800 bg-slate-950/75 px-3 py-2 text-xs"
              >
                <div className="min-w-0 flex-1 space-y-0.5">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="font-medium text-slate-100">
                      {BACKUP_KIND_LABELS[record.backup_kind]}
                    </span>
                    <span
                      className={`rounded border px-1.5 py-0.5 text-[10px] ${
                        record.quick_check_ok
                          ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300'
                          : 'border-rose-500/50 bg-rose-500/10 text-rose-300'
                      }`}
                    >
                      {record.quick_check_ok ? 'quick_check 通过' : '校验失败'}
                    </span>
                    <span className="font-mono text-[10px] text-slate-400">
                      {formatBytes(record.size_bytes)} · v{record.db_user_version}
                    </span>
                  </div>
                  <div className="truncate font-mono text-[10px] text-slate-400">
                    {record.file_path}
                  </div>
                </div>
                <span className="shrink-0 font-mono text-[10px] text-slate-400">
                  {record.created_at}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section data-testid="snapshots-section" className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <div
          data-testid="snapshot-export-card"
          className="space-y-3 rounded-xl border border-slate-800 bg-slate-900/75 p-4"
        >
          <div>
            <h2 className="text-sm font-semibold text-slate-100">导出 AES-256-GCM 加密快照</h2>
            <p className="mt-0.5 text-[11px] text-slate-400">
              默认写入当前数据目录下的 <span className="font-mono">exports/</span>
              ；口令仅在内存表单暂存，导出成功后立即清零且绝不入日志。
            </p>
          </div>

          <div className="space-y-2 text-xs">
            <div className="flex flex-wrap items-center gap-2">
              <label className="text-slate-300">密钥模式</label>
              <select
                data-testid="snapshot-export-mode"
                value={exportKeyMode}
                onChange={(e) => {
                  const mode = e.target.value as SnapshotKeyMode;
                  setExportKeyMode(mode);
                  setExportLocalError(null);
                  if (mode === 'master_key') {
                    setExportPassphrase('');
                  }
                }}
                className="rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1 text-xs text-slate-100"
              >
                <option value="master_key">本机主密钥 (master_key)</option>
                <option value="passphrase">跨机迁移口令 (passphrase)</option>
              </select>
            </div>

            {exportKeyMode === 'passphrase' && (
              <input
                type="password"
                autoComplete="new-password"
                data-testid="snapshot-export-passphrase"
                value={exportPassphrase}
                onChange={(e) => setExportPassphrase(e.target.value)}
                placeholder="输入 8–256 位迁移口令（不保存）"
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-100 placeholder:text-slate-500"
              />
            )}

            <input
              type="text"
              data-testid="snapshot-export-output"
              value={exportOutputPath}
              onChange={(e) => setExportOutputPath(e.target.value)}
              placeholder="可选文件名（如 backup-m1.json，留空自动生成并落入 exports/）"
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 font-mono text-xs text-slate-100 placeholder:text-slate-500"
            />

            <button
              type="button"
              data-testid="snapshot-export-submit"
              disabled={!connected || ops.snapshotExporting}
              onClick={() => void handleExportSnapshot()}
              className="rounded-lg border border-sky-500/60 bg-sky-500/20 px-3 py-1.5 text-xs font-medium text-sky-100 hover:bg-sky-500/30 disabled:cursor-not-allowed disabled:opacity-45"
            >
              {ops.snapshotExporting ? '正在加密导出…' : '导出加密快照'}
            </button>
          </div>

          {(exportLocalError || ops.snapshotExportError) && (
            <p data-testid="snapshot-export-error" className="text-xs text-rose-300">
              {exportLocalError ?? ops.snapshotExportError}
            </p>
          )}

          {ops.lastExport && (
            <div
              data-testid="snapshot-export-result"
              className="space-y-1.5 rounded-lg border border-emerald-500/40 bg-emerald-950/20 p-3 text-[11px] text-emerald-100"
            >
              <div className="font-semibold">
                已导出（{ops.lastExport.key_mode} · schema v{ops.lastExport.schema_ver}）
              </div>
              <div className="break-all font-mono text-[10px] text-emerald-200">
                路径：{ops.lastExport.path}
              </div>
              <div className="break-all font-mono text-[10px] text-slate-300">
                SHA-256：{ops.lastExport.sha256}
              </div>
              <div>表计数：{formatTableCounts(ops.lastExport.table_counts)}</div>
              <div className="flex flex-wrap items-center gap-2 pt-1">
                <button
                  type="button"
                  data-testid="snapshot-fill-import-button"
                  onClick={() => setImportInputPath(ops.lastExport!.path)}
                  className="rounded border border-emerald-500/50 bg-emerald-500/15 px-2 py-0.5 text-[11px] text-emerald-100 hover:bg-emerald-500/25"
                >
                  填入导入路径
                </button>
                <button
                  type="button"
                  onClick={() => void handleCopyPath(ops.lastExport!.path, '快照路径')}
                  className="rounded border border-slate-600 bg-slate-800 px-2 py-0.5 text-[11px] text-slate-200 hover:border-sky-400"
                >
                  复制路径
                </button>
              </div>
            </div>
          )}
        </div>

        <div
          data-testid="snapshot-import-card"
          className="space-y-3 rounded-xl border border-slate-800 bg-slate-900/75 p-4"
        >
          <div>
            <h2 className="text-sm font-semibold text-slate-100">预演与导入加密快照</h2>
            <p className="mt-0.5 text-[11px] text-slate-400">
              支持本机绝对路径或 <span className="font-mono">exports/</span>{' '}
              下的文件名。请先执行「预演检查
              (dry_run)」核对变更，再确认合并；高版本契约会安全中止（409）。
            </p>
          </div>

          <div className="space-y-2 text-xs">
            <input
              type="text"
              data-testid="snapshot-import-input"
              value={importInputPath}
              onChange={(e) => {
                setImportInputPath(e.target.value);
                setImportLocalError(null);
                if (ops.lastImportPreview || ops.snapshotImportError) {
                  useRuntimeStore.getState().updateOps((prev) => ({
                    ...prev,
                    lastImportPreview: null,
                    snapshotImportError: null,
                  }));
                }
              }}
              placeholder="快照文件名或绝对路径（如 daam-xxx.json）"
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 font-mono text-xs text-slate-100 placeholder:text-slate-500"
            />
            <input
              type="password"
              autoComplete="current-password"
              data-testid="snapshot-import-passphrase"
              value={importPassphrase}
              onChange={(e) => {
                setImportPassphrase(e.target.value);
                setImportLocalError(null);
                if (ops.lastImportPreview || ops.snapshotImportError) {
                  useRuntimeStore.getState().updateOps((prev) => ({
                    ...prev,
                    lastImportPreview: null,
                    snapshotImportError: null,
                  }));
                }
              }}
              placeholder="若快照使用口令加密，请在此输入（本机主密钥模式留空）"
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-100 placeholder:text-slate-500"
            />

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                data-testid="snapshot-import-dryrun-button"
                disabled={!connected || ops.snapshotImporting}
                onClick={() => void handleImportSnapshot(true)}
                className="rounded-lg border border-slate-600 bg-slate-800 px-3 py-1.5 text-xs font-medium text-slate-100 hover:border-sky-400 disabled:cursor-not-allowed disabled:opacity-45"
              >
                {ops.snapshotImporting ? '处理中…' : '预演检查 (dry_run)'}
              </button>
              <button
                type="button"
                data-testid="snapshot-import-apply-button"
                disabled={!connected || ops.snapshotImporting}
                onClick={() => void handleImportSnapshot(false)}
                className="rounded-lg border border-amber-500/60 bg-amber-500/20 px-3 py-1.5 text-xs font-medium text-amber-100 hover:bg-amber-500/30 disabled:cursor-not-allowed disabled:opacity-45"
              >
                {ops.snapshotImporting ? '正在合并…' : '确认合并导入'}
              </button>
            </div>
          </div>

          {(importLocalError || ops.snapshotImportError) && (
            <p
              data-testid="snapshot-import-error"
              className="rounded-lg border border-rose-500/50 bg-rose-500/10 px-3 py-2 text-xs text-rose-200"
            >
              {importLocalError ?? ops.snapshotImportError}
            </p>
          )}

          {ops.lastImportPreview && (
            <div
              data-testid="snapshot-import-preview"
              className="space-y-1 rounded-lg border border-sky-500/50 bg-sky-950/25 p-3 text-[11px] text-sky-100"
            >
              <div className="font-semibold">
                预演结果（未写入数据库 · schema v{ops.lastImportPreview.schema_ver} · 共{' '}
                {ops.lastImportPreview.total_records} 条）
              </div>
              <div>预计应用：{formatTableCounts(ops.lastImportPreview.applied_counts)}</div>
              <div>
                预计跳过（较旧/同位）：
                {formatTableCounts(ops.lastImportPreview.skipped_older_counts)}
              </div>
            </div>
          )}

          {ops.lastImportApplied && (
            <div
              data-testid="snapshot-import-applied"
              className="space-y-1 rounded-lg border border-emerald-500/50 bg-emerald-950/25 p-3 text-[11px] text-emerald-100"
            >
              <div className="font-semibold">
                合并导入完成（schema v{ops.lastImportApplied.schema_ver} · 共处理{' '}
                {ops.lastImportApplied.total_records} 条，已刷新今日日程与陪聊记录）
              </div>
              <div>已应用：{formatTableCounts(ops.lastImportApplied.applied_counts)}</div>
              <div>已跳过：{formatTableCounts(ops.lastImportApplied.skipped_older_counts)}</div>
            </div>
          )}
        </div>
      </section>

      <section
        data-testid="diagnostics-section"
        className="space-y-3 rounded-xl border border-slate-800 bg-slate-900/75 p-4"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold text-slate-100">导出脱敏诊断包</h2>
            <p className="mt-0.5 text-[11px] text-slate-400">
              自动剔除令牌、API
              密钥、口令、私有角色设定、聊天内容与任务/习惯隐私备注，仅保留运行状态、脱敏事件日志与校验摘要。
            </p>
          </div>
          <button
            type="button"
            data-testid="ops-export-diagnostics-button"
            disabled={!connected || ops.diagnosticsExporting}
            onClick={() => void runtimeSession.exportDiagnostics()}
            className="rounded-lg border border-sky-500/60 bg-sky-500/20 px-3 py-1.5 text-xs font-medium text-sky-100 hover:bg-sky-500/30 disabled:cursor-not-allowed disabled:opacity-45"
          >
            {ops.diagnosticsExporting ? '正在生成 ZIP…' : '导出脱敏诊断包'}
          </button>
        </div>

        {ops.diagnosticsError && (
          <p data-testid="ops-diagnostics-error" className="text-xs text-rose-300">
            {ops.diagnosticsError}
          </p>
        )}

        {ops.lastDiagnostics && (
          <div
            data-testid="ops-diagnostics-result"
            className="space-y-1.5 rounded-lg border border-slate-700 bg-slate-950/80 p-3 text-xs text-slate-200"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-semibold text-emerald-300">
                诊断 ZIP 已生成（{formatBytes(ops.lastDiagnostics.size_bytes)}）
              </span>
              <button
                type="button"
                data-testid="ops-copy-diagnostics-button"
                onClick={() => void handleCopyPath(ops.lastDiagnostics!.path, '诊断包路径')}
                className="rounded border border-slate-600 bg-slate-800 px-2.5 py-0.5 text-[11px] text-slate-100 hover:border-sky-400"
              >
                复制路径
              </button>
            </div>
            <div
              data-testid="ops-diagnostics-path"
              className="break-all font-mono text-[11px] text-sky-300"
            >
              {ops.lastDiagnostics.path}
            </div>
            <div className="text-[11px] text-slate-400">
              包含文件：{ops.lastDiagnostics.included_files.join(' · ')}
            </div>
          </div>
        )}

        {copyStatus && (
          <p data-testid="ops-copy-status" className="text-[11px] text-sky-300">
            {copyStatus}
          </p>
        )}
      </section>
    </div>
  );
}
