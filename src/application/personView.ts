/** Personal view of an employee: load, tasks, absences, calendar and private notes (T26). */
import type { DateOnly, ID, Note, Range, Workspace } from '../domain/model';
import { eachDay } from '../domain/model';
import { capacity } from '../domain/calendar';
import { collectAllocations, utilization } from '../domain/allocation';
import { effectiveCalendar } from '../domain/calendar';

export interface PersonTask {
  taskId: ID;
  jiraKey: string | null;
  title: string;
  workTypeName: string | null;
  status: string;
  start: DateOnly | null;
  end: DateOnly | null;
  estimateMin: number | null;
  /** Planned minutes of the task inside the range. */
  minutes: number;
  closed: boolean;
}

export interface PersonAbsence {
  id: ID;
  typeName: string;
  typeCode: string;
  start: DateOnly;
  end: DateOnly;
  days: number;
}

export interface PersonView {
  employeeId: ID;
  fullName: string;
  roleName: string;
  color: string;
  archived: boolean;
  allocatedMin: number;
  availableMin: number;
  availableDays: number;
  plannedDays: number;
  minutesPercent: number | null;
  durationPercent: number | null;
  peak: { day: DateOnly; minutes: number } | null;
  byDay: Array<{ day: DateOnly; minutes: number; capacity: number }>;
  /** Planned work by day: minutes and the keys of the tasks. */
  plannedByDay: Map<DateOnly, { minutes: number; tasks: string[] }>;
  tasks: PersonTask[];
  absences: PersonAbsence[];
  notes: Note[];
}

export interface RosterEntry {
  employeeId: ID;
  fullName: string;
  roleName: string;
  color: string;
  archived: boolean;
  minutesPercent: number | null;
  overload: boolean;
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

/** Private notes of the owner about this employee; notes of other people are not returned. */
export function personNotes(ws: Workspace, employeeId: ID): Note[] {
  return ws.notes
    .filter((n) => n.scope === 'employee_private' && n.subjectId === employeeId)
    .sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1));
}

/** Current, planned and finished tasks of the employee. */
export function personTasks(ws: Workspace, employeeId: ID, range?: Range): PersonTask[] {
  const out: PersonTask[] = [];
  const allocations = collectAllocations(ws, effectiveCalendar(ws), {
    from: range?.start ?? '0000-01-01',
    to: range?.end ?? '9999-12-31',
    employeeIds: [employeeId],
    roleIds: [],
    workTypeIds: [],
    statuses: [],
  });
  for (const atomic of ws.atomics) {
    const cycle = currentCycle(ws, atomic.taskId);
    if (!cycle || cycle.employeeId !== employeeId) continue;
    const task = ws.tasks.find((t) => t.id === atomic.taskId);
    if (!task || task.trashGroupId) continue;
    const workType = atomic.workTypeId ? ws.workTypes.find((w) => w.id === atomic.workTypeId) ?? null : null;
    const minutes = allocations
      .filter((a) => a.taskId === atomic.taskId)
      .reduce((sum, a) => sum + a.minutes, 0);
    const periods = cycle.periods;
    out.push({
      taskId: task.id,
      jiraKey: task.jiraKey,
      title: task.title,
      workTypeName: workType?.name ?? null,
      status: atomic.status,
      start: periods.length > 0 ? periods[0].start : null,
      end: periods.length > 0 ? periods[periods.length - 1].end : null,
      estimateMin: cycle.estimateMin,
      minutes,
      closed: atomic.status === 'closed',
    });
  }
  return out.sort((a, b) => {
    if (a.closed !== b.closed) return a.closed ? 1 : -1;
    return (a.start ?? '9999').localeCompare(b.start ?? '9999');
  });
}

