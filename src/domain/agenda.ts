/** Daily agenda: composite tasks of the lead analysts and their standalone work (T27). */
import type { Cycle, DateOnly, ID, Instant, Workspace } from './model';
import { formatRu } from './model';

export interface AgendaChild {
  taskId: ID;
  jiraKey: string | null;
  title: string;
  status: string;
  employeeId: ID | null;
  employeeName: string | null;
  start: DateOnly | null;
  end: DateOnly | null;
  closed: boolean;
}

export interface AgendaParent {
  taskId: ID;
  jiraKey: string | null;
  title: string;
  status: string;
  leadAnalystId: ID | null;
  deadline: DateOnly | null;
  initialDeadline: DateOnly | null;
  children: AgendaChild[];
  /** The agreed deadline is earlier than today and the parent is not closed. */
  overdue: boolean;
  closedCount: number;
  totalCount: number;
  percent: number;
}

export interface AgendaStandalone {
  taskId: ID;
  jiraKey: string | null;
  title: string;
  status: string;
  employeeId: ID | null;
  employeeName: string | null;
  start: DateOnly | null;
  end: DateOnly | null;
  closed: boolean;
}

export interface AgendaBlock {
  /** null for the group without a lead analyst. */
  leadId: ID | null;
  leadName: string;
  parents: AgendaParent[];
  standalone: AgendaStandalone[];
}

