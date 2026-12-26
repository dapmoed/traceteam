/** Daily meeting: two stages of one meeting, discussion marks and the second-stage filter (T27). */
import {
  isDateOnly,
  type Absence,
  AbsenceType,
  Atomic,
  Composite,
  Cycle,
  DateOnly,
  Employee,
  ID,
  Instant,
  Meeting as StoredMeeting,
  Note,
  Role,
  Task,
  Workspace,
} from '../domain/model';
import { localDateString } from '../platform/displayDate';
import {
  buildAgenda,
  analystIds,
  closedWithinMeeting,
  type Agenda,
  type AgendaBlock,
  type AgendaParent,
  type AgendaStandalone,
} from '../domain/agenda';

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
  /** Exact end of the previous meeting; the boundary for the closed works (review #17). */
  previousEnd?: Instant | null;
}

export interface EmployeeItemsOptions {
  hideDiscussed?: boolean;
}

/**
 * Indexes of the second stage (review #53): tasks by their current assignee,
 * atoms, latest cycles, parents, closure events and directories are collected
 * once instead of a linear search over all tasks for every employee.
 */
export interface MeetingIndex {
  atomicsByTask: Map<ID, Atomic>;
  cyclesById: Map<ID, Cycle>;
  latestCycleByTask: Map<ID, Cycle>;
  tasksById: Map<ID, Task>;
  compositesByTask: Map<ID, Composite>;
  employeesById: Map<ID, Employee>;
  tasksByEmployee: Map<ID, Task[]>;
  closureByTask: Map<ID, Instant>;
  absencesByEmployee: Map<ID, Absence[]>;
  rolesById: Map<ID, Role>;
  absenceTypesById: Map<ID, AbsenceType>;
}

export function buildMeetingIndex(ws: Workspace): MeetingIndex {
  const atomicsByTask = new Map<ID, Atomic>();
  for (const atomic of ws.atomics) {
    if (!atomicsByTask.has(atomic.taskId)) atomicsByTask.set(atomic.taskId, atomic);
  }
  const cyclesById = new Map<ID, Cycle>();
  const latestCycleByTask = new Map<ID, Cycle>();
  for (const cycle of ws.cycles) {
    if (!cyclesById.has(cycle.id)) cyclesById.set(cycle.id, cycle);
    const latest = latestCycleByTask.get(cycle.taskId);
    if (!latest || cycle.sequence > latest.sequence) latestCycleByTask.set(cycle.taskId, cycle);
  }
  const tasksById = new Map<ID, Task>();
  const tasksByEmployee = new Map<ID, Task[]>();
  for (const task of ws.tasks) {
    if (!tasksById.has(task.id)) tasksById.set(task.id, task);
    if (task.kind !== 'atomic' || task.trashGroupId) continue;
    if (!atomicsByTask.has(task.id)) continue;
    const employeeId = cycleOfTask(task.id, atomicsByTask, cyclesById, latestCycleByTask)?.employeeId;
    if (!employeeId) continue;
    const list = tasksByEmployee.get(employeeId);
    if (list) list.push(task);
    else tasksByEmployee.set(employeeId, [task]);
  }
  const closureByTask = new Map<ID, Instant>();
  for (const event of ws.events) {
    let taskId: ID | null = null;
    if (event.entityKind === 'atomic' && event.type === 'status_changed') {
      const after = event.after as { status?: string } | null;
      if (after?.status === 'closed') taskId = event.entityId;
    } else if (event.entityKind === 'cycle' && event.type === 'closed') {
      taskId = cyclesById.get(event.entityId)?.taskId ?? null;
    }
    if (!taskId) continue;
    const latest = closureByTask.get(taskId);
    if (latest === undefined || event.at > latest) closureByTask.set(taskId, event.at);
  }
  const compositesByTask = new Map<ID, Composite>();
  for (const composite of ws.composites) {
    if (!compositesByTask.has(composite.taskId)) compositesByTask.set(composite.taskId, composite);
  }
  const employeesById = new Map<ID, Employee>();
  for (const employee of ws.employees) {
    if (!employeesById.has(employee.id)) employeesById.set(employee.id, employee);
  }
  const rolesById = new Map<ID, Role>();
  for (const role of ws.roles) {
    if (!rolesById.has(role.id)) rolesById.set(role.id, role);
  }
  const absenceTypesById = new Map<ID, AbsenceType>();
  for (const type of ws.absenceTypes) {
    if (!absenceTypesById.has(type.id)) absenceTypesById.set(type.id, type);
  }
  const absencesByEmployee = new Map<ID, Absence[]>();
  for (const absence of ws.absences ?? []) {
    const list = absencesByEmployee.get(absence.employeeId);
    if (list) list.push(absence);
    else absencesByEmployee.set(absence.employeeId, [absence]);
  }
  return {
    atomicsByTask,
    cyclesById,
    latestCycleByTask,
    tasksById,
    compositesByTask,
    employeesById,
    tasksByEmployee,
    closureByTask,
    absencesByEmployee,
    rolesById,
    absenceTypesById,
  };
}