/** Absences of the employee (vacation, sick leave, day off). */
export function personAbsences(ws: Workspace, employeeId: ID): PersonAbsence[] {
  return (ws.absences ?? [])
    .filter((a) => a.employeeId === employeeId)
    .map((a) => {
      const type = ws.absenceTypes.find((t) => t.id === a.typeId);
      const days = eachDay(a.start, a.end).length;
      return {
        id: a.id,
        typeName: type?.name ?? 'Отсутствие',
        typeCode: type?.code ?? 'other',
        start: a.start,
        end: a.end,
        days,
      };
    })
    .sort((a, b) => a.start.localeCompare(b.start));
}

/** Full personal view of an employee for the selected period. */
export function personView(ws: Workspace, employeeId: ID, range: Range): PersonView | null {
  const employee = ws.employees.find((e) => e.id === employeeId);
  if (!employee) return null;
  const role = ws.roles.find((r) => r.id === employee.roleId);
  const cal = effectiveCalendar(ws);
  const filter = {
    from: range.start,
    to: range.end,
    employeeIds: [employeeId],
    roleIds: [],
    workTypeIds: [],
    statuses: [],
  };
  const load = utilization(ws, filter, cal).find((u) => u.employeeId === employeeId);
  const allocations = collectAllocations(ws, cal, filter).filter((a) => a.employeeId === employeeId);
  const byDay = eachDay(range.start, range.end).map((day) => ({
    day,
    minutes: allocations.filter((a) => a.day === day).reduce((sum, a) => sum + a.minutes, 0),
    capacity: capacity(cal, employeeId, day),
  }));
  const plannedByDay = new Map<DateOnly, { minutes: number; tasks: string[] }>();
  for (const allocation of allocations) {
    const cell = plannedByDay.get(allocation.day) ?? { minutes: 0, tasks: [] };
    cell.minutes += allocation.minutes;
    const task = ws.tasks.find((t) => t.id === allocation.taskId);
    const label = task?.jiraKey ?? task?.title ?? allocation.taskId;
    if (!cell.tasks.includes(label)) cell.tasks.push(label);
    plannedByDay.set(allocation.day, cell);
  }
  return {
    employeeId,
    fullName: employee.fullName,
    roleName: role?.name ?? '—',
    color: employee.color,
    archived: Boolean(employee.archivedAt),
    allocatedMin: load?.allocatedMin ?? 0,
    availableMin: load?.availableMin ?? 0,
    availableDays: load?.availableDays ?? 0,
    plannedDays: load?.plannedDays ?? 0,
    minutesPercent: load?.minutesPercent ?? null,
    durationPercent: load?.durationPercent ?? null,
    peak: load?.peak ?? null,
    byDay,
    plannedByDay,
    tasks: personTasks(ws, employeeId, range),
    absences: personAbsences(ws, employeeId),
    notes: personNotes(ws, employeeId),
  };
}

export interface RosterFilters {
  search?: string;
  roleId?: ID | null;
  includeArchived?: boolean;
}

/** Team list with the load of the selected period. */
export function teamRoster(ws: Workspace, range: Range, filters: RosterFilters = {}): RosterEntry[] {
  const search = (filters.search ?? '').trim().toLowerCase();
  const employees = ws.employees.filter((e) => {
    if (!filters.includeArchived && e.archivedAt) return false;
    if (filters.roleId && e.roleId !== filters.roleId) return false;
    if (search && !e.fullName.toLowerCase().includes(search)) return false;
    return true;
  });
  const cal = effectiveCalendar(ws);
  const loads = utilization(
    ws,
    { from: range.start, to: range.end, employeeIds: [], roleIds: [], workTypeIds: [], statuses: [] },
    cal,
  );
  return employees
    .map((employee) => {
      const role = ws.roles.find((r) => r.id === employee.roleId);
      const load = loads.find((l) => l.employeeId === employee.id);
      const percent = load?.minutesPercent ?? null;
      return {
        employeeId: employee.id,
        fullName: employee.fullName,
        roleName: role?.name ?? '—',
        color: employee.color,
        archived: Boolean(employee.archivedAt),
        minutesPercent: percent,
        overload: percent !== null && percent > 100,
      };
    })
    .sort((a, b) => a.fullName.localeCompare(b.fullName, 'ru'));
}
