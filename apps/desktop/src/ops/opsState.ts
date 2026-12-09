import type {
  BackupKind,
  BackupRecord,
  BackupRetentionPolicy,
  DiagnosticsExportResponse,
  HealthStatus,
  KillSwitchMode,
  RuntimeRestartReason,
  RuntimeRestartedPayload,
  SnapshotExportResponse,
  SnapshotImportResponse,
  SystemStatusResponse,
} from '../types/protocol';

export type OpsActionKind =
  'status' | 'kill_switch' | 'backups' | 'snapshot_export' | 'snapshot_import' | 'diagnostics';

export interface OpsState {
  systemStatus: SystemStatusResponse | null;
  statusLoading: boolean;
  statusError: string | null;
  killSwitchSaving: boolean;
  killSwitchError: string | null;
  killSwitchNotice: string | null;
  backups: BackupRecord[];
  retentionPolicy: BackupRetentionPolicy;
  backupsLoading: boolean;
  backupRunning: boolean;
  backupsError: string | null;
  backupNotice: string | null;
  snapshotExporting: boolean;
  lastExport: SnapshotExportResponse | null;
  snapshotExportError: string | null;
  snapshotImporting: boolean;
  lastImportPreview: SnapshotImportResponse | null;
  lastImportApplied: SnapshotImportResponse | null;
  snapshotImportError: string | null;
  diagnosticsExporting: boolean;
  lastDiagnostics: DiagnosticsExportResponse | null;
  diagnosticsError: string | null;
  lastRestartNotice: { reason: RuntimeRestartReason; ts: string } | null;
}

export const HEALTH_STATUS_LABELS: Record<HealthStatus, string> = {
  green: '健康 (green)',
  yellow: '警告 (yellow)',
  red: '异常 (red)',
};

export const KILL_SWITCH_LABELS: Record<KillSwitchMode, string> = {
  normal: '正常运行',
  dnd: '勿扰模式',
  kill: '紧急停止',
};

export const BACKUP_KIND_LABELS: Record<BackupKind, string> = {
  daily: '每日热备',
  monthly: '月度归档',
  manual: '手动备份',
};

export const RESTART_REASON_LABELS: Record<RuntimeRestartReason, string> = {
  restart: '常规重启',
  safe_mode: '安全模式重启',
};

export const TABLE_DISPLAY_NAMES: Record<string, string> = {
  tasks: '任务',
  time_blocks: '时间块',
  routines: '例程',
  habit_ledger: '习惯账本',
  shared_facts: '共享记忆',
  character_chat_logs: '聊天记录',
};

export function createInitialOpsState(): OpsState {
  return {
    systemStatus: null,
    statusLoading: false,
    statusError: null,
    killSwitchSaving: false,
    killSwitchError: null,
    killSwitchNotice: null,
    backups: [],
    retentionPolicy: { daily_days: 14, monthly_months: 6 },
    backupsLoading: false,
    backupRunning: false,
    backupsError: null,
    backupNotice: null,
    snapshotExporting: false,
    lastExport: null,
    snapshotExportError: null,
    snapshotImporting: false,
    lastImportPreview: null,
    lastImportApplied: null,
    snapshotImportError: null,
    diagnosticsExporting: false,
    lastDiagnostics: null,
    diagnosticsError: null,
    lastRestartNotice: null,
  };
}

export function sanitizeRestartPayload(raw: unknown): RuntimeRestartedPayload | null {
  if (!raw || typeof raw !== 'object') {
    return null;
  }
  const candidate = raw as { reason?: unknown };
  if (candidate.reason === 'restart' || candidate.reason === 'safe_mode') {
    return { reason: candidate.reason };
  }
  return null;
}

export function createAsyncEventSubscription<T>(
  register: (handler: (payload: T) => void) => Promise<() => void>,
  onEvent: (payload: T) => void,
): () => void {
  let disposed = false;
  let unlisten: (() => void) | null = null;

  try {
    void Promise.resolve(
      register((payload) => {
        if (!disposed) {
          onEvent(payload);
        }
      }),
    ).then(
      (fn) => {
        if (disposed) {
          fn();
        } else {
          unlisten = fn;
        }
      },
      () => {
        // Ignore registration errors if outside Tauri or after teardown.
      },
    );
  } catch {
    // Ignore synchronous registration errors outside Tauri.
  }

  return () => {
    if (disposed) {
      return;
    }
    disposed = true;
    const current = unlisten;
    unlisten = null;
    if (current) {
      current();
    }
  };
}

export function describeOpsHttpError(
  action: OpsActionKind,
  status: number,
  detail?: string,
): string {
  const normalized = (detail ?? '').trim();

  if (status === 503) {
    return '系统凭据库当前不可用（503），无法读写主密钥或 API 密钥；导出或迁移快照时可改用口令模式。';
  }
  if (status === 401 || status === 403) {
    return '本地会话鉴权未通过或来源受限，请等待或手动重新握手后再试。';
  }

  if (action === 'snapshot_import') {
    if (status === 409 && normalized.includes('schema_version_too_new')) {
      return '该加密快照来自更高版本的 DAAM 数据库（schema_version_too_new）。为保护本地数据，本次导入已中止且未做任何修改；请先升级当前 DAAM 后再导入。';
    }
    if (status === 409) {
      return normalized
        ? `快照导入因版本或状态冲突被拒绝（409）：${normalized}`
        : '快照版本或状态冲突，未修改任何本地数据（409）。';
    }
    if (status === 400) {
      return '快照解密或完整性校验失败（400）：文件不存在、路径非法、内容已损坏/被篡改，或口令/主密钥不匹配；本地数据未被修改。';
    }
    if (status === 422) {
      return '导入参数不合法（422）：请提供有效的快照文件名或本机绝对路径，口令长度不能超过 256 个字符。';
    }
  }

  if (action === 'snapshot_export') {
    if (status === 400) {
      return '加密快照导出失败（400）：请检查目标文件名是否已存在、路径是否包含非法字符，或口令长度是否为 8–256 个字符。';
    }
    if (status === 422) {
      return '导出参数校验失败（422）：口令模式下须填写 8–256 个字符的口令，文件名不能为空串。';
    }
  }

  if (action === 'backups') {
    if (status === 500) {
      return '数据库在线热备未能通过完整性校验（quick_check），未覆盖现有恢复点。';
    }
    if (status === 422) {
      return '备份类型参数无效（422）。';
    }
  }

  if (action === 'kill_switch' && status === 422) {
    return '运行模式必须是 normal、dnd 或 kill（422）。';
  }

  if (action === 'diagnostics' && status === 500) {
    return '导出脱敏诊断包失败（500），请检查数据目录写入权限后重试。';
  }

  return normalized ? `HTTP ${status}: ${normalized}` : `请求失败（HTTP ${status}）。`;
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) {
    return '-';
  }
  if (bytes < 1024) {
    return `${Math.round(bytes)} B`;
  }
  const units = ['KB', 'MB', 'GB', 'TB'];
  let value = bytes / 1024;
  let unitIndex = 0;
  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024;
    unitIndex += 1;
  }
  return `${value.toFixed(value >= 100 ? 0 : 1)} ${units[unitIndex]}`;
}

export function formatTableCounts(counts: Record<string, number>): string {
  const entries = Object.entries(counts);
  if (entries.length === 0) {
    return '无表统计';
  }
  return entries
    .map(([table, count]) => `${TABLE_DISPLAY_NAMES[table] ?? table} ${count}`)
    .join(' · ');
}
