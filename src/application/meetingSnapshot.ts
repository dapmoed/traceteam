/** Immutable snapshot of a finished daily meeting (T28). */
import type { Context, DateOnly, ID, Instant, Workspace } from '../domain/model';
import { formatRu } from '../domain/model';
import { buildAgenda } from '../domain/agenda';
import { employeeGroups, meetingDateOf, refreshMeetingAgenda, type Meeting } from './meeting';

export interface SnapshotTask {
  taskId: ID;
  key: string | null;
  title: string;
  status: string;
  employeeName: string | null;
  start: DateOnly | null;
  end: DateOnly | null;
  deadline: DateOnly | null;
  percent: number;
}

export interface SnapshotParent extends SnapshotTask {
  leadName: string;
  children: SnapshotTask[];
  closedChildren: number;
  totalChildren: number;
}

export interface SnapshotBlock {
  leadName: string;
  parents: SnapshotParent[];
  standalone: SnapshotTask[];
}

export interface SnapshotEmployee {
  employeeId: ID;
  fullName: string;
  roleName: string;
  absence: string | null;
  items: SnapshotTask[];
}

export interface SnapshotComment {
  scope: string;
  subjectId: ID;
  body: string;
  createdAt: Instant;
}

export interface SnapshotChange {
  entityKind: string;
  entityId: ID;
  type: string;
  at: Instant;
  comment: string | null;
}

export interface MeetingSnapshot {
  id: ID;
  date: DateOnly;
  finishedAt: Instant;
  participants: Array<{ employeeId: ID; fullName: string; roleName: string }>;
  absences: Array<{ employeeId: ID; fullName: string; typeName: string; start: DateOnly; end: DateOnly }>;
  stages: {
    analyst: SnapshotBlock[];
    employee: SnapshotEmployee[];
  };
  decisions: Array<{ taskId: ID; key: string | null; title: string; kind: string; discussed: boolean }>;
  comments: SnapshotComment[];
  changes: SnapshotChange[];
  statistics: {
    parents: number;
    closedChildren: number;
    totalChildren: number;
    percent: number;
    discussed: number;
    employees: number;
  };
}

export interface FinalizeInput {
  /** Task ids marked as discussed in the first stage. */
  discussed?: ID[];
  /** Common notes of the meeting. */
  notes?: string;
  /** Start of the meeting interval: kept for compatibility; changes are selected by meetingId. */
  startedAt?: Instant;
  /** End of the previous meeting: the boundary of the closed works (review #17). */
  previousEnd?: Instant | null;
  /** Local calendar day fixed at the meeting start (R10). */
  date?: DateOnly;
}

function statusLabel(status: string): string {
  const map: Record<string, string> = {
    open: 'Открыта',
    active: 'В работе',
    paused: 'На паузе',
    closed: 'Закрыта',
  };
  return map[status] ?? status;
}

/**
 * Build the final snapshot of the meeting. The snapshot is a copy: later changes of the
 * workspace do not change it. Private notes are not included.
 */
