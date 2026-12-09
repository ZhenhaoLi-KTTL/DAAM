import { useState, type FormEvent } from 'react';
import { useRuntimeStore } from '../store/runtimeStore';
import {
  formatEntryClock,
  HABIT_ENTRY_TYPE_LABELS,
  pendingCheckInSlotKey,
  ROUTINE_CATEGORY_LABELS,
} from '../today/todayState';
import { runtimeSession } from '../transport/client';
import type { Routine, RoutineCategory } from '../types/protocol';

const SLUG_RE = /^[a-z0-9][a-z0-9_-]{1,63}$/;

interface HabitCardsSectionProps {
  effectiveDate: string;
}

export function HabitCardsSection({ effectiveDate }: HabitCardsSectionProps) {
  const phase = useRuntimeStore((s) => s.phase);
  const today = useRuntimeStore((s) => s.today);

  const overview = today.overview;
  const allRoutines = today.allRoutines;
  const pendingCheckIns = today.pendingCheckIns;
  const mutatingKeys = today.mutatingKeys;

  const [manageOpen, setManageOpen] = useState(false);
  const [routineFormError, setRoutineFormError] = useState<string | null>(null);
  const [newSlug, setNewSlug] = useState('');
  const [newTitle, setNewTitle] = useState('');
  const [newCategory, setNewCategory] = useState<RoutineCategory>('custom');
  const [newUnit, setNewUnit] = useState('次');
  const [newTarget, setNewTarget] = useState('1');
  const [newShields, setNewShields] = useState('1');

  const [editingRoutineId, setEditingRoutineId] = useState<string | null>(null);
  const [editTitle, setEditTitle] = useState('');
  const [editUnit, setEditUnit] = useState('');
  const [editTarget, setEditTarget] = useState('1');
  const [editShields, setEditShields] = useState('1');
  const [editActive, setEditActive] = useState(true);
  const [editError, setEditError] = useState<string | null>(null);

  const connected = phase === 'connected';
  const routineSummaries = overview?.routines ?? [];
  const completedRoutines = routineSummaries.filter((item) => item.completed_today).length;

  const beginEditRoutine = (routine: Routine) => {
    setEditingRoutineId(routine.id);
    setEditTitle(routine.title);
    setEditUnit(routine.target_unit);
    setEditTarget(String(routine.daily_target));
    setEditShields(String(routine.weekly_shields_allowed));
    setEditActive(routine.active);
    setEditError(null);
  };

  const handleSaveRoutineEdit = async (routineId: string) => {
    const trimmedTitle = editTitle.trim();
    const trimmedUnit = editUnit.trim();
    const parsedTarget = Number(editTarget.trim());
    const parsedShields = Number(editShields.trim());
    if (!trimmedTitle || trimmedTitle.length > 100) {
      setEditError('例程名称需为 1–100 个字符。');
      return;
    }
    if (!trimmedUnit || trimmedUnit.length > 24) {
      setEditError('计量单位需为 1–24 个字符。');
      return;
    }
    if (!Number.isInteger(parsedTarget) || parsedTarget < 1 || parsedTarget > 100) {
      setEditError('每日目标必须是 1–100 之间的整数。');
      return;
    }
    if (!Number.isInteger(parsedShields) || parsedShields < 0 || parsedShields > 7) {
      setEditError('每周请假盾额度必须是 0–7 之间的整数。');
      return;
    }

    setEditError(null);
    const updated = await runtimeSession.updateRoutine(routineId, {
      title: trimmedTitle,
      target_unit: trimmedUnit,
      daily_target: parsedTarget,
      weekly_shields_allowed: parsedShields,
      active: editActive,
    });
    if (updated) {
      setEditingRoutineId(null);
    }
  };

  const handleCreateRoutine = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const slug = newSlug.trim();
    const title = newTitle.trim();
    const targetUnit = newUnit.trim();
    const dailyTarget = Number(newTarget.trim());
    const weeklyShields = Number(newShields.trim());

    if (!SLUG_RE.test(slug)) {
      setRoutineFormError(
        '标识 slug 须为 2–64 位小写字母、数字、下划线或短横线，且以小写字母或数字开头。',
      );
      return;
    }
    if (!title || title.length > 100) {
      setRoutineFormError('例程名称需为 1–100 个字符。');
      return;
    }
    if (!targetUnit || targetUnit.length > 24) {
      setRoutineFormError('计量单位需为 1–24 个字符。');
      return;
    }
    if (!Number.isInteger(dailyTarget) || dailyTarget < 1 || dailyTarget > 100) {
      setRoutineFormError('每日目标必须是 1–100 之间的整数。');
      return;
    }
    if (!Number.isInteger(weeklyShields) || weeklyShields < 0 || weeklyShields > 7) {
      setRoutineFormError('每周请假盾额度必须是 0–7 之间的整数。');
      return;
    }

    setRoutineFormError(null);
    const created = await runtimeSession.createRoutine({
      slug,
      title,
      category: newCategory,
      target_unit: targetUnit,
      daily_target: dailyTarget,
      weekly_shields_allowed: weeklyShields,
      active: true,
    });
    if (created) {
      setNewSlug('');
      setNewTitle('');
      setNewCategory('custom');
      setNewUnit('次');
      setNewTarget('1');
      setNewShields('1');
    }
  };

  return (
    <section
      data-testid="habits-section"
      className="rounded-xl border border-slate-800 bg-slate-900/75 p-4"
    >
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-sm font-semibold text-slate-100">日常习惯与请假盾</h2>
          <p className="text-[11px] text-slate-400">
            已完成 {completedRoutines}/{routineSummaries.length} 项 · 打卡在本地触发 L0 角色反馈（0
            AI 额度消耗）
          </p>
        </div>
        <button
          type="button"
          data-testid="toggle-routine-manager"
          onClick={() => setManageOpen((prev) => !prev)}
          className="rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1 text-xs text-slate-200 hover:border-sky-400"
        >
          {manageOpen ? '收起例程管理' : `管理例程 (${allRoutines.length})`}
        </button>
      </div>

      {routineSummaries.length === 0 ? (
        <div className="rounded-lg border border-slate-800 bg-slate-950/70 px-3 py-4 text-xs text-slate-400">
          {today.loading
            ? '正在加载今日习惯卡片…'
            : '当前没有启用的习惯例程，可通过右上角「管理例程」新增或重新启用。'}
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
          {routineSummaries.map((summary) => {
            const { routine } = summary;
            const slotKey = pendingCheckInSlotKey(routine.id, effectiveDate);
            const pendingAttempt = pendingCheckIns[slotKey] ?? null;
            const slotBusy = Boolean(mutatingKeys[`habit:${slotKey}`]);
            const hasShieldToday = summary.entries.some(
              (entry) => entry.entry_type === 'grace_shield',
            );
            const hasSkipToday = summary.entries.some((entry) => entry.entry_type === 'skip');
            const progressPct = Math.min(
              100,
              Math.round((summary.today_total / routine.daily_target) * 100),
            );
            const isMultiCount = routine.daily_target > 1;
            const disablePrimary =
              !connected || slotBusy || (!isMultiCount && summary.completed_today);
            const disableShield =
              !connected ||
              slotBusy ||
              summary.completed_today ||
              hasShieldToday ||
              summary.weekly_shields_remaining <= 0;
            const disableSkip = !connected || slotBusy || summary.completed_today || hasSkipToday;

            return (
              <article
                key={routine.id}
                data-testid={`habit-card-${routine.slug}`}
                className={`flex flex-col justify-between gap-2.5 rounded-xl border p-3 ${
                  summary.completed_today
                    ? 'border-emerald-500/50 bg-emerald-950/20'
                    : hasShieldToday
                      ? 'border-amber-500/50 bg-amber-950/15'
                      : 'border-slate-800 bg-slate-950/70'
                }`}
              >
                <div>
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="text-sm font-semibold text-slate-100">
                          {routine.title}
                        </span>
                        <span className="rounded border border-slate-700 bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-300">
                          {ROUTINE_CATEGORY_LABELS[routine.category]}
                        </span>
                      </div>
                      <div
                        data-testid={`habit-progress-${routine.slug}`}
                        className="mt-1 font-mono text-xs text-sky-300"
                      >
                        {summary.today_total} / {routine.daily_target} {routine.target_unit}
                      </div>
                    </div>

                    <span
                      className={`shrink-0 rounded border px-1.5 py-0.5 text-[10px] font-medium ${
                        summary.completed_today
                          ? 'border-emerald-500/50 bg-emerald-500/15 text-emerald-200'
                          : hasShieldToday
                            ? 'border-amber-500/50 bg-amber-500/15 text-amber-200'
                            : hasSkipToday
                              ? 'border-slate-600 bg-slate-800 text-slate-300'
                              : 'border-slate-700 bg-slate-900 text-slate-400'
                      }`}
                    >
                      {summary.completed_today
                        ? '今日已达标'
                        : hasShieldToday
                          ? '已用请假盾'
                          : hasSkipToday
                            ? '今日已跳过'
                            : '待打卡'}
                    </span>
                  </div>

                  <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-slate-800">
                    <div
                      className={`h-full transition-all ${
                        summary.completed_today ? 'bg-emerald-400' : 'bg-sky-400'
                      }`}
                      style={{ width: `${progressPct}%` }}
                    />
                  </div>

                  <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-400">
                    <span data-testid={`habit-streak-${routine.slug}`}>
                      连续 <strong className="text-slate-200">{summary.streak_days}</strong> 天
                    </span>
                    <span data-testid={`habit-shields-${routine.slug}`}>
                      请假盾 剩余{' '}
                      <strong className="text-amber-200">{summary.weekly_shields_remaining}</strong>
                      /{routine.weekly_shields_allowed}（已用 {summary.weekly_shields_used}）
                    </span>
                  </div>
                </div>

                {pendingAttempt?.error && (
                  <div
                    data-testid={`habit-retry-box-${routine.slug}`}
                    className="rounded-lg border border-amber-500/50 bg-amber-500/10 p-2 text-[11px] text-amber-100"
                  >
                    <p className="break-words">{pendingAttempt.error}</p>
                    <div className="mt-1 font-mono text-[10px] text-amber-300">
                      重放标识：{pendingAttempt.clientKey}
                    </div>
                    <div className="mt-1.5 flex items-center gap-1.5">
                      <button
                        type="button"
                        data-testid={`habit-retry-${routine.slug}`}
                        disabled={!connected || slotBusy}
                        onClick={() =>
                          void runtimeSession.submitHabitCheckIn({
                            routine,
                            entryDate: effectiveDate,
                            entryType: 'check_in',
                            value: pendingAttempt.value,
                            note: pendingAttempt.note,
                            retryPending: true,
                          })
                        }
                        className="rounded border border-amber-400/60 bg-amber-500/20 px-2 py-0.5 text-[11px] font-medium text-amber-100 hover:bg-amber-500/30 disabled:cursor-not-allowed disabled:opacity-45"
                      >
                        重试本次打卡
                      </button>
                      <button
                        type="button"
                        data-testid={`habit-discard-${routine.slug}`}
                        onClick={() =>
                          runtimeSession.clearPendingHabitCheckIn(routine.id, effectiveDate)
                        }
                        className="rounded border border-slate-600 bg-slate-800 px-2 py-0.5 text-[11px] text-slate-300 hover:border-slate-400"
                      >
                        放弃
                      </button>
                    </div>
                  </div>
                )}

                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    data-testid={`habit-checkin-${routine.slug}`}
                    disabled={disablePrimary}
                    onClick={() =>
                      void runtimeSession.submitHabitCheckIn({
                        routine,
                        entryDate: effectiveDate,
                        entryType: 'check_in',
                        value: 1,
                      })
                    }
                    className="flex-1 rounded-lg border border-sky-500/60 bg-sky-500/20 px-2.5 py-1 text-xs font-medium text-sky-100 hover:bg-sky-500/30 disabled:cursor-not-allowed disabled:opacity-45"
                  >
                    {slotBusy
                      ? '提交中…'
                      : isMultiCount
                        ? `+1 ${routine.target_unit}`
                        : summary.completed_today
                          ? '今日已打卡'
                          : '打卡完成'}
                  </button>
                  <button
                    type="button"
                    data-testid={`habit-shield-${routine.slug}`}
                    disabled={disableShield}
                    title={summary.completed_today ? '今日已达标，无需使用请假盾' : undefined}
                    onClick={() =>
                      void runtimeSession.submitHabitCheckIn({
                        routine,
                        entryDate: effectiveDate,
                        entryType: 'grace_shield',
                        value: 1,
                      })
                    }
                    className="rounded-lg border border-amber-500/50 bg-amber-500/15 px-2 py-1 text-[11px] text-amber-200 hover:bg-amber-500/25 disabled:cursor-not-allowed disabled:opacity-45"
                  >
                    {hasShieldToday
                      ? '已用请假盾'
                      : summary.weekly_shields_remaining <= 0
                        ? routine.weekly_shields_allowed === 0
                          ? '无盾额度'
                          : '本周盾已用完'
                        : '使用请假盾'}
                  </button>
                  <button
                    type="button"
                    data-testid={`habit-skip-${routine.slug}`}
                    disabled={disableSkip}
                    title={summary.completed_today ? '今日已达标，不可覆盖为跳过' : undefined}
                    onClick={() =>
                      void runtimeSession.submitHabitCheckIn({
                        routine,
                        entryDate: effectiveDate,
                        entryType: 'skip',
                        value: 1,
                      })
                    }
                    className="rounded-lg border border-slate-700 bg-slate-800 px-2 py-1 text-[11px] text-slate-300 hover:border-slate-500 disabled:cursor-not-allowed disabled:opacity-45"
                  >
                    {hasSkipToday ? '已跳过' : '今日跳过'}
                  </button>
                </div>

                {summary.entries.length > 0 && (
                  <div
                    data-testid={`habit-entries-${routine.slug}`}
                    className="space-y-1 border-t border-slate-800/80 pt-2"
                  >
                    <div className="text-[10px] text-slate-400">
                      当日记录（{summary.entries.length}）
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {summary.entries.map((entry) => {
                        const entryBusy = Boolean(mutatingKeys[`entry:${entry.id}`]);
                        return (
                          <span
                            key={entry.id}
                            data-testid={`habit-entry-${entry.id}`}
                            className="inline-flex items-center gap-1 rounded border border-slate-700/80 bg-slate-900 px-1.5 py-0.5 text-[10px] text-slate-200"
                          >
                            <span>
                              {HABIT_ENTRY_TYPE_LABELS[entry.entry_type]}
                              {entry.entry_type === 'check_in'
                                ? ` +${entry.value}${routine.target_unit}`
                                : ''}
                            </span>
                            <span className="font-mono text-slate-400">
                              {formatEntryClock(entry.recorded_at)}
                            </span>
                            {entry.note && <span className="text-slate-400">· {entry.note}</span>}
                            <button
                              type="button"
                              data-testid={`habit-undo-${entry.id}`}
                              disabled={!connected || entryBusy}
                              onClick={() => void runtimeSession.undoHabitEntry(entry.id)}
                              className="ml-0.5 text-rose-300 hover:text-rose-200 disabled:cursor-not-allowed disabled:opacity-45"
                            >
                              撤销
                            </button>
                          </span>
                        );
                      })}
                    </div>
                  </div>
                )}
              </article>
            );
          })}
        </div>
      )}

      {manageOpen && (
        <div
          data-testid="routine-manager-panel"
          className="mt-4 space-y-3 rounded-xl border border-slate-800 bg-slate-950/80 p-3"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-xs font-semibold text-slate-100">全部习惯例程管理</h3>
            <button
              type="button"
              disabled={!connected || today.routinesLoading}
              onClick={() => void runtimeSession.fetchRoutines()}
              className="rounded border border-slate-700 bg-slate-800 px-2 py-0.5 text-[11px] text-slate-300 hover:border-sky-400 disabled:opacity-45"
            >
              {today.routinesLoading ? '刷新中…' : '刷新列表'}
            </button>
          </div>

          {allRoutines.length === 0 ? (
            <p className="text-xs text-slate-400">暂无习惯例程，可在下方新建。</p>
          ) : (
            <ul className="space-y-2">
              {allRoutines.map((routine) => {
                const busy = Boolean(mutatingKeys[`routine:${routine.id}`]);
                const editing = editingRoutineId === routine.id;
                return (
                  <li
                    key={routine.id}
                    data-testid={`routine-manage-row-${routine.slug}`}
                    className="rounded-lg border border-slate-800 bg-slate-900/75 p-2.5 text-xs"
                  >
                    {editing ? (
                      <div className="space-y-2">
                        <div className="grid grid-cols-1 gap-2 sm:grid-cols-5">
                          <input
                            type="text"
                            data-testid={`routine-edit-title-${routine.slug}`}
                            value={editTitle}
                            onChange={(e) => setEditTitle(e.target.value)}
                            placeholder="名称"
                            className="rounded border border-slate-700 bg-slate-950 px-2 py-1 text-xs text-slate-100"
                          />
                          <input
                            type="text"
                            data-testid={`routine-edit-unit-${routine.slug}`}
                            value={editUnit}
                            onChange={(e) => setEditUnit(e.target.value)}
                            placeholder="单位"
                            className="rounded border border-slate-700 bg-slate-950 px-2 py-1 text-xs text-slate-100"
                          />
                          <input
                            type="number"
                            min={1}
                            max={100}
                            data-testid={`routine-edit-target-${routine.slug}`}
                            value={editTarget}
                            onChange={(e) => setEditTarget(e.target.value)}
                            className="rounded border border-slate-700 bg-slate-950 px-2 py-1 text-xs text-slate-100"
                          />
                          <input
                            type="number"
                            min={0}
                            max={7}
                            data-testid={`routine-edit-shields-${routine.slug}`}
                            value={editShields}
                            onChange={(e) => setEditShields(e.target.value)}
                            className="rounded border border-slate-700 bg-slate-950 px-2 py-1 text-xs text-slate-100"
                          />
                          <label className="flex items-center gap-1.5 text-xs text-slate-200">
                            <input
                              type="checkbox"
                              checked={editActive}
                              onChange={(e) => setEditActive(e.target.checked)}
                            />
                            启用
                          </label>
                        </div>
                        {editError && <p className="text-[11px] text-rose-300">{editError}</p>}
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            data-testid={`routine-edit-save-${routine.slug}`}
                            disabled={!connected || busy}
                            onClick={() => void handleSaveRoutineEdit(routine.id)}
                            className="rounded border border-sky-500/60 bg-sky-500/20 px-2.5 py-1 text-[11px] text-sky-100 hover:bg-sky-500/30 disabled:opacity-45"
                          >
                            保存修改
                          </button>
                          <button
                            type="button"
                            onClick={() => setEditingRoutineId(null)}
                            className="rounded border border-slate-700 bg-slate-800 px-2.5 py-1 text-[11px] text-slate-300"
                          >
                            取消
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="space-y-0.5">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="font-semibold text-slate-100">{routine.title}</span>
                            <span className="font-mono text-[11px] text-slate-400">
                              {routine.slug}
                            </span>
                            <span className="rounded border border-slate-700 bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-300">
                              {ROUTINE_CATEGORY_LABELS[routine.category]}
                            </span>
                            <span
                              className={`rounded border px-1.5 py-0.5 text-[10px] ${
                                routine.active
                                  ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300'
                                  : 'border-slate-700 bg-slate-800 text-slate-400'
                              }`}
                            >
                              {routine.active ? '启用中' : '已停用'}
                            </span>
                          </div>
                          <div className="text-[11px] text-slate-400">
                            每日目标：{routine.daily_target} {routine.target_unit} · 每周请假盾：
                            {routine.weekly_shields_allowed} 枚
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center gap-1.5">
                          <button
                            type="button"
                            data-testid={`routine-toggle-active-${routine.slug}`}
                            disabled={!connected || busy}
                            onClick={() =>
                              void runtimeSession.updateRoutine(routine.id, {
                                active: !routine.active,
                              })
                            }
                            className="rounded border border-slate-700 bg-slate-800 px-2 py-1 text-[11px] text-slate-200 hover:border-sky-400 disabled:opacity-45"
                          >
                            {routine.active ? '停用' : '启用'}
                          </button>
                          <button
                            type="button"
                            data-testid={`routine-edit-${routine.slug}`}
                            disabled={!connected || busy}
                            onClick={() => beginEditRoutine(routine)}
                            className="rounded border border-slate-700 bg-slate-800 px-2 py-1 text-[11px] text-slate-200 hover:border-sky-400 disabled:opacity-45"
                          >
                            编辑
                          </button>
                          <button
                            type="button"
                            data-testid={`routine-delete-${routine.slug}`}
                            disabled={!connected || busy}
                            onClick={() => void runtimeSession.deleteRoutine(routine.id)}
                            className="rounded border border-rose-500/50 bg-rose-500/15 px-2 py-1 text-[11px] text-rose-200 hover:bg-rose-500/25 disabled:opacity-45"
                          >
                            删除
                          </button>
                        </div>
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}

          <form
            data-testid="create-routine-form"
            onSubmit={(event) => void handleCreateRoutine(event)}
            className="space-y-2 rounded-lg border border-slate-800 bg-slate-900/60 p-2.5"
          >
            <div className="text-xs font-medium text-slate-200">新建习惯例程</div>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3 lg:grid-cols-6">
              <input
                type="text"
                data-testid="routine-new-slug"
                value={newSlug}
                onChange={(e) => setNewSlug(e.target.value)}
                placeholder="标识 slug (如 sleep)"
                className="rounded border border-slate-700 bg-slate-950 px-2 py-1 font-mono text-xs text-slate-100"
              />
              <input
                type="text"
                data-testid="routine-new-title"
                value={newTitle}
                onChange={(e) => setNewTitle(e.target.value)}
                placeholder="例程名称"
                className="rounded border border-slate-700 bg-slate-950 px-2 py-1 text-xs text-slate-100"
              />
              <select
                data-testid="routine-new-category"
                value={newCategory}
                onChange={(e) => setNewCategory(e.target.value as RoutineCategory)}
                className="rounded border border-slate-700 bg-slate-950 px-2 py-1 text-xs text-slate-100"
              >
                <option value="custom">自定义 (custom)</option>
                <option value="water">喝水 (water)</option>
                <option value="fitness">健身 (fitness)</option>
                <option value="study">学习 (study)</option>
              </select>
              <input
                type="text"
                data-testid="routine-new-unit"
                value={newUnit}
                onChange={(e) => setNewUnit(e.target.value)}
                placeholder="单位（如 次/杯）"
                className="rounded border border-slate-700 bg-slate-950 px-2 py-1 text-xs text-slate-100"
              />
              <input
                type="number"
                min={1}
                max={100}
                data-testid="routine-new-target"
                value={newTarget}
                onChange={(e) => setNewTarget(e.target.value)}
                title="每日目标次数"
                className="rounded border border-slate-700 bg-slate-950 px-2 py-1 text-xs text-slate-100"
              />
              <input
                type="number"
                min={0}
                max={7}
                data-testid="routine-new-shields"
                value={newShields}
                onChange={(e) => setNewShields(e.target.value)}
                title="每周请假盾额度"
                className="rounded border border-slate-700 bg-slate-950 px-2 py-1 text-xs text-slate-100"
              />
            </div>
            {routineFormError && (
              <p data-testid="routine-form-error" className="text-[11px] text-rose-300">
                {routineFormError}
              </p>
            )}
            <div className="flex justify-end">
              <button
                type="submit"
                data-testid="routine-new-submit"
                disabled={!connected || Boolean(mutatingKeys['routine:create'])}
                className="rounded-lg border border-sky-500/60 bg-sky-500/20 px-3 py-1 text-xs font-medium text-sky-100 hover:bg-sky-500/30 disabled:cursor-not-allowed disabled:opacity-45"
              >
                {mutatingKeys['routine:create'] ? '创建中…' : '创建例程'}
              </button>
            </div>
          </form>
        </div>
      )}
    </section>
  );
}
