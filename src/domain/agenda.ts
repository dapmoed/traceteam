/** Daily agenda: composite tasks of the lead analysts and their standalone work (T27). */
import type { DateOnly, ID, Workspace } from './model';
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

/** Lead analysts are the employees whose role is the analyst role of the workspace. */
export function analystIds(ws: Workspace): ID[] {
  const analysts = ws.employees.filter((e) => {
    if (e.archivedAt) return false;
    const role = ws.roles.find((r) => r.id === e.roleId);
    return role ? /аналит/i.test(role.name) : false;
  });
  return analysts.map((e) => e.id);
}

/**
 * Agenda of the first stage: every unclosed composite task outside the trash,
 * grouped by the lead analyst, then the standalone work of the analyst.
 */
export function buildAgenda(ws: Workspace, today: DateOnly, previousEnd?: DateOnly | null): Agenda {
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

  // Standalone work of the analysts: unclosed tasks and the ones closed after the previous meeting.
  const standaloneByEmployee = new Map<ID, AgendaStandalone[]>();
  for (const task of ws.tasks) {
    if (task.kind !== 'atomic' || task.parentId || task.trashGroupId) continue;
    const atomic = ws.atomics.find((a) => a.taskId === task.id);
    if (!atomic) continue;
    const cycle = currentCycle(ws, task.id);
    const employeeId = cycle?.employeeId ?? null;
    if (!employeeId || !analysts.has(employeeId)) continue;
    const closed = atomic.status === 'closed';
    if (closed && previousEnd) {
      const closedOn = cycle?.closedOn ?? null;
      if (!closedOn || closedOn <= previousEnd) continue;
    }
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
