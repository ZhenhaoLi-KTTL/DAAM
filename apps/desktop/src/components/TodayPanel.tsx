import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useRuntimeStore } from '../store/runtimeStore';
import {
  BLOCK_CATEGORY_LABELS,
  BLOCK_STATUS_LABELS,
  extractBlockEditTimes,
  formatLocalDate,
  formatTimeBlockRange,
  localDateTimeToUtcIso,
  shiftCalendarDate,
  TASK_PRIORITY_LABELS,
  TASK_STATUS_LABELS,
} from '../today/todayState';
import { runtimeSession } from '../transport/client';
import type {
  Task,
  TaskPriority,
  TaskStatus,
  TimeBlock,
  TimeBlockCategory,
  TimeBlockStatus,
} from '../types/protocol';
import { HabitCardsSection } from './HabitCardsSection';

const PRIORITY_BADGE_CLASS: Record<TaskPriority, string> = {
  1: 'border-rose-500/50 bg-rose-500/15 text-rose-200',
  2: 'border-amber-500/50 bg-amber-500/15 text-amber-200',
  3: 'border-sky-500/50 bg-sky-500/15 text-sky-200',
  4: 'border-slate-600 bg-slate-800 text-slate-300',
};

const BLOCK_CATEGORY_CLASS: Record<TimeBlockCategory, string> = {
  work: 'border-sky-500/50 bg-sky-500/15 text-sky-200',
  study: 'border-violet-500/50 bg-violet-500/15 text-violet-200',
  fitness: 'border-emerald-500/50 bg-emerald-500/15 text-emerald-200',
  life: 'border-amber-500/50 bg-amber-500/15 text-amber-200',
};

