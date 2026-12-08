import type {
  HabitEntryType,
  Routine,
  RoutineCategory,
  TaskPriority,
  TaskStatus,
  TimeBlock,
  TimeBlockCategory,
  TimeBlockStatus,
  TodayOverviewResponse,
  TodayUpdatedMessage,
} from '../types/protocol';

export interface PendingMultiCheckIn {
  routineId: string;
  entryDate: string;
  clientKey: string;
  value: number;
  note: string;
  error: string | null;
  createdAt: string;
}

export interface TodayState {
  explicitDate: string | null;
  overview: TodayOverviewResponse | null;
  allRoutines: Routine[];
  loading: boolean;
  routinesLoading: boolean;
  error: string | null;
  notice: string | null;
  pendingCheckIns: Record<string, PendingMultiCheckIn>;
  mutatingKeys: Record<string, boolean>;
}

export const TASK_STATUS_LABELS: Record<TaskStatus, string> = {
  todo: '待办',
  doing: '进行中',
  done: '已完成',
  cancelled: '已取消',
};

export const TASK_PRIORITY_LABELS: Record<TaskPriority, string> = {
  1: 'P1 紧急',
  2: 'P2 重要',
  3: 'P3 普通',
  4: 'P4 低优',
};

export const BLOCK_STATUS_LABELS: Record<TimeBlockStatus, string> = {
  planned: '计划中',
  active: '进行中',
  done: '已完成',
  skipped: '已跳过',
};

export const BLOCK_CATEGORY_LABELS: Record<TimeBlockCategory, string> = {
  work: '工作',
  study: '学习',
  fitness: '健身',
  life: '生活',
};

export const ROUTINE_CATEGORY_LABELS: Record<RoutineCategory, string> = {
  water: '喝水',
  fitness: '健身',
  study: '学习',
  custom: '自定义',
};

export const HABIT_ENTRY_TYPE_LABELS: Record<HabitEntryType, string> = {
  check_in: '打卡',
  grace_shield: '请假盾',
  skip: '跳过',
};

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const TIME_RE = /^(\d{2}):(\d{2})$/;
const CLIENT_KEY_RE = /^[A-Za-z0-9_-]{1,64}$/;

export function createInitialTodayState(): TodayState {
  return {
    explicitDate: null,
    overview: null,
    allRoutines: [],
    loading: false,
    routinesLoading: false,
    error: null,
    notice: null,
    pendingCheckIns: {},
    mutatingKeys: {},
  };
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function parseCalendarDate(day: string): [number, number, number] {
  const match = DATE_RE.exec(day);
  if (!match) {
    throw new Error(`无效日期格式：${day}`);
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const date = Number(match[3]);
  const probe = new Date(year, month - 1, date, 12, 0, 0, 0);
  if (probe.getFullYear() !== year || probe.getMonth() !== month - 1 || probe.getDate() !== date) {
    throw new Error(`无效日历日期：${day}`);
  }
  return [year, month, date];
}

export function formatLocalDate(date: Date = new Date()): string {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

export function shiftCalendarDate(day: string, deltaDays: number): string {
  const [year, month, date] = parseCalendarDate(day);
  const shifted = new Date(year, month - 1, date + deltaDays, 12, 0, 0, 0);
  return formatLocalDate(shifted);
}

export function localDateTimeToUtcIso(day: string, timeHHMM: string): string {
  if (timeHHMM === '24:00') {
    const nextDay = shiftCalendarDate(day, 1);
    const [ny, nm, nd] = parseCalendarDate(nextDay);
    return new Date(ny, nm - 1, nd, 0, 0, 0, 0).toISOString();
  }
  const match = TIME_RE.exec(timeHHMM);
  if (!match) {
    throw new Error(`无效时间格式：${timeHHMM}`);
  }
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) {
    throw new Error(`时间超出有效范围：${timeHHMM}`);
  }
  const [year, month, date] = parseCalendarDate(day);
  const local = new Date(year, month - 1, date, hour, minute, 0, 0);
  if (Number.isNaN(local.getTime())) {
    throw new Error(`无法构造本地时间：${day} ${timeHHMM}`);
  }
  return local.toISOString();
}

export function extractLocalDate(iso: string): string {
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) {
    return '';
  }
  return formatLocalDate(parsed);
}

export function extractLocalTimeHHMM(iso: string): string {
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) {
    return '';
  }
  return `${pad2(parsed.getHours())}:${pad2(parsed.getMinutes())}`;
}

