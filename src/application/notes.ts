/** Personal task card notes and history selectors (T21, C2/C4, design/task-card.md). */
import type { DateOnly, ID, Instant, Note, Task, TaskEvent, Workspace } from '../domain/model';
import { formatRu, isDateOnly } from '../domain/model';

export type NoteScope = Note['scope'];

export interface NoteThread {
  key: string;
  scope: NoteScope;
  subjectId: ID;
  title: string;
  subtitle: string | null;
  notes: Note[];
}

export interface HistoryEntry {
  id: ID;
  at: Instant;
  day: DateOnly;
  entityKind: string;
  entityId: ID;
  type: string;
  text: string;
  comment: string | null;
}

/** Deterministic display of a UTC instant (ISO) as DD.MM.YYYY HH:MM. */
export function formatNoteTime(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(iso);
  if (!m) return iso;
  return `${m[3]}.${m[2]}.${m[1]} ${m[4]}:${m[5]}`;
}

export function taskShortLabel(task: Task | null | undefined): string {
  if (!task) return '';
  return task.jiraKey ? `${task.jiraKey} ${task.title}` : task.title;
}

export function sortNotes(notes: readonly Note[]): Note[] {
  return [...notes].sort((a, b) => {
    if (a.createdAt !== b.createdAt) return a.createdAt < b.createdAt ? -1 : 1;
    if (a.updatedAt !== b.updatedAt) return a.updatedAt < b.updatedAt ? -1 : 1;
    return a.id.localeCompare(b.id);
  });
}

export function selectNotes(ws: Workspace, scope: NoteScope, subjectId: ID): Note[] {
  return sortNotes(ws.notes.filter((n) => n.scope === scope && n.subjectId === subjectId));
}

export function selectEmployeePrivateNotes(ws: Workspace, employeeId: ID): Note[] {
  return selectNotes(ws, 'employee_private', employeeId);
}

/**
 * Comment/note threads of the task card: the composite parent's discussion and
 * the selected work's own discussion are separate threads, private notes are
 * always bound to the employee of the selected work (never to the task).
 */
export function noteThreadsForCard(
  ws: Workspace,
  rootTask: Task,
  selectedTask: Task | null,
  employeeId: ID | null,
): NoteThread[] {
  const threads: NoteThread[] = [];
  threads.push({
    key: `task:${rootTask.id}`,
    scope: 'task',
    subjectId: rootTask.id,
    title: 'Обсуждение задачи',
    subtitle: taskShortLabel(rootTask),
    notes: selectNotes(ws, 'task', rootTask.id),
  });
  if (selectedTask && selectedTask.id !== rootTask.id) {
    threads.push({
      key: `task:${selectedTask.id}`,
      scope: 'task',
      subjectId: selectedTask.id,
      title: 'Обсуждение работы',
      subtitle: taskShortLabel(selectedTask),
      notes: selectNotes(ws, 'task', selectedTask.id),
    });
  }
  if (employeeId) {
    const employee = ws.employees.find((e) => e.id === employeeId);
    threads.push({
      key: `employee:${employeeId}`,
      scope: 'employee_private',
      subjectId: employeeId,
      title: 'Личные заметки о сотруднике',
      subtitle: employee ? `${employee.fullName} · видны только тимлиду` : 'видны только тимлиду',
      notes: selectNotes(ws, 'employee_private', employeeId),
    });
  }
  return threads;
}

/** Counter for the «Комментарии N» tab: parent discussion + selected work discussion. */
export function taskCommentCount(ws: Workspace, rootTask: Task, selectedTask: Task | null): number {
  const ids = new Set<ID>([rootTask.id]);
  if (selectedTask && selectedTask.id !== rootTask.id) ids.add(selectedTask.id);
  return ws.notes.filter((n) => n.scope === 'task' && ids.has(n.subjectId)).length;
}

function compareEvents(a: TaskEvent, b: TaskEvent): number {
  if (a.at !== b.at) return a.at < b.at ? -1 : 1;
  if (a.rev !== b.rev) return a.rev - b.rev;
  if (a.ordinal !== b.ordinal) return a.ordinal - b.ordinal;
  return a.id.localeCompare(b.id);
}