export function finalizeMeeting(
  ws: Workspace,
  id: ID,
  ctx: Context,
  input: FinalizeInput = {},
): MeetingSnapshot {
  const stored = ws.meetings.find((m) => m.id === id);
  const date = stored
    ? meetingDateOf(stored, input.date ?? ctx.today)
    : (input.date ?? ctx.today);
  const previousEnd = input.previousEnd !== undefined ? input.previousEnd : (stored?.previousEnd ?? null);
  const discussed = new Set(input.discussed ?? []);
  const base: Meeting = {
    id,
    date,
    agenda: buildAgenda(ws, date, previousEnd),
    discussed: [...discussed],
    notes: input.notes ?? '',
    stage: 'employee',
    previousEnd,
  };
  const meeting = refreshMeetingAgenda(ws, base);
  const agenda = meeting.agenda;
  const groups = employeeGroups(ws, meeting, { hideDiscussed: false });

  const analystStage: SnapshotBlock[] = agenda.blocks.map((block) => ({
    leadName: block.leadName,
    parents: block.parents.map((parent) => ({
      taskId: parent.taskId,
      key: parent.jiraKey,
      title: parent.title,
      status: statusLabel(parent.status),
      employeeName: null,
      start: null,
      end: null,
      deadline: parent.deadline,
      percent: parent.percent,
      leadName: block.leadName,
      closedChildren: parent.closedCount,
      totalChildren: parent.totalCount,
      children: parent.children.map((child) => ({
        taskId: child.taskId,
        key: child.jiraKey,
        title: child.title,
        status: statusLabel(child.status),
        employeeName: child.employeeName,
        start: child.start,
        end: child.end,
        deadline: null,
        percent: 0,
      })),
    })),
    standalone: block.standalone.map((task) => ({
      taskId: task.taskId,
      key: task.jiraKey,
      title: task.title,
      status: statusLabel(task.status),
      employeeName: task.employeeName,
      start: task.start,
      end: task.end,
      deadline: null,
      percent: 0,
    })),
  }));

  const employeeStage: SnapshotEmployee[] = groups.map((group) => ({
    employeeId: group.employeeId,
    fullName: group.employeeName,
    roleName: group.roleName,
    absence: group.absence
      ? `${group.absence.typeName} ${formatRu(group.absence.start)} — ${formatRu(group.absence.end)}`
      : null,
    items: group.items.map((item) => ({
      taskId: item.taskId,
      key: item.jiraKey,
      title: item.title,
      status: statusLabel(item.status),
      employeeName: item.employeeName,
      start: item.start,
      end: item.end,
      deadline: item.deadline,
      percent: 0,
    })),
  }));

  // Only the comments of this meeting: common notes of the meeting and task
  // comments written during it; private notes and old task comments stay out (review #18).
  const comments: SnapshotComment[] = ws.notes
    .filter((note) => note.scope !== 'employee_private')
    .filter((note) => {
      if (note.meetingId === id) return true;
      // Legacy common notes without a meetingId belong to the meeting named by subjectId.
      return note.scope === 'meeting' && note.meetingId === null && note.subjectId === id;
    })
    .map((note) => ({
      scope: note.scope,
      subjectId: note.subjectId,
      body: note.body,
      createdAt: note.createdAt,
    }));

  // Changes are attributed strictly by meetingId; no time or empty-id fallback (review #18).
  const changes: SnapshotChange[] = ws.events
    .filter((event) => event.meetingId === id)
    .map((event) => ({
      entityKind: event.entityKind,
      entityId: event.entityId,
      type: event.type,
      at: event.at,
      comment: event.comment ?? null,
    }));

  const closedChildren = analystStage.reduce((sum, block) => sum + block.parents.reduce((s, p) => s + p.closedChildren, 0), 0);
  const totalChildren = analystStage.reduce((sum, block) => sum + block.parents.reduce((s, p) => s + p.totalChildren, 0), 0);

  return {
    id,
    date,
    finishedAt: ctx.now,
    participants: employeeStage.map((g) => ({
      employeeId: g.employeeId,
      fullName: g.fullName,
      roleName: g.roleName,
    })),
    absences: (ws.absences ?? [])
      .filter((a) => a.end >= date && a.start <= date)
      .map((a) => ({
        employeeId: a.employeeId,
        fullName: ws.employees.find((e) => e.id === a.employeeId)?.fullName ?? '',
        typeName: ws.absenceTypes.find((t) => t.id === a.typeId)?.name ?? 'Отсутствие',
        start: a.start,
        end: a.end,
      })),
    stages: { analyst: analystStage, employee: employeeStage },
    decisions: [
      ...analystStage.flatMap((block) =>
        block.parents.map((parent) => ({
          taskId: parent.taskId,
          key: parent.key,
          title: parent.title,
          kind: 'parent',
          discussed: discussed.has(parent.taskId),
        })),
      ),
      ...analystStage.flatMap((block) =>
        block.standalone.map((task) => ({
          taskId: task.taskId,
          key: task.key,
          title: task.title,
          kind: 'standalone',
          discussed: discussed.has(task.taskId),
        })),
      ),
    ],
    comments,
    changes,
    statistics: {
      parents: analystStage.reduce((sum, block) => sum + block.parents.length, 0),
      closedChildren,
      totalChildren,
      percent: totalChildren > 0 ? Math.round((closedChildren / totalChildren) * 100) : 0,
      discussed: discussed.size,
      employees: employeeStage.length,
    },
  };
}