export function formatEntryClock(iso: string): string {
  return extractLocalTimeHHMM(iso) || '--:--';
}

export function formatTimeBlockRange(
  block: Pick<TimeBlock, 'start_at' | 'end_at'>,
  selectedDate: string,
): string {
  const start = new Date(block.start_at);
  const end = new Date(block.end_at);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) {
    return `${block.start_at}–${block.end_at}`;
  }
  const startDay = formatLocalDate(start);
  const startTime = `${pad2(start.getHours())}:${pad2(start.getMinutes())}`;
  const endDay = formatLocalDate(end);
  const endTime = `${pad2(end.getHours())}:${pad2(end.getMinutes())}`;

  const nextAfterSelected = shiftCalendarDate(selectedDate, 1);
  const nextAfterStart = shiftCalendarDate(startDay, 1);
  const endsAtMidnight = endTime === '00:00' && end.getSeconds() === 0;

  const startLabel = startDay === selectedDate ? startTime : `${startDay.slice(5)} ${startTime}`;
  let endLabel: string;
  if (endDay === selectedDate) {
    endLabel = endTime;
  } else if (
    endsAtMidnight &&
    ((startDay === selectedDate && endDay === nextAfterStart) || endDay === nextAfterSelected)
  ) {
    endLabel = '24:00';
  } else {
    endLabel = `${endDay.slice(5)} ${endTime}`;
  }

  return `${startLabel}–${endLabel}`;
}

export function extractBlockEditTimes(
  block: Pick<TimeBlock, 'start_at' | 'end_at'>,
  fallbackDay: string,
): { day: string; startTime: string; endTime: string; endNextMidnight: boolean } {
  const start = new Date(block.start_at);
  const end = new Date(block.end_at);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) {
    return { day: fallbackDay, startTime: '09:00', endTime: '10:00', endNextMidnight: false };
  }
  const day = formatLocalDate(start);
  const startTime = `${pad2(start.getHours())}:${pad2(start.getMinutes())}`;
  const endDay = formatLocalDate(end);
  const endHHMM = `${pad2(end.getHours())}:${pad2(end.getMinutes())}`;
  const endsNextMidnight =
    endDay === shiftCalendarDate(day, 1) && endHHMM === '00:00' && end.getSeconds() === 0;
  return {
    day,
    startTime,
    endTime: endsNextMidnight ? '23:59' : endHHMM,
    endNextMidnight: endsNextMidnight,
  };
}

export function makeClientKey(nowMs: number = Date.now(), randomToken?: string): string {
  const stamp = Math.max(0, Math.floor(nowMs)).toString(36);
  let suffix = randomToken ?? '';
  if (!suffix) {
    const cryptoObj = globalThis.crypto;
    if (cryptoObj && typeof cryptoObj.getRandomValues === 'function') {
      const bytes = new Uint8Array(6);
      cryptoObj.getRandomValues(bytes);
      suffix = Array.from(bytes, (b) => b.toString(36).padStart(2, '0')).join('');
    } else {
      suffix = Math.random().toString(36).slice(2, 10);
    }
  }
  const cleanedSuffix = suffix.replace(/[^A-Za-z0-9_-]/g, '') || 'r0';
  const candidate = `ck_${stamp}_${cleanedSuffix}`.slice(0, 64);
  if (!CLIENT_KEY_RE.test(candidate)) {
    return `ck_${stamp}`;
  }
  return candidate;
}

export function pendingCheckInSlotKey(routineId: string, entryDate: string): string {
  return `${routineId}::${entryDate}`;
}