function recordOf(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

/** Chronological events attached to the task itself, its cycles, links and comments. */
export function selectTaskHistory(ws: Workspace, taskId: ID): TaskEvent[] {
  const cycleIds = new Set(ws.cycles.filter((c) => c.taskId === taskId).map((c) => c.id));
  const events = ws.events.filter((ev) => {
    if ((ev.entityKind === 'task' || ev.entityKind === 'atomic' || ev.entityKind === 'composite') && ev.entityId === taskId) {
      return true;
    }
    if (ev.entityKind === 'cycle' && cycleIds.has(ev.entityId)) return true;
    if (ev.entityKind === 'dependency') {
      const rec = recordOf(ev.after) ?? recordOf(ev.before);
      return Boolean(rec && (rec.predecessorId === taskId || rec.successorId === taskId));
    }
    if (ev.entityKind === 'note') {
      const rec = recordOf(ev.after) ?? recordOf(ev.before);
      return Boolean(rec && rec.subjectId === taskId && rec.scope === 'task');
    }
    return false;
  });
  return [...events].sort(compareEvents);
}

export const STATUS_RU: Record<string, string> = {
  open: 'Открыта',
  active: 'В работе',
  paused: 'На паузе',
  closed: 'Закрыта',
};

const FIELD_RU: Record<string, string> = {
  title: 'Название',
  description: 'Описание',
  jiraKey: 'Ключ Jira',
  kind: 'Вид',
  parentId: 'Родитель',
  position: 'Порядок',
  workTypeId: 'Тип работы',
  status: 'Статус',
  estimateMin: 'Оценка',
  requestedDays: 'Длительность',
  employeeId: 'Исполнитель',
  leadAnalystId: 'Ведущий аналитик',
  initialDeadline: 'Первоначальный срок',
  deadline: 'Agreed deadline',
  closedOn: 'Дата закрытия',
  correctedClosedOn: 'Скорректированная дата закрытия',
  deadlineAtClose: 'Срок при закрытии',
  firstPlan: 'Первый план',
  periods: 'Периоды',
  firstStartedOn: 'Фактическое начало',
  latestCycleId: 'Текущий цикл',
  sequence: 'Номер цикла',
  openedOn: 'Открыт',
  frozenAllocation: 'Распределение часов',
  workTypeIds: 'Типы работ',
};

function formatDay(value: unknown): string {
  return typeof value === 'string' && isDateOnly(value) ? formatRu(value) : String(value);
}

function formatPeriods(value: unknown): string {
  if (!Array.isArray(value) || value.length === 0) return 'Нет плана';
  const parts: string[] = [];
  for (const item of value) {
    const rec = recordOf(item);
    if (!rec) continue;
    const start = formatDay(rec.start);
    const end = formatDay(rec.end);
    const days = rec.workDays !== undefined ? ` (${String(rec.workDays)} раб. дн.)` : '';
    parts.push(`${start}–${end}${days}`);
  }
  return parts.length > 0 ? parts.join(', ') : 'Нет плана';
}

function formatHistoryValue(key: string, value: unknown, ws?: Workspace): string {
  if (value === null || value === undefined || value === '') return 'не задано';
  if (key === 'status') return STATUS_RU[String(value)] ?? String(value);
  if (key === 'periods' || key === 'firstPlan') return formatPeriods(value);
  if (key === 'estimateMin') return `${String(value)} мин`;
  if (key === 'requestedDays') return `${String(value)} раб. дн.`;
  if (key === 'workTypeId') {
    const wt = ws?.workTypes.find((w) => w.id === value);
    return wt ? wt.name : String(value);
  }
  if (key === 'employeeId' || key === 'leadAnalystId') {
    const emp = ws?.employees.find((e) => e.id === value);
    return emp ? emp.fullName : String(value);
  }
  if (key === 'parentId') {
    const t = ws?.tasks.find((x) => x.id === value);
    return t ? taskShortLabel(t) : String(value);
  }
  if (
    key === 'initialDeadline' ||
    key === 'deadline' ||
    key === 'closedOn' ||
    key === 'correctedClosedOn' ||
    key === 'deadlineAtClose' ||
    key === 'firstStartedOn' ||
    key === 'openedOn'
  ) {
    return typeof value === 'string' && isDateOnly(value) ? formatRu(value) : String(value);
  }
  if (key === 'title' || key === 'description' || key === 'jiraKey') return `«${String(value)}»`;
  if (Array.isArray(value)) return formatPeriods(value);
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

function describeUpdated(ev: TaskEvent, ws?: Workspace): string {
  const before = recordOf(ev.before);
  const after = recordOf(ev.after);
  const keys = new Set<string>([...Object.keys(before ?? {}), ...Object.keys(after ?? {})]);
  const parts: string[] = [];
  for (const key of keys) {
    const b = before ? before[key] : undefined;
    const a = after ? after[key] : undefined;
    if (JSON.stringify(b) === JSON.stringify(a)) continue;
    if (key === 'status') {
      parts.push(`Статус: ${formatHistoryValue('status', b, ws)} → ${formatHistoryValue('status', a, ws)}`);
      continue;
    }
    const label = FIELD_RU[key] ?? key;
    parts.push(`${label}: ${formatHistoryValue(key, b, ws)} → ${formatHistoryValue(key, a, ws)}`);
  }
  return parts.length > 0 ? parts.join('; ') : 'Изменения задачи';
}

function statusOf(rec: Record<string, unknown> | null): string {
  const status = rec && typeof rec.status === 'string' ? rec.status : '';
  return STATUS_RU[status] ?? status;
}

function correctedCloseText(rec: Record<string, unknown> | null): string {
  if (!rec) return 'не задано';
  if (typeof rec.correctedClosedOn === 'string' && isDateOnly(rec.correctedClosedOn)) return formatRu(rec.correctedClosedOn);
  if (typeof rec.closedOn === 'string' && isDateOnly(rec.closedOn)) return formatRu(rec.closedOn);
  return 'не задано';
}

/** Human-readable description of one stored task event for the «История» tab. */
export function describeTaskEvent(ev: TaskEvent, ws?: Workspace): HistoryEntry {
  const before = recordOf(ev.before);
  const after = recordOf(ev.after);
  let text: string;
  switch (ev.type) {
    case 'created':
      if (ev.entityKind === 'composite') text = 'Создана составная задача';
      else if (ev.entityKind === 'cycle') text = 'Создан цикл работы';
      else if (ev.entityKind === 'dependency') text = 'Добавлена связь FS';
      else if (ev.entityKind === 'note') text = 'Добавлен комментарий';
      else {
        const title = after && typeof after.title === 'string' ? after.title : '';
        const key = after && typeof after.jiraKey === 'string' && after.jiraKey ? `${after.jiraKey} ` : '';
        text = title ? `Создана задача: ${key}«${title}»` : 'Создана задача';
      }
      break;
    case 'updated':
      text = ev.entityKind === 'note' ? 'Комментарий изменён' : describeUpdated(ev, ws);
      break;
    case 'status_changed':
      text = `Статус: ${statusOf(before)} → ${statusOf(after)}`;
      break;
    case 'deadline_changed':
      text = `Agreed deadline: ${formatHistoryValue('deadline', before?.deadline, ws)} → ${formatHistoryValue('deadline', after?.deadline, ws)}`;
      break;
    case 'closed_on_corrected':
      text = `Фактическая дата закрытия: ${correctedCloseText(before)} → ${correctedCloseText(after)}`;
      break;
    case 'closed':
      text =
        ev.entityKind === 'composite'
          ? `Задача закрыта: ${formatDay(after?.closedOn)}`
          : `Цикл закрыт: ${formatDay(after?.closedOn)}`;
      break;
    case 'reopened':
      text = 'Задача возвращена в работу';
      break;
    case 'first_plan_fixed':
      text = `Зафиксирован первоначальный план: ${formatPeriods(after?.firstPlan)}`;
      break;
    case 'planned':
      text = `Задача запланирована: ${formatPeriods(after?.periods)}`;
      break;
    case 'moved':
      text = `Периоды перенесены: ${formatPeriods(before?.periods)} → ${formatPeriods(after?.periods)}`;
      break;
    case 'resized':
      text = `Границы периода изменены: ${formatPeriods(after?.periods)}`;
      break;
    case 'split':
      text = `Период разделён: ${formatPeriods(after?.periods)}`;
      break;
    case 'gap_changed':
      text = `Промежуток изменён: ${formatPeriods(after?.periods)}`;
      break;
    case 'merged':
      text = `Периоды объединены: ${formatPeriods(after?.periods)}`;
      break;
    case 'unplanned':
      text = 'Задача снята с календаря';
      break;
    case 'removed':
      text = ev.entityKind === 'dependency' ? 'Связь FS удалена' : 'Запись удалена';
      break;
    case 'deleted':
      text = ev.entityKind === 'note' ? 'Комментарий удалён' : 'Запись удалена';
      break;
    case 'child_added':
      text = 'Добавлена подзадача';
      break;
    default:
      text = ev.type;
      break;
  }
  return {
    id: ev.id,
    at: ev.at,
    day: ev.day,
    entityKind: ev.entityKind,
    entityId: ev.entityId,
    type: ev.type,
    text,
    comment: ev.comment && ev.comment.trim().length > 0 ? ev.comment : null,
  };
}