export function TodayPanel() {
  const phase = useRuntimeStore((s) => s.phase);
  const connectionId = useRuntimeStore((s) => s.connectionId);
  const lastNavigation = useRuntimeStore((s) => s.lastNavigation);
  const today = useRuntimeStore((s) => s.today);

  const overview = today.overview;
  const mutatingKeys = today.mutatingKeys;
  const effectiveDate = today.explicitDate ?? overview?.date ?? formatLocalDate();
  const connected = phase === 'connected';

  const autoFetchedConnRef = useRef<string | null>(null);
  useEffect(() => {
    if (phase !== 'connected') {
      return;
    }
    if (!overview && !today.loading && autoFetchedConnRef.current !== connectionId) {
      autoFetchedConnRef.current = connectionId;
      void runtimeSession.fetchTodayOverview();
      void runtimeSession.fetchRoutines();
    }
  }, [phase, connectionId, overview, today.loading]);

  // Task creation & editing states
  const [hideCompleted, setHideCompleted] = useState(false);
  const [taskTitle, setTaskTitle] = useState('');
  const [taskPriority, setTaskPriority] = useState<TaskPriority>(2);
  const [taskDueMode, setTaskDueMode] = useState<'selected' | 'none'>('selected');
  const [taskMinutes, setTaskMinutes] = useState('');
  const [taskNotes, setTaskNotes] = useState('');
  const [taskFormError, setTaskFormError] = useState<string | null>(null);

  const [editingTaskId, setEditingTaskId] = useState<string | null>(null);
  const [editTaskTitle, setEditTaskTitle] = useState('');
  const [editTaskPriority, setEditTaskPriority] = useState<TaskPriority>(2);
  const [editTaskDueDate, setEditTaskDueDate] = useState('');
  const [editTaskMinutes, setEditTaskMinutes] = useState('');
  const [editTaskNotes, setEditTaskNotes] = useState('');
  const [editTaskError, setEditTaskError] = useState<string | null>(null);

  // Time block creation & editing states
  const [blockTitle, setBlockTitle] = useState('');
  const [blockStart, setBlockStart] = useState('09:00');
  const [blockEnd, setBlockEnd] = useState('10:00');
  const [blockEndMidnight, setBlockEndMidnight] = useState(false);
  const [blockCategory, setBlockCategory] = useState<TimeBlockCategory>('work');
  const [blockTaskId, setBlockTaskId] = useState('');
  const [blockFormError, setBlockFormError] = useState<string | null>(null);

  const [editingBlockId, setEditingBlockId] = useState<string | null>(null);
  const [editBlockDay, setEditBlockDay] = useState(effectiveDate);
  const [editBlockTitle, setEditBlockTitle] = useState('');
  const [editBlockStart, setEditBlockStart] = useState('09:00');
  const [editBlockEnd, setEditBlockEnd] = useState('10:00');
  const [editBlockMidnight, setEditBlockMidnight] = useState(false);
  const [editBlockCategory, setEditBlockCategory] = useState<TimeBlockCategory>('work');
  const [editBlockTaskId, setEditBlockTaskId] = useState('');
  const [editBlockError, setEditBlockError] = useState<string | null>(null);

  const allTasks = overview?.tasks ?? [];
  const visibleTasks = hideCompleted ? allTasks.filter((task) => task.status !== 'done') : allTasks;
  const doneTaskCount = allTasks.filter((task) => task.status === 'done').length;
  const timeBlocks = overview?.time_blocks ?? [];
  const completedRoutines = (overview?.routines ?? []).filter((r) => r.completed_today).length;

  const taskById = new Map(allTasks.map((task) => [task.id, task]));
  const highlightId = lastNavigation?.route === 'today' ? lastNavigation.highlightId : null;

  const handleDateChange = (nextDate: string) => {
    if (/^\d{4}-\d{2}-\d{2}$/.test(nextDate)) {
      void runtimeSession.fetchTodayOverview(nextDate);
    }
  };

  const handleCreateTask = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmedTitle = taskTitle.trim();
    if (!trimmedTitle || trimmedTitle.length > 200) {
      setTaskFormError('任务标题需为 1–200 个字符。');
      return;
    }
    let estimatedMinutes: number | null = null;
    if (taskMinutes.trim() !== '') {
      const parsed = Number(taskMinutes.trim());
      if (!Number.isInteger(parsed) || parsed < 1 || parsed > 1440) {
        setTaskFormError('预计时长需为 1–1440 之间的整数（分钟）。');
        return;
      }
      estimatedMinutes = parsed;
    }
    if (taskNotes.length > 4000) {
      setTaskFormError('任务备注不能超过 4000 个字符。');
      return;
    }

    setTaskFormError(null);
    const created = await runtimeSession.createTask({
      title: trimmedTitle,
      notes: taskNotes.trim(),
      priority: taskPriority,
      due_date: taskDueMode === 'selected' ? effectiveDate : null,
      estimated_minutes: estimatedMinutes,
    });
    if (created) {
      setTaskTitle('');
      setTaskMinutes('');
      setTaskNotes('');
    }
  };

  const beginEditTask = (task: Task) => {
    setEditingTaskId(task.id);
    setEditTaskTitle(task.title);
    setEditTaskPriority(task.priority);
    setEditTaskDueDate(task.due_date ?? '');
    setEditTaskMinutes(task.estimated_minutes !== null ? String(task.estimated_minutes) : '');
    setEditTaskNotes(task.notes);
    setEditTaskError(null);
  };

  const handleSaveTaskEdit = async (taskId: string) => {
    const trimmedTitle = editTaskTitle.trim();
    if (!trimmedTitle || trimmedTitle.length > 200) {
      setEditTaskError('任务标题需为 1–200 个字符。');
      return;
    }
    let estimatedMinutes: number | null = null;
    if (editTaskMinutes.trim() !== '') {
      const parsed = Number(editTaskMinutes.trim());
      if (!Number.isInteger(parsed) || parsed < 1 || parsed > 1440) {
        setEditTaskError('预计时长需为 1–1440 之间的整数（分钟）。');
        return;
      }
      estimatedMinutes = parsed;
    }
    const dueDate = editTaskDueDate.trim() ? editTaskDueDate.trim() : null;
    if (dueDate && !/^\d{4}-\d{2}-\d{2}$/.test(dueDate)) {
      setEditTaskError('截止日期格式须为 YYYY-MM-DD。');
      return;
    }

    setEditTaskError(null);
    const updated = await runtimeSession.updateTask(taskId, {
      title: trimmedTitle,
      priority: editTaskPriority,
      due_date: dueDate,
      estimated_minutes: estimatedMinutes,
      notes: editTaskNotes.trim(),
    });
    if (updated) {
      setEditingTaskId(null);
    }
  };

  const handleCreateBlock = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmedTitle = blockTitle.trim();
    if (!trimmedTitle || trimmedTitle.length > 200) {
      setBlockFormError('时间块名称需为 1–200 个字符。');
      return;
    }

    let startIso: string;
    let endIso: string;
    try {
      startIso = localDateTimeToUtcIso(effectiveDate, blockStart);
      endIso = localDateTimeToUtcIso(effectiveDate, blockEndMidnight ? '24:00' : blockEnd);
    } catch (error) {
      setBlockFormError(error instanceof Error ? error.message : '起止时间格式无效。');
      return;
    }

    if (new Date(endIso).getTime() <= new Date(startIso).getTime()) {
      setBlockFormError('时间块结束时间必须晚于开始时间。');
      return;
    }

    setBlockFormError(null);
    const created = await runtimeSession.createTimeBlock({
      title: trimmedTitle,
      start_at: startIso,
      end_at: endIso,
      category: blockCategory,
      task_id: blockTaskId ? blockTaskId : null,
    });
    if (created) {
      setBlockTitle('');
      setBlockTaskId('');
      setBlockEndMidnight(false);
    }
  };

  const beginEditBlock = (block: TimeBlock) => {
    const times = extractBlockEditTimes(block, effectiveDate);
    setEditingBlockId(block.id);
    setEditBlockDay(times.day);
    setEditBlockTitle(block.title);
    setEditBlockStart(times.startTime);
    setEditBlockEnd(times.endTime);
    setEditBlockMidnight(times.endNextMidnight);
    setEditBlockCategory(block.category);
    setEditBlockTaskId(block.task_id ?? '');
    setEditBlockError(null);
  };

  const handleSaveBlockEdit = async (blockId: string) => {
    const trimmedTitle = editBlockTitle.trim();
    if (!trimmedTitle || trimmedTitle.length > 200) {
      setEditBlockError('时间块名称需为 1–200 个字符。');
      return;
    }
    let startIso: string;
    let endIso: string;
    try {
      startIso = localDateTimeToUtcIso(editBlockDay, editBlockStart);
      endIso = localDateTimeToUtcIso(editBlockDay, editBlockMidnight ? '24:00' : editBlockEnd);
    } catch (error) {
      setEditBlockError(error instanceof Error ? error.message : '起止时间格式无效。');
      return;
    }

    if (new Date(endIso).getTime() <= new Date(startIso).getTime()) {
      setEditBlockError('时间块结束时间必须晚于开始时间。');
      return;
    }

    setEditBlockError(null);
    const updated = await runtimeSession.updateTimeBlock(blockId, {
      title: trimmedTitle,
      start_at: startIso,
      end_at: endIso,
      category: editBlockCategory,
      task_id: editBlockTaskId ? editBlockTaskId : null,
    });
    if (updated) {
      setEditingBlockId(null);
    }
  };

  const dismissError = () => {
    useRuntimeStore.getState().updateToday((prev) => ({ ...prev, error: null }));
  };

  const dismissNotice = () => {
    useRuntimeStore.getState().updateToday((prev) => ({ ...prev, notice: null }));
  };

  return (
    <div data-testid="today-panel" className="space-y-4">
      <section className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-800 bg-slate-900/75 px-4 py-3">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            data-testid="today-prev-day"
            disabled={!connected || today.loading}
            onClick={() =>
              void runtimeSession.fetchTodayOverview(shiftCalendarDate(effectiveDate, -1))
            }
            className="rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1 text-xs text-slate-200 hover:border-sky-400 disabled:opacity-45"
          >
            前一天
          </button>
          <input
            type="date"
            data-testid="today-date-input"
            value={effectiveDate}
            disabled={!connected}
            onChange={(e) => handleDateChange(e.target.value)}
            className="rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1 font-mono text-xs text-slate-100 disabled:opacity-45"
          />
          <button
            type="button"
            data-testid="today-reset-day"
            disabled={!connected || today.loading}
            onClick={() => void runtimeSession.fetchTodayOverview(null)}
            className="rounded-lg border border-sky-500/60 bg-sky-500/15 px-2.5 py-1 text-xs font-medium text-sky-200 hover:bg-sky-500/25 disabled:opacity-45"
          >
            今天
          </button>
          <button
            type="button"
            data-testid="today-next-day"
            disabled={!connected || today.loading}
            onClick={() =>
              void runtimeSession.fetchTodayOverview(shiftCalendarDate(effectiveDate, 1))
            }
            className="rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1 text-xs text-slate-200 hover:border-sky-400 disabled:opacity-45"
          >
            后一天
          </button>
          <button
            type="button"
            data-testid="today-refresh-button"
            disabled={!connected || today.loading}
            onClick={() => {
              void runtimeSession.fetchTodayOverview();
              void runtimeSession.fetchRoutines();
            }}
            className="rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1 text-xs text-slate-200 hover:border-sky-400 disabled:opacity-45"
          >
            {today.loading ? '同步中…' : '刷新'}
          </button>
        </div>

        <div data-testid="today-metrics" className="flex flex-wrap items-center gap-2 text-xs">
          <span className="rounded-lg border border-slate-700/80 bg-slate-950/80 px-2.5 py-1 text-slate-300">
            任务 {doneTaskCount}/{allTasks.length} 完成
          </span>
          <span className="rounded-lg border border-slate-700/80 bg-slate-950/80 px-2.5 py-1 text-slate-300">
            时间块 {timeBlocks.length} 项
          </span>
          <span className="rounded-lg border border-slate-700/80 bg-slate-950/80 px-2.5 py-1 text-slate-300">
            习惯 {completedRoutines}/{(overview?.routines ?? []).length} 达标
          </span>
        </div>
      </section>

      {today.error && (
        <div
          data-testid="today-error"
          className="flex items-center justify-between gap-3 rounded-xl border border-rose-500/50 bg-rose-500/10 px-4 py-2 text-xs text-rose-200"
        >
          <span>{today.error}</span>
          <button
            type="button"
            onClick={dismissError}
            className="shrink-0 rounded border border-rose-500/40 px-2 py-0.5 text-[11px] hover:bg-rose-500/20"
          >
            关闭
          </button>
        </div>
      )}

      {today.notice && (
        <div
          data-testid="today-notice"
          className="flex items-center justify-between gap-3 rounded-xl border border-emerald-500/40 bg-emerald-500/10 px-4 py-2 text-xs text-emerald-100"
        >
          <span>{today.notice}</span>
          <button
            type="button"
            onClick={dismissNotice}
            className="shrink-0 rounded border border-emerald-500/40 px-2 py-0.5 text-[11px] hover:bg-emerald-500/20"
          >
            知道了
          </button>
        </div>
      )}

      <HabitCardsSection effectiveDate={effectiveDate} />

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <section
          data-testid="tasks-section"
          className="flex flex-col gap-3 rounded-xl border border-slate-800 bg-slate-900/75 p-4"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold text-slate-100">今日与待办任务</h2>
              <p className="text-[11px] text-slate-400">
                包含无截止日任务与 {effectiveDate} 到期任务
              </p>
            </div>
            <label className="flex cursor-pointer items-center gap-1.5 text-xs text-slate-300">
              <input
                type="checkbox"
                data-testid="tasks-hide-completed"
                checked={hideCompleted}
                onChange={(e) => setHideCompleted(e.target.checked)}
              />
              隐藏已完成
            </label>
          </div>

          <form
            data-testid="create-task-form"
            onSubmit={(event) => void handleCreateTask(event)}
            className="space-y-2 rounded-xl border border-slate-800 bg-slate-950/75 p-3"
          >
            <div className="flex flex-wrap gap-2">
              <input
                type="text"
                data-testid="task-new-title"
                value={taskTitle}
                onChange={(e) => setTaskTitle(e.target.value)}
                placeholder="新增任务标题（如：整理实验记录）"
                className="min-w-0 flex-1 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-100 placeholder:text-slate-500"
              />
              <button
                type="submit"
                data-testid="task-new-submit"
                disabled={!connected || Boolean(mutatingKeys['task:create'])}
                className="shrink-0 rounded-lg border border-sky-500/60 bg-sky-500/20 px-3 py-1.5 text-xs font-medium text-sky-100 hover:bg-sky-500/30 disabled:cursor-not-allowed disabled:opacity-45"
              >
                {mutatingKeys['task:create'] ? '添加中…' : '添加任务'}
              </button>
            </div>

            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
              <select
                data-testid="task-new-priority"
                value={taskPriority}
                onChange={(e) => setTaskPriority(Number(e.target.value) as TaskPriority)}
                className="rounded-lg border border-slate-700 bg-slate-900 px-2 py-1 text-xs text-slate-100"
              >
                <option value={1}>P1 紧急</option>
                <option value={2}>P2 重要</option>
                <option value={3}>P3 普通</option>
                <option value={4}>P4 低优</option>
              </select>
              <select
                data-testid="task-new-due-mode"
                value={taskDueMode}
                onChange={(e) => setTaskDueMode(e.target.value as 'selected' | 'none')}
                className="rounded-lg border border-slate-700 bg-slate-900 px-2 py-1 text-xs text-slate-100"
              >
                <option value="selected">截止日：{effectiveDate}</option>
                <option value="none">不设截止日</option>
              </select>
              <input
                type="number"
                min={1}
                max={1440}
                data-testid="task-new-minutes"
                value={taskMinutes}
                onChange={(e) => setTaskMinutes(e.target.value)}
                placeholder="预计分钟（选填）"
                className="rounded-lg border border-slate-700 bg-slate-900 px-2 py-1 text-xs text-slate-100 placeholder:text-slate-500"
              />
            </div>

            <input
              type="text"
              data-testid="task-new-notes"
              value={taskNotes}
              onChange={(e) => setTaskNotes(e.target.value)}
              placeholder="备注（选填）"
              className="w-full rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1 text-xs text-slate-100 placeholder:text-slate-500"
            />

            {taskFormError && (
              <p data-testid="task-form-error" className="text-[11px] text-rose-300">
                {taskFormError}
              </p>
            )}
          </form>

          {visibleTasks.length === 0 ? (
            <div
              data-testid="task-list-empty"
              className="rounded-lg border border-slate-800 bg-slate-950/60 px-3 py-5 text-center text-xs text-slate-400"
            >
              {allTasks.length === 0
                ? '暂无今日或待办任务，可以在上方快速添加。'
                : '当前过滤条件下没有任务。'}
            </div>
          ) : (
            <ul data-testid="task-list" className="space-y-2">
              {visibleTasks.map((task) => {
                const busy = Boolean(mutatingKeys[`task:${task.id}`]);
                const editing = editingTaskId === task.id;
                const isDone = task.status === 'done';
                const highlighted = highlightId === task.id;

                return (
                  <li
                    key={task.id}
                    data-testid={`task-item-${task.id}`}
                    className={`rounded-xl border p-3 text-xs ${
                      highlighted
                        ? 'border-emerald-400/70 bg-emerald-950/20'
                        : isDone
                          ? 'border-slate-800/80 bg-slate-950/45'
                          : 'border-slate-800 bg-slate-950/75'
                    }`}
                  >
                    {editing ? (
                      <div className="space-y-2">
                        <input
                          type="text"
                          data-testid={`task-edit-title-${task.id}`}
                          value={editTaskTitle}
                          onChange={(e) => setEditTaskTitle(e.target.value)}
                          className="w-full rounded border border-slate-700 bg-slate-900 px-2 py-1 text-xs text-slate-100"
                        />
                        <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                          <select
                            data-testid={`task-edit-priority-${task.id}`}
                            value={editTaskPriority}
                            onChange={(e) =>
                              setEditTaskPriority(Number(e.target.value) as TaskPriority)
                            }
                            className="rounded border border-slate-700 bg-slate-900 px-2 py-1 text-xs text-slate-100"
                          >
                            <option value={1}>P1 紧急</option>
                            <option value={2}>P2 重要</option>
                            <option value={3}>P3 普通</option>
                            <option value={4}>P4 低优</option>
                          </select>
                          <input
                            type="date"
                            data-testid={`task-edit-due-${task.id}`}
                            value={editTaskDueDate}
                            onChange={(e) => setEditTaskDueDate(e.target.value)}
                            className="rounded border border-slate-700 bg-slate-900 px-2 py-1 font-mono text-xs text-slate-100"
                          />
                          <input
                            type="number"
                            min={1}
                            max={1440}
                            data-testid={`task-edit-minutes-${task.id}`}
                            value={editTaskMinutes}
                            onChange={(e) => setEditTaskMinutes(e.target.value)}
                            placeholder="预计分钟"
                            className="rounded border border-slate-700 bg-slate-900 px-2 py-1 text-xs text-slate-100"
                          />
                        </div>
                        <input
                          type="text"
                          data-testid={`task-edit-notes-${task.id}`}
                          value={editTaskNotes}
                          onChange={(e) => setEditTaskNotes(e.target.value)}
                          placeholder="备注"
                          className="w-full rounded border border-slate-700 bg-slate-900 px-2 py-1 text-xs text-slate-100"
                        />
                        {editTaskError && (
                          <p className="text-[11px] text-rose-300">{editTaskError}</p>
                        )}
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            data-testid={`task-edit-save-${task.id}`}
                            disabled={!connected || busy}
                            onClick={() => void handleSaveTaskEdit(task.id)}
                            className="rounded border border-sky-500/60 bg-sky-500/20 px-2.5 py-1 text-[11px] text-sky-100 hover:bg-sky-500/30 disabled:opacity-45"
                          >
                            保存
                          </button>
                          <button
                            type="button"
                            onClick={() => setEditingTaskId(null)}
                            className="rounded border border-slate-700 bg-slate-800 px-2.5 py-1 text-[11px] text-slate-300"
                          >
                            取消
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div className="space-y-2">
                        <div className="flex items-start justify-between gap-2">
                          <div className="flex min-w-0 flex-1 items-start gap-2">
                            <input
                              type="checkbox"
                              data-testid={`task-toggle-${task.id}`}
                              checked={isDone}
                              disabled={!connected || busy}
                              onChange={() =>
                                void runtimeSession.updateTask(task.id, {
                                  status: isDone ? 'todo' : 'done',
                                })
                              }
                              className="mt-0.5 shrink-0 cursor-pointer"
                            />
                            <div className="min-w-0 flex-1">
                              <div
                                className={`break-words font-medium ${
                                  isDone ? 'text-slate-400 line-through' : 'text-slate-100'
                                }`}
                              >
                                {task.title}
                              </div>
                              {task.notes && (
                                <p className="mt-0.5 break-words text-[11px] text-slate-400">
                                  {task.notes}
                                </p>
                              )}
                            </div>
                          </div>

                          <select
                            data-testid={`task-status-${task.id}`}
                            value={task.status}
                            disabled={!connected || busy}
                            onChange={(e) =>
                              void runtimeSession.updateTask(task.id, {
                                status: e.target.value as TaskStatus,
                              })
                            }
                            className="shrink-0 rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 text-[11px] text-slate-200 disabled:opacity-45"
                          >
                            {Object.entries(TASK_STATUS_LABELS).map(([val, label]) => (
                              <option key={val} value={val}>
                                {label}
                              </option>
                            ))}
                          </select>
                        </div>

                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-1.5 text-[10px]">
                            <span
                              className={`rounded border px-1.5 py-0.5 ${PRIORITY_BADGE_CLASS[task.priority]}`}
                            >
                              {TASK_PRIORITY_LABELS[task.priority]}
                            </span>
                            <span className="rounded border border-slate-700/80 bg-slate-900 px-1.5 py-0.5 font-mono text-slate-300">
                              {task.due_date ? `截止 ${task.due_date}` : '无截止日'}
                            </span>
                            {task.estimated_minutes !== null && (
                              <span className="rounded border border-slate-700/80 bg-slate-900 px-1.5 py-0.5 text-slate-300">
                                {task.estimated_minutes} 分钟
                              </span>
                            )}
                          </div>

                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              data-testid={`task-edit-${task.id}`}
                              disabled={!connected || busy}
                              onClick={() => beginEditTask(task)}
                              className="rounded border border-slate-700 bg-slate-800 px-2 py-0.5 text-[11px] text-slate-200 hover:border-sky-400 disabled:opacity-45"
                            >
                              编辑
                            </button>
                            <button
                              type="button"
                              data-testid={`task-delete-${task.id}`}
                              disabled={!connected || busy}
                              onClick={() => void runtimeSession.deleteTask(task.id)}
                              className="rounded border border-rose-500/50 bg-rose-500/15 px-2 py-0.5 text-[11px] text-rose-200 hover:bg-rose-500/25 disabled:opacity-45"
                            >
                              删除
                            </button>
                          </div>
                        </div>
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        <section
          data-testid="time-blocks-section"
          className="flex flex-col gap-3 rounded-xl border border-slate-800 bg-slate-900/75 p-4"
        >
          <div>
            <h2 className="text-sm font-semibold text-slate-100">今日时间块</h2>
            <p className="text-[11px] text-slate-400">
              按本地时间输入，内部以 UTC 持久化并按 {effectiveDate} 重叠区间排序展示
            </p>
          </div>

          <form
            data-testid="create-block-form"
            onSubmit={(event) => void handleCreateBlock(event)}
            className="space-y-2 rounded-xl border border-slate-800 bg-slate-950/75 p-3"
          >
            <div className="flex flex-wrap gap-2">
              <input
                type="text"
                data-testid="block-new-title"
                value={blockTitle}
                onChange={(e) => setBlockTitle(e.target.value)}
                placeholder="时间块标题（如：专注编码 / 健身）"
                className="min-w-0 flex-1 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-100 placeholder:text-slate-500"
              />
              <button
                type="submit"
                data-testid="block-new-submit"
                disabled={!connected || Boolean(mutatingKeys['block:create'])}
                className="shrink-0 rounded-lg border border-sky-500/60 bg-sky-500/20 px-3 py-1.5 text-xs font-medium text-sky-100 hover:bg-sky-500/30 disabled:cursor-not-allowed disabled:opacity-45"
              >
                {mutatingKeys['block:create'] ? '添加中…' : '添加时间块'}
              </button>
            </div>

            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <div className="flex items-center gap-1.5">
                <input
                  type="time"
                  data-testid="block-new-start"
                  value={blockStart}
                  onChange={(e) => setBlockStart(e.target.value)}
                  className="flex-1 rounded-lg border border-slate-700 bg-slate-900 px-2 py-1 font-mono text-xs text-slate-100"
                />
                <span className="text-xs text-slate-400">至</span>
                <input
                  type="time"
                  data-testid="block-new-end"
                  value={blockEnd}
                  disabled={blockEndMidnight}
                  onChange={(e) => setBlockEnd(e.target.value)}
                  className="flex-1 rounded-lg border border-slate-700 bg-slate-900 px-2 py-1 font-mono text-xs text-slate-100 disabled:opacity-45"
                />
              </div>

              <label className="flex cursor-pointer items-center gap-1.5 text-xs text-slate-300">
                <input
                  type="checkbox"
                  data-testid="block-new-midnight"
                  checked={blockEndMidnight}
                  onChange={(e) => setBlockEndMidnight(e.target.checked)}
                />
                结束于次日 00:00 (24:00)
              </label>
            </div>

            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <select
                data-testid="block-new-category"
                value={blockCategory}
                onChange={(e) => setBlockCategory(e.target.value as TimeBlockCategory)}
                className="rounded-lg border border-slate-700 bg-slate-900 px-2 py-1 text-xs text-slate-100"
              >
                {Object.entries(BLOCK_CATEGORY_LABELS).map(([val, label]) => (
                  <option key={val} value={val}>
                    分类：{label}
                  </option>
                ))}
              </select>

              <select
                data-testid="block-new-task"
                value={blockTaskId}
                onChange={(e) => setBlockTaskId(e.target.value)}
                className="rounded-lg border border-slate-700 bg-slate-900 px-2 py-1 text-xs text-slate-100"
              >
                <option value="">不关联任务</option>
                {allTasks.map((task) => (
                  <option key={task.id} value={task.id}>
                    关联：{task.title}
                  </option>
                ))}
              </select>
            </div>

            {blockFormError && (
              <p data-testid="block-form-error" className="text-[11px] text-rose-300">
                {blockFormError}
              </p>
            )}
          </form>

          {timeBlocks.length === 0 ? (
            <div
              data-testid="time-block-list-empty"
              className="rounded-lg border border-slate-800 bg-slate-950/60 px-3 py-5 text-center text-xs text-slate-400"
            >
              当前日期暂无时间块安排。
            </div>
          ) : (
            <ul data-testid="time-block-list" className="space-y-2">
              {timeBlocks.map((block) => {
                const busy = Boolean(mutatingKeys[`block:${block.id}`]);
                const editing = editingBlockId === block.id;
                const linkedTask = block.task_id ? taskById.get(block.task_id) : undefined;
                const highlighted = highlightId === block.id;

                return (
                  <li
                    key={block.id}
                    data-testid={`block-item-${block.id}`}
                    className={`rounded-xl border p-3 text-xs ${
                      highlighted
                        ? 'border-emerald-400/70 bg-emerald-950/20'
                        : 'border-slate-800 bg-slate-950/75'
                    }`}
                  >
                    {editing ? (
                      <div className="space-y-2">
                        <input
                          type="text"
                          data-testid={`block-edit-title-${block.id}`}
                          value={editBlockTitle}
                          onChange={(e) => setEditBlockTitle(e.target.value)}
                          className="w-full rounded border border-slate-700 bg-slate-900 px-2 py-1 text-xs text-slate-100"
                        />
                        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                          <div className="flex items-center gap-1.5">
                            <input
                              type="time"
                              data-testid={`block-edit-start-${block.id}`}
                              value={editBlockStart}
                              onChange={(e) => setEditBlockStart(e.target.value)}
                              className="flex-1 rounded border border-slate-700 bg-slate-900 px-2 py-1 font-mono text-xs text-slate-100"
                            />
                            <span className="text-xs text-slate-400">至</span>
                            <input
                              type="time"
                              data-testid={`block-edit-end-${block.id}`}
                              value={editBlockEnd}
                              disabled={editBlockMidnight}
                              onChange={(e) => setEditBlockEnd(e.target.value)}
                              className="flex-1 rounded border border-slate-700 bg-slate-900 px-2 py-1 font-mono text-xs text-slate-100 disabled:opacity-45"
                            />
                          </div>
                          <label className="flex items-center gap-1.5 text-xs text-slate-300">
                            <input
                              type="checkbox"
                              checked={editBlockMidnight}
                              onChange={(e) => setEditBlockMidnight(e.target.checked)}
                            />
                            至次日 00:00
                          </label>
                        </div>
                        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                          <select
                            data-testid={`block-edit-category-${block.id}`}
                            value={editBlockCategory}
                            onChange={(e) =>
                              setEditBlockCategory(e.target.value as TimeBlockCategory)
                            }
                            className="rounded border border-slate-700 bg-slate-900 px-2 py-1 text-xs text-slate-100"
                          >
                            {Object.entries(BLOCK_CATEGORY_LABELS).map(([val, label]) => (
                              <option key={val} value={val}>
                                {label}
                              </option>
                            ))}
                          </select>
                          <select
                            data-testid={`block-edit-task-${block.id}`}
                            value={editBlockTaskId}
                            onChange={(e) => setEditBlockTaskId(e.target.value)}
                            className="rounded border border-slate-700 bg-slate-900 px-2 py-1 text-xs text-slate-100"
                          >
                            <option value="">不关联任务</option>
                            {allTasks.map((task) => (
                              <option key={task.id} value={task.id}>
                                {task.title}
                              </option>
                            ))}
                          </select>
                        </div>
                        {editBlockError && (
                          <p className="text-[11px] text-rose-300">{editBlockError}</p>
                        )}
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            data-testid={`block-edit-save-${block.id}`}
                            disabled={!connected || busy}
                            onClick={() => void handleSaveBlockEdit(block.id)}
                            className="rounded border border-sky-500/60 bg-sky-500/20 px-2.5 py-1 text-[11px] text-sky-100 hover:bg-sky-500/30 disabled:opacity-45"
                          >
                            保存
                          </button>
                          <button
                            type="button"
                            onClick={() => setEditingBlockId(null)}
                            className="rounded border border-slate-700 bg-slate-800 px-2.5 py-1 text-[11px] text-slate-300"
                          >
                            取消
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div className="space-y-2">
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0 flex-1">
                            <div className="font-mono text-xs font-semibold text-sky-300">
                              {formatTimeBlockRange(block, effectiveDate)}
                            </div>
                            <div className="mt-0.5 break-words font-medium text-slate-100">
                              {block.title}
                            </div>
                          </div>

                          <select
                            data-testid={`block-status-${block.id}`}
                            value={block.status}
                            disabled={!connected || busy}
                            onChange={(e) =>
                              void runtimeSession.updateTimeBlock(block.id, {
                                status: e.target.value as TimeBlockStatus,
                              })
                            }
                            className="shrink-0 rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 text-[11px] text-slate-200 disabled:opacity-45"
                          >
                            {Object.entries(BLOCK_STATUS_LABELS).map(([val, label]) => (
                              <option key={val} value={val}>
                                {label}
                              </option>
                            ))}
                          </select>
                        </div>

                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-1.5 text-[10px]">
                            <span
                              className={`rounded border px-1.5 py-0.5 ${BLOCK_CATEGORY_CLASS[block.category]}`}
                            >
                              {BLOCK_CATEGORY_LABELS[block.category]}
                            </span>
                            {block.task_id && (
                              <span className="rounded border border-slate-700/80 bg-slate-900 px-1.5 py-0.5 text-slate-300">
                                关联任务：
                                {linkedTask ? linkedTask.title : block.task_id.slice(0, 8)}
                              </span>
                            )}
                          </div>

                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              data-testid={`block-edit-${block.id}`}
                              disabled={!connected || busy}
                              onClick={() => beginEditBlock(block)}
                              className="rounded border border-slate-700 bg-slate-800 px-2 py-0.5 text-[11px] text-slate-200 hover:border-sky-400 disabled:opacity-45"
                            >
                              编辑
                            </button>
                            <button
                              type="button"
                              data-testid={`block-delete-${block.id}`}
                              disabled={!connected || busy}
                              onClick={() => void runtimeSession.deleteTimeBlock(block.id)}
                              className="rounded border border-rose-500/50 bg-rose-500/15 px-2 py-0.5 text-[11px] text-rose-200 hover:bg-rose-500/25 disabled:opacity-45"
                            >
                              删除
                            </button>
                          </div>
                        </div>
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      </div>
    </div>
  );
}