export interface Agenda {
  today: DateOnly;
  blocks: AgendaBlock[];
  /** Number of top-level items of the first stage. */
  count: number;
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

function periodBounds(ws: Workspace, taskId: ID): { start: DateOnly | null; end: DateOnly | null } {
  const cycle = currentCycle(ws, taskId);
  if (!cycle || cycle.periods.length === 0) return { start: null, end: null };
  const periods = [...cycle.periods].sort((a, b) => (a.start < b.start ? -1 : 1));
  return { start: periods[0].start, end: periods[periods.length - 1].end };
}

/**
 * Stable ids of the analyst role (seed of the application and synthetic workspaces).
 * The role is recognised by id, so renaming it (for example to BA) does not change
 * which employees are the lead analysts (review #19).
 */
export const ANALYST_ROLE_IDS: ID[] = [
  '11111111-1111-4111-8111-000000000002',
  '00000000-0000-4000-8000-000000000002',
];

function analystRoleIds(ws: Workspace): Set<ID> {
  const known = new Set(
    ANALYST_ROLE_IDS.filter((id) => ws.roles.some((role) => role.id === id && !role.archivedAt)),
  );
  if (known.size > 0) return known;
  // Legacy workspaces without the canonical role ids: fall back to the role name.
  for (const role of ws.roles) {
    if (!role.archivedAt && /аналит/i.test(role.name)) known.add(role.id);
  }
  return known;
}

/** Lead analysts are the employees whose role is the analyst role of the workspace. */
export function analystIds(ws: Workspace): ID[] {
  const roles = analystRoleIds(ws);
  return ws.employees
    .filter((employee) => !employee.archivedAt && roles.has(employee.roleId))
    .map((employee) => employee.id);
}

/** Start of the local calendar day as a UTC instant. */
export function localDayStart(day: DateOnly): Instant {
  const date = new Date(`${day}T00:00:00`);
  if (Number.isNaN(date.getTime())) return `${day}T00:00:00.000Z`;
  return date.toISOString();
}

function localDayOf(instant: Instant): DateOnly {
  const date = new Date(instant);
  if (Number.isNaN(date.getTime())) return instant.slice(0, 10);
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${date.getFullYear()}-${month}-${day}`;
}

/**
 * Cut-off of the meeting (review #17): the exact end of the previous meeting,
 * or the local start of the day for the first meeting.
 */
export function meetingCutoff(today: DateOnly, previousEnd?: Instant | null): Instant {
  return previousEnd ?? localDayStart(today);
}

/** Moment of the closure event of an atomic task, if the workspace has one. */
export function closureInstant(ws: Workspace, taskId: ID): Instant | null {
  let latest: Instant | null = null;
  for (const event of ws.events) {
    let matches = false;
    if (event.entityKind === 'atomic' && event.entityId === taskId && event.type === 'status_changed') {
      const after = event.after as { status?: string } | null;
      matches = after?.status === 'closed';
    } else if (event.entityKind === 'cycle' && event.type === 'closed') {
      matches = ws.cycles.some((cycle) => cycle.id === event.entityId && cycle.taskId === taskId);
    }
    if (matches && (latest === null || event.at > latest)) latest = event.at;
  }
  return latest;
}

/** Precomputed closure data of one task (review #53: shared index for the meeting). */
export interface ClosureLookup {
  closedAt: Instant | null;
  cycle: Cycle | null;
}

/**
 * A closed work belongs to the meeting when it was closed at the previous meeting
 * end (inclusive) or after it; without a previous meeting the boundary is the
 * local start of the day. Closure is selected by the event time, not by the day.
 */
export function closedWithinMeeting(
  ws: Workspace,
  taskId: ID,
  today: DateOnly,
  previousEnd?: Instant | null,
  lookup?: ClosureLookup,
): boolean {
  const cutoff = meetingCutoff(today, previousEnd);
  const closedAt = lookup ? lookup.closedAt : closureInstant(ws, taskId);
  if (closedAt) return closedAt >= cutoff;
  // Fallback for workspaces without closure events: compare the closed day.
  const cycle = lookup ? lookup.cycle : currentCycle(ws, taskId);
  if (!cycle?.closedOn) return false;
  return cycle.closedOn >= localDayOf(cutoff);
}

/**
 * Agenda of the first stage: every unclosed composite task outside the trash,
 * grouped by the lead analyst, then the standalone work of the analyst.
 */
export function buildAgenda(ws: Workspace, today: DateOnly, previousEnd?: Instant | null): Agenda {
  const analysts = new Set(analystIds(ws));
  const blocks = new Map<ID | null, AgendaBlock>();
  const blockOf = (leadId: ID | null): AgendaBlock => {
    const key = leadId;
    let block = blocks.get(key);
    if (!block) {
      const employee = leadId ? ws.employees.find((e) => e.id === leadId) : null;
      block = { leadId, leadName: employee?.fullName ?? 'Без аналитика', parents: [], standalone: [] };
      blocks.set(key, block);
    }
    return block;
  };

  const composites = ws.tasks
    .filter((t) => t.kind === 'composite' && !t.trashGroupId)
    .sort((a, b) => a.position - b.position || a.title.localeCompare(b.title, 'ru'));

  for (const task of composites) {
    const composite = ws.composites.find((c) => c.taskId === task.id);
    const leadId = composite?.leadAnalystId ?? null;
    const children = ws.tasks
      .filter((t) => t.parentId === task.id && !t.trashGroupId)
      .sort((a, b) => a.position - b.position || a.title.localeCompare(b.title, 'ru'))
      .map((child): AgendaChild => {
        const atomic = ws.atomics.find((a) => a.taskId === child.id);
        const cycle = currentCycle(ws, child.id);
        const bounds = periodBounds(ws, child.id);
        const employee = cycle?.employeeId ? ws.employees.find((e) => e.id === cycle.employeeId) : null;
        return {
          taskId: child.id,
          jiraKey: child.jiraKey,
          title: child.title,
          status: atomic?.status ?? 'open',
          employeeId: employee?.id ?? null,
          employeeName: employee?.fullName ?? null,
          start: bounds.start,
          end: bounds.end,
          closed: atomic?.status === 'closed',
        };
      });
    const closedCount = children.filter((c) => c.closed).length;
    const totalCount = children.length;
    const parent: AgendaParent = {
      taskId: task.id,
      jiraKey: task.jiraKey,
      title: task.title,
      status: closedCount > 0 && closedCount === totalCount ? 'closed' : 'open',
      leadAnalystId: leadId,
      deadline: composite?.deadline ?? null,
      initialDeadline: composite?.initialDeadline ?? null,
      children,
      overdue:
        composite?.deadline !== null &&
        composite?.deadline !== undefined &&
        composite.deadline < today &&
        !(totalCount > 0 && closedCount === totalCount),
      closedCount,
      totalCount,
      percent: totalCount > 0 ? Math.round((closedCount / totalCount) * 100) : 0,
    };
    // Closed parents do not take part in the agenda.
    if (parent.status === 'closed') continue;
    blockOf(leadId).parents.push(parent);
  }

  // Standalone work of the analysts: unclosed tasks and the ones closed since the meeting cut-off.
  const standaloneByEmployee = new Map<ID, AgendaStandalone[]>();
  for (const task of ws.tasks) {
    if (task.kind !== 'atomic' || task.parentId || task.trashGroupId) continue;
    const atomic = ws.atomics.find((a) => a.taskId === task.id);
    if (!atomic) continue;
    const cycle = currentCycle(ws, task.id);
    const employeeId = cycle?.employeeId ?? null;
    if (!employeeId || !analysts.has(employeeId)) continue;
    const closed = atomic.status === 'closed';
    if (closed && !closedWithinMeeting(ws, task.id, today, previousEnd)) continue;
    const bounds = periodBounds(ws, task.id);
    const employee = ws.employees.find((e) => e.id === employeeId);
    const item: AgendaStandalone = {
      taskId: task.id,
      jiraKey: task.jiraKey,
      title: task.title,
      status: atomic.status,
      employeeId,
      employeeName: employee?.fullName ?? null,
      start: bounds.start,
      end: bounds.end,
      closed,
    };
    const list = standaloneByEmployee.get(employeeId) ?? [];
    list.push(item);
    standaloneByEmployee.set(employeeId, list);
  }

  for (const [employeeId, items] of standaloneByEmployee) {
    if (items.length === 0) continue;
    const block = blockOf(employeeId);
    block.standalone = items.sort((a, b) => a.title.localeCompare(b.title, 'ru'));
  }

  // The group without a lead analyst goes last, the other blocks keep the order of the leads.
  const ordered = [...blocks.values()].sort((a, b) => {
    if (a.leadId === null) return 1;
    if (b.leadId === null) return -1;
    return a.leadName.localeCompare(b.leadName, 'ru');
  });
  const count = ordered.reduce((sum, block) => sum + block.parents.length + block.standalone.length, 0);
  return { today, blocks: ordered, count };
}

/** Short label of a deadline for the agenda rows. */
export function deadlineText(day: DateOnly | null): string {
  return day ? formatRu(day) : '—';
}