function cycleOfTask(
  taskId: ID,
  atomicsByTask: Map<ID, Atomic>,
  cyclesById: Map<ID, Cycle>,
  latestCycleByTask: Map<ID, Cycle>,
): Cycle | null {
  const atomic = atomicsByTask.get(taskId);
  if (!atomic) return null;
  if (atomic.latestCycleId) {
    const found = cyclesById.get(atomic.latestCycleId);
    if (found) return found;
  }
  return latestCycleByTask.get(taskId) ?? null;
}

function currentCycleFromIndex(index: MeetingIndex, taskId: ID): Cycle | null {
  const atomic = index.atomicsByTask.get(taskId);
  if (!atomic) return null;
  if (atomic.latestCycleId) {
    const found = index.cyclesById.get(atomic.latestCycleId);
    if (found) return found;
  }
  return index.latestCycleByTask.get(taskId) ?? null;
}

function boundsOfCycle(cycle: Cycle | null): { start: DateOnly | null; end: DateOnly | null } {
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
  return employeeItemsWithIndex(ws, meeting, employeeId, options, buildMeetingIndex(ws));
}

function employeeItemsWithIndex(
  ws: Workspace,
  meeting: Meeting,
  employeeId: ID,
  options: EmployeeItemsOptions,
  index: MeetingIndex,
): MeetingItem[] {
  const hideDiscussed = options.hideDiscussed ?? false;
  const discussed = new Set(meeting.discussed);
  const items: MeetingItem[] = [];
  const employeeName = index.employeesById.get(employeeId)?.fullName ?? null;
  for (const task of index.tasksByEmployee.get(employeeId) ?? []) {
    const atomic = index.atomicsByTask.get(task.id);
    if (!atomic) continue;
    const cycle = currentCycleFromIndex(index, task.id);
    if (cycle?.employeeId !== employeeId) continue;
    // The second stage applies the same closure interval as the first one (review #17).
    if (
      atomic.status === 'closed' &&
      !closedWithinMeeting(ws, task.id, meeting.date, meeting.previousEnd, {
        closedAt: index.closureByTask.get(task.id) ?? null,
        cycle,
      })
    ) {
      continue;
    }
    const parent = task.parentId ? (index.tasksById.get(task.parentId) ?? null) : null;
    const discussedParent = Boolean(parent && discussed.has(parent.id));
    const kind: MeetingItem['kind'] = parent ? 'child' : 'standalone';
    const composite = parent ? (index.compositesByTask.get(parent.id) ?? null) : null;
    const period = boundsOfCycle(cycle);
    const overdue = Boolean(composite?.deadline && composite.deadline < meeting.date && atomic.status !== 'closed');
    items.push({
      taskId: task.id,
      jiraKey: task.jiraKey,
      title: task.title,
      kind,
      status: atomic.status,
      employeeId,
      employeeName,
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
  const index = buildMeetingIndex(ws);
  const groups: EmployeeGroup[] = [];
  for (const employee of ws.employees) {
    if (employee.archivedAt) continue;
    const items = employeeItemsWithIndex(ws, meeting, employee.id, options, index);
    const absence = (index.absencesByEmployee.get(employee.id) ?? [])
      .filter((a) => a.end >= meeting.date)
      .sort((a, b) => a.start.localeCompare(b.start))[0];
    const isAbsent = Boolean(absence);
    if (items.length === 0 && !isAbsent) continue;
    const role = index.rolesById.get(employee.roleId);
    groups.push({
      employeeId: employee.id,
      employeeName: employee.fullName,
      roleName: role?.name ?? '—',
      absence: absence
        ? {
            typeName: index.absenceTypesById.get(absence.typeId)?.name ?? 'Отсутствие',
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

/** End of the last finished meeting: the boundary of the next meeting (review #17). */
export function lastMeetingEnd(ws: Workspace): Instant | null {
  let latest: Instant | null = null;
  for (const meeting of ws.meetings) {
    if (!meeting.endedAt) continue;
    if (latest === null || meeting.endedAt > latest) latest = meeting.endedAt;
  }
  return latest;
}

/** New meeting of the day; the agenda is built from the current workspace. */
export function buildMeeting(ws: Workspace, date: DateOnly, previousEnd?: Instant | null, id = 'meeting'): Meeting {
  return {
    id,
    date,
    agenda: buildAgenda(ws, date, previousEnd ?? null),
    discussed: [],
    notes: '',
    stage: 'analyst',
    previousEnd: previousEnd ?? null,
  };
}

/** Local calendar day of the meeting: the stored value or the local day of its start (R10). */
export function meetingDateOf(
  meeting: { date?: DateOnly | null; startedAt?: Instant | null } | null | undefined,
  fallback: DateOnly,
): DateOnly {
  const explicit = meeting?.date;
  if (typeof explicit === 'string' && isDateOnly(explicit)) return explicit;
  const startedAt = meeting?.startedAt;
  if (typeof startedAt === 'string' && startedAt) {
    const instant = new Date(startedAt);
    if (!Number.isNaN(instant.getTime())) return localDateString(instant);
    const prefix = startedAt.slice(0, 10);
    if (isDateOnly(prefix)) return prefix;
  }
  return fallback;
}

/** First-stage rows fixed at the meeting start, in the stored order. */
export function storedAgendaIds(ws: Workspace, meetingId: ID): ID[] {
  return ws.agendaItems
    .filter(
      (item) => item.meetingId === meetingId && item.stage === 1 && item.subjectKind === 'task',
    )
    .sort((a, b) => a.position - b.position)
    .map((item) => item.subjectId);
}

/**
 * Rebuild the first-stage agenda from the fresh workspace (review #19): the order
 * and the set of rows fixed at the start are preserved, the fields (deadline,
 * progress, title) are taken from the current data, rows that left the agenda
 * are skipped and new works are not added.
 */
export function refreshMeetingAgenda(ws: Workspace, meeting: Meeting): Meeting {
  const previousEnd = meeting.previousEnd ?? null;
  const fresh = buildAgenda(ws, meeting.date, previousEnd);
  // A stored meeting has a fixed agenda even when its composition is empty:
  // only a missing draft falls back to the fresh agenda (R09). Stored agenda
  // rows also prove that the meeting was already started.
  const order = storedAgendaIds(ws, meeting.id);
  const stored = ws.meetings.some((item) => item.id === meeting.id) || order.length > 0;
  const agenda = stored ? refreshAgendaOrder(ws, fresh, order, meeting.date) : fresh;
  return { ...meeting, agenda, previousEnd };
}

function refreshAgendaOrder(
  ws: Workspace,
  fresh: Agenda,
  order: ID[],
  date: DateOnly,
): Agenda {
  if (order.length === 0) return { today: date, blocks: [], count: 0 };
  const parents = new Map<ID, { leadId: ID | null; parent: AgendaParent }>();
  const standalone = new Map<ID, { leadId: ID | null; item: AgendaStandalone }>();
  for (const block of fresh.blocks) {
    for (const parent of block.parents) parents.set(parent.taskId, { leadId: block.leadId, parent });
    for (const item of block.standalone) standalone.set(item.taskId, { leadId: block.leadId, item });
  }
  const blocks = new Map<ID | null, AgendaBlock>();
  const blockOf = (leadId: ID | null): AgendaBlock => {
    const existing = blocks.get(leadId);
    if (existing) return existing;
    const source = fresh.blocks.find((block) => block.leadId === leadId);
    const employee = leadId ? ws.employees.find((e) => e.id === leadId) : null;
    const created: AgendaBlock = {
      leadId,
      leadName: source?.leadName ?? employee?.fullName ?? 'Без аналитика',
      parents: [],
      standalone: [],
    };
    blocks.set(leadId, created);
    return created;
  };
  for (const taskId of order) {
    const parentEntry = parents.get(taskId);
    if (parentEntry) {
      blockOf(parentEntry.leadId).parents.push(parentEntry.parent);
      continue;
    }
    const standaloneEntry = standalone.get(taskId);
    if (standaloneEntry) blockOf(standaloneEntry.leadId).standalone.push(standaloneEntry.item);
  }
  const freshOrder = new Map<ID | null, number>();
  fresh.blocks.forEach((block, index) => freshOrder.set(block.leadId, index));
  const ordered = [...blocks.values()].sort((a, b) => {
    if (a.leadId === null) return 1;
    if (b.leadId === null) return -1;
    const aIndex = freshOrder.get(a.leadId) ?? Number.MAX_SAFE_INTEGER;
    const bIndex = freshOrder.get(b.leadId) ?? Number.MAX_SAFE_INTEGER;
    if (aIndex !== bIndex) return aIndex - bIndex;
    return a.leadName.localeCompare(b.leadName, 'ru');
  });
  const count = ordered.reduce((sum, block) => sum + block.parents.length + block.standalone.length, 0);
  return { today: date, blocks: ordered, count };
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

/**
 * One unfinished meeting at a time (review #14, #16): a finished meeting has an
 * end time and an immutable snapshot, so it is never resumed as a draft.
 */
export function findUnfinishedMeeting(ws: Workspace): StoredMeeting | null {
  const drafts = ws.meetings.filter(
    (meeting) =>
      typeof meeting.id === 'string' &&
      !meeting.endedAt &&
      !meeting.finalSnapshotJson,
  );
  if (drafts.length === 0) return null;
  return [...drafts].sort((a, b) => String(b.startedAt).localeCompare(String(a.startedAt)))[0];
}

/**
 * The last finished meeting of the workspace. It is shown when the daily is
 * opened after a finished meeting: the next meeting starts only by the
 * explicit action of the user (F08).
 */
export function findLastFinishedMeeting(ws: Workspace): StoredMeeting | null {
  const finished = ws.meetings.filter(
    (meeting) =>
      typeof meeting.id === 'string' &&
      (Boolean(meeting.endedAt) || Boolean(meeting.finalSnapshotJson)),
  );
  if (finished.length === 0) return null;
  return [...finished].sort((a, b) => String(b.startedAt).localeCompare(String(a.startedAt)))[0];
}

/** The first-stage agenda rows fixed when the draft is opened. */
export function agendaSeeds(agenda: Agenda): Array<{ subjectKind: string; subjectId: ID }> {
  const seeds: Array<{ subjectKind: string; subjectId: ID }> = [];
  for (const block of agenda.blocks) {
    for (const parent of block.parents) seeds.push({ subjectKind: 'task', subjectId: parent.taskId });
    for (const item of block.standalone) seeds.push({ subjectKind: 'task', subjectId: item.taskId });
  }
  return seeds;
}

/** Discussion marks of the first stage stored for the meeting. */
export function discussedIds(ws: Workspace, meetingId: ID): ID[] {
  return ws.agendaItems
    .filter(
      (item) =>
        item.meetingId === meetingId &&
        item.stage === 1 &&
        Boolean(item.discussedAt),
    )
    .sort((a, b) => a.position - b.position)
    .map((item) => item.subjectId);
}

/** The common note of the meeting with its stable id. */
export function meetingNoteOf(ws: Workspace, meetingId: ID): Note | null {
  const notes = ws.notes
    .filter(
      (note) =>
        note.scope === 'meeting' &&
        (note.meetingId === meetingId || note.subjectId === meetingId),
    )
    .sort((a, b) => {
      if (a.updatedAt !== b.updatedAt) return a.updatedAt < b.updatedAt ? -1 : 1;
      if (a.createdAt !== b.createdAt) return a.createdAt < b.createdAt ? -1 : 1;
      return a.id.localeCompare(b.id);
    });
  return notes[notes.length - 1] ?? null;
}