export function prepareMultiCheckInAttempt(
  pendingMap: Record<string, PendingMultiCheckIn>,
  routineId: string,
  entryDate: string,
  value: number,
  note: string,
  keyFactory: () => string = makeClientKey,
  retryExisting: boolean = false,
): { attempt: PendingMultiCheckIn; nextPending: Record<string, PendingMultiCheckIn> } {
  const slotKey = pendingCheckInSlotKey(routineId, entryDate);
  const existing = pendingMap[slotKey];
  if (existing && (retryExisting || (existing.value === value && existing.note === note))) {
    const reused: PendingMultiCheckIn = {
      ...existing,
      error: null,
    };
    return {
      attempt: reused,
      nextPending: {
        ...pendingMap,
        [slotKey]: reused,
      },
    };
  }
  const fresh: PendingMultiCheckIn = {
    routineId,
    entryDate,
    clientKey: keyFactory(),
    value,
    note,
    error: null,
    createdAt: new Date().toISOString(),
  };
  return {
    attempt: fresh,
    nextPending: {
      ...pendingMap,
      [slotKey]: fresh,
    },
  };
}

export function markPendingCheckInError(
  pendingMap: Record<string, PendingMultiCheckIn>,
  routineId: string,
  entryDate: string,
  error: string,
): Record<string, PendingMultiCheckIn> {
  const slotKey = pendingCheckInSlotKey(routineId, entryDate);
  const existing = pendingMap[slotKey];
  if (!existing) {
    return pendingMap;
  }
  return {
    ...pendingMap,
    [slotKey]: {
      ...existing,
      error,
    },
  };
}

export function clearPendingCheckIn(
  pendingMap: Record<string, PendingMultiCheckIn>,
  routineId: string,
  entryDate: string,
): Record<string, PendingMultiCheckIn> {
  const slotKey = pendingCheckInSlotKey(routineId, entryDate);
  if (!Object.prototype.hasOwnProperty.call(pendingMap, slotKey)) {
    return pendingMap;
  }
  const next = { ...pendingMap };
  delete next[slotKey];
  return next;
}

export function shouldRefreshTodayOnEvent(
  event: Pick<TodayUpdatedMessage, 'entity' | 'date'>,
  effectiveDate: string | null,
): boolean {
  if (event.date === null || event.date === undefined) {
    return true;
  }
  if (event.entity === 'habit_ledger' || event.entity === 'routine') {
    return true;
  }
  if (effectiveDate === null) {
    return true;
  }
  return event.date === effectiveDate;
}

export function describeTodayHttpError(status: number, detail?: string): string {
  const normalized = (detail ?? '').trim();
  if (status === 409) {
    if (
      normalized.includes('Weekly grace shield budget exhausted') ||
      normalized.toLowerCase().includes('shield')
    ) {
      return '本周请假盾额度已用完，无法再次使用请假盾。';
    }
    return normalized ? `操作冲突（HTTP 409）：${normalized}` : '当前操作与最新状态冲突（409）。';
  }
  if (status === 404) {
    return '目标记录不存在或已被删除（404），已触发视图同步。';
  }
  if (status === 422) {
    if (normalized.includes('end_at must be after start_at')) {
      return '时间块结束时间必须晚于开始时间。';
    }
    if (normalized.includes('Routine slug already exists')) {
      return '例程标识（slug）已存在，请更换其他英文标识。';
    }
    if (normalized.includes('Linked task not found')) {
      return '所关联的任务不存在或已被删除，请重新选择任务。';
    }
    if (normalized.includes('outside the supported UTC range')) {
      return '日期或时间超出受支持的有效范围。';
    }
    return normalized ? `参数校验未通过（HTTP 422）：${normalized}` : '请求参数校验未通过（422）。';
  }
  if (status === 401 || status === 403) {
    return '本地会话鉴权未通过或来源受限，请重新连接后重试。';
  }
  return normalized ? `HTTP ${status}: ${normalized}` : `请求失败（HTTP ${status}）。`;
}
