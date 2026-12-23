/** Daily meeting: two stages of one meeting, discussion marks and the second-stage filter (T27). */
import type { DateOnly, ID, Workspace } from '../domain/model';
import { buildAgenda, analystIds, type Agenda, type AgendaBlock } from '../domain/agenda';

export type MeetingStage = 'analyst' | 'employee';

export interface MeetingItem {
  taskId: ID;
  jiraKey: string | null;
  title: string;
  kind: 'parent' | 'child' | 'standalone';
  status: string;
  employeeId: ID | null;
  employeeName: string | null;
  start: DateOnly | null;
  end: DateOnly | null;
  deadline: DateOnly | null;
  overdue: boolean;
  /** The parent of this row was marked as discussed in the first stage. */
  discussedParent: boolean;
  /** The row is hidden by the second-stage filter. */
  hidden: boolean;
}

export interface EmployeeGroup {
  employeeId: ID;
  employeeName: string;
  roleName: string;
  absence: { typeName: string; start: DateOnly; end: DateOnly } | null;
  items: MeetingItem[];
  hiddenCount: number;
}

export interface Meeting {
  id: string;
  date: DateOnly;
  agenda: Agenda;
  /** Top-level tasks of the first stage marked as discussed. */
  discussed: ID[];
  /** Notes of the meeting (common part). */
  notes: string;
  stage: MeetingStage;
}

export interface EmployeeItemsOptions {
  hideDiscussed?: boolean;
}

function currentCycle(ws: Workspace, taskId: ID) {
  const atomic = ws.atomics.find((a) => a.taskId === taskId);
  if (!atomic) return null;
  if (atomic.latestCycleId) {
    const found = ws.cycles.find((c) => c.id === atomic.latestCycleId);
    if (found) return found;
  }
  return ws.cycles.filter((c) => c.taskId === taskId).sort((a, b) => b.sequence - a.sequence)[0] ?? null;
}

function bounds(ws: Workspace, taskId: ID): { start: DateOnly | null; end: DateOnly | null } {
  const cycle = currentCycle(ws, taskId);
  if (!cycle || cycle.periods.length === 0) return { start: null, end: null };
  const periods = [...cycle.periods].sort((a, b) => (a.start < b.start ? -1 : 1));
  return { start: periods[0].start, end: periods[periods.length - 1].end };
}

/**
 * Items of the second stage for one employee: their own atomic tasks (standalone and
 * subtasks). The subtasks of a parent discussed in the first stage are marked and can be
 * hidden by the filter; standalone work stays visible.
 */
export function employeeItems(
  ws: Workspace,
  meeting: Meeting,
  employeeId: ID,
  options: EmployeeItemsOptions = {},
): MeetingItem[] {
  const hideDiscussed = options.hideDiscussed ?? false;
  const discussed = new Set(meeting.discussed);
  const items: MeetingItem[] = [];
  for (const task of ws.tasks) {
    if (task.kind !== 'atomic' || task.trashGroupId) continue;
    const atomic = ws.atomics.find((a) => a.taskId === task.id);
    if (!atomic) continue;
    const cycle = currentCycle(ws, task.id);
    if (cycle?.employeeId !== employeeId) continue;
    const parent = task.parentId ? ws.tasks.find((t) => t.id === task.parentId) : null;
    const discussedParent = Boolean(parent && discussed.has(parent.id));
    const kind: MeetingItem['kind'] = parent ? 'child' : 'standalone';
    const composite = parent ? ws.composites.find((c) => c.taskId === parent.id) : null;
    const period = bounds(ws, task.id);
    const overdue = Boolean(composite?.deadline && composite.deadline < meeting.date && atomic.status !== 'closed');
    items.push({
      taskId: task.id,
      jiraKey: task.jiraKey,
      title: task.title,
      kind,
      status: atomic.status,
      employeeId,
      employeeName: ws.employees.find((e) => e.id === employeeId)?.fullName ?? null,
      start: period.start,
      end: period.end,
      deadline: composite?.deadline ?? null,
      overdue,
      discussedParent,
      hidden: hideDiscussed && discussedParent,
    });
  }
  return items.sort((a, b) => {
    if (a.hidden !== b.hidden) return a.hidden ? 1 : -1;
    if (a.kind !== b.kind) return a.kind === 'standalone' ? -1 : 1;
    return (a.start ?? '9999').localeCompare(b.start ?? '9999');
  });
}

/** Groups of the second stage: every employee with his own work or absence. */
export function employeeGroups(
  ws: Workspace,
  meeting: Meeting,
  options: EmployeeItemsOptions = {},
): EmployeeGroup[] {
  const analysts = new Set(analystIds(ws));
  const groups: EmployeeGroup[] = [];
  for (const employee of ws.employees) {
    if (employee.archivedAt) continue;
    const items = employeeItems(ws, meeting, employee.id, options);
    const absence = (ws.absences ?? [])
      .filter((a) => a.employeeId === employee.id && a.end >= meeting.date)
      .sort((a, b) => a.start.localeCompare(b.start))[0];
    const isAbsent = Boolean(absence);
    if (items.length === 0 && !isAbsent) continue;
    const role = ws.roles.find((r) => r.id === employee.roleId);
    groups.push({
      employeeId: employee.id,
      employeeName: employee.fullName,
      roleName: role?.name ?? '—',
      absence: absence
        ? {
            typeName: ws.absenceTypes.find((t) => t.id === absence.typeId)?.name ?? 'Отсутствие',
            start: absence.start,
            end: absence.end,
          }
        : null,
      items,
      hiddenCount: items.filter((i) => i.hidden).length,
    });
  }
  // The analysts of the first stage come last: the second stage is about the rest of the team.
  return groups.sort((a, b) => {
    const aAnalyst = analysts.has(a.employeeId) ? 1 : 0;
    const bAnalyst = analysts.has(b.employeeId) ? 1 : 0;
    if (aAnalyst !== bAnalyst) return aAnalyst - bAnalyst;
    return a.employeeName.localeCompare(b.employeeName, 'ru');
  });
}

/** Progress of the first stage: the discussed top-level tasks. */
export function analystProgress(meeting: Meeting): { done: number; total: number; percent: number } {
  const total = meeting.agenda.count;
  const done = meeting.discussed.length;
  return { done, total, percent: total > 0 ? Math.round((done / total) * 100) : 0 };
}

/** Progress of the second stage: the employees with at least one discussed task. */
export function employeeProgress(groups: EmployeeGroup[]): { done: number; total: number; percent: number } {
  const total = groups.length;
  const done = groups.filter((g) => g.items.some((i) => i.kind !== 'child')).length;
  return { done, total, percent: total > 0 ? Math.round((done / total) * 100) : 0 };
}

/** New meeting of the day; the agenda is built from the current workspace. */
export function buildMeeting(ws: Workspace, date: DateOnly, previousEnd?: DateOnly | null, id = 'meeting'): Meeting {
  return {
    id,
    date,
    agenda: buildAgenda(ws, date, previousEnd),
    discussed: [],
    notes: '',
    stage: 'analyst',
  };
}

/** Mark a top-level task of the first stage as discussed. */
export function markDiscussed(meeting: Meeting, taskId: ID): Meeting {
  if (meeting.discussed.includes(taskId)) return meeting;
  return { ...meeting, discussed: [...meeting.discussed, taskId] };
}

/** Blocks of the first stage with the discussion marks. */
export function agendaBlocks(meeting: Meeting): Array<AgendaBlock & { discussed: Set<ID> }> {
  const discussed = new Set(meeting.discussed);
  return meeting.agenda.blocks.map((block) => ({ ...block, discussed }));
}
