/**
 * Synthetic three-year history for the performance stand (review #50, #53).
 * Dev/test only: the workspace keeps the active tasks and adds closed work,
 * their cycles, frozen days and events, plus weekly finished meetings with
 * their snapshots. Deterministic, no external data.
 */
import type {
  Atomic,
  BaselinePeriod,
  Cycle,
  DateOnly,
  FrozenDay,
  Meeting,
  Period,
  Task,
  TaskEvent,
  Workspace,
} from '../domain/model';

function isoDay(date: Date): DateOnly {
  return date.toISOString().slice(0, 10);
}

function addUtcDays(date: Date, days: number): Date {
  return new Date(date.getTime() + days * 86_400_000);
}

function workingDay(date: Date): Date {
  let current = date;
  while (current.getUTCDay() === 0 || current.getUTCDay() === 6) {
    current = addUtcDays(current, 1);
  }
  return current;
}

function pad(value: number, length = 2): string {
  return String(value).padStart(length, '0');
}

/** Add `years` years of closed tasks, cycles, events and meetings to a workspace. */
export function withSyntheticHistory(ws: Workspace, years = 3): Workspace {
  const tasks: Task[] = [...ws.tasks];
  const atomics: Atomic[] = [...ws.atomics];
  const cycles: Cycle[] = [...ws.cycles];
  const baselinePeriods: BaselinePeriod[] = [...ws.baselinePeriods];
  const frozenDays: FrozenDay[] = [...ws.frozenDays];
  const events: TaskEvent[] = [...ws.events];
  const meetings: Meeting[] = [...ws.meetings];

  const employees = ws.employees.filter((e) => !e.archivedAt);
  const workTypes = ws.workTypes.filter((w) => !w.archivedAt);
  if (employees.length === 0 || workTypes.length === 0) return ws;

  let eventSeq = 1;
  let rev = Math.max(ws.rev, 1000);
  const pushEvent = (
    entityKind: string,
    entityId: string,
    type: string,
    day: DateOnly,
    before: unknown | null,
    after: unknown | null,
  ) => {
    rev += 1;
    events.push({
      id: `hist-event-${pad(eventSeq, 6)}`,
      operationId: `hist-op-${pad(eventSeq, 6)}`,
      rev,
      ordinal: 1,
      at: `${day}T08:30:00.000Z`,
      day,
      entityKind,
      entityId,
      type,
      before,
      after,
      meetingId: null,
      comment: null,
    });
    eventSeq += 1;
  };

  const firstYear = 2025 - years + 1;
  for (let y = 0; y < years; y += 1) {
    const year = firstYear + y;
    for (let i = 0; i < 100; i += 1) {
      const number = `${year}${pad(i + 1, 3)}`;
      const taskId = `hist-task-${number}`;
      const cycleId = `hist-cycle-${number}`;
      const employee = employees[i % employees.length];
      const workType = workTypes[i % workTypes.length];
      const startDate = workingDay(addUtcDays(new Date(Date.UTC(year, 0, 10)), i * 3));
      const endDate = addUtcDays(startDate, 2);
      const closedDate = addUtcDays(startDate, 4);
      const start = isoDay(startDate);
      const end = isoDay(endDate);
      const closedOn = isoDay(closedDate);
      const periods: Period[] = [
        { id: `hist-period-${number}`, start, end, workDays: 3, gapBefore: 0 },
      ];
      tasks.push({
        id: taskId,
        kind: 'atomic',
        parentId: null,
        title: `Историческая работа ${year} №${i + 1}`,
        description: `Синтетическая история для замера, цикл ${number}.`,
        jiraKey: `H-${number}`,
        position: 1000 + y * 100 + i,
        createdAt: `${year}-01-01T09:00:00.000Z`,
        trashGroupId: null,
      });
      atomics.push({
        taskId,
        workTypeId: workType.id,
        status: 'closed',
        firstStartedOn: start,
        firstPlan: periods.map((p) => ({ ...p })),
        latestCycleId: cycleId,
      });
      cycles.push({
        id: cycleId,
        taskId,
        sequence: 1,
        employeeId: employee.id,
        estimateMin: 1440,
        requestedDays: null,
        periods,
        openedOn: start,
        closedOn,
        frozenAllocation: null,
      });
      baselinePeriods.push({
        taskId,
        employeeId: employee.id,
        start,
        end,
        workDays: 3,
        gapBefore: 0,
      });
      for (let d = 0; d < 3; d += 1) {
        frozenDays.push({
          cycleId,
          day: isoDay(addUtcDays(startDate, d)),
          employeeId: employee.id,
          minutes: 480,
          overflowMin: 0,
          estimatedByDuration: false,
        });
      }
      pushEvent('task', taskId, 'created', `${year}-01-01`, null, {
        title: `Историческая работа ${year} №${i + 1}`,
        jiraKey: `H-${number}`,
      });
      pushEvent('atomic', taskId, 'status_changed', closedOn, { status: 'active' }, { status: 'closed' });
    }

    // Weekly finished meetings with their snapshots: the payload of the read
    // grows with the stored history of the meetings.
    for (let week = 0; week < 52; week += 1) {
      const date = isoDay(workingDay(addUtcDays(new Date(Date.UTC(year, 0, 2)), week * 7)));
      const id = `hist-meeting-${year}-${pad(week + 1)}`;
      const snapshot = {
        id,
        date,
        finishedAt: `${date}T17:00:00.000Z`,
        participants: employees.map((e) => ({
          employeeId: e.id,
          fullName: e.fullName,
          roleName: ws.roles.find((r) => r.id === e.roleId)?.name ?? '—',
        })),
        absences: [],
        stages: { analyst: [], employee: [] },
        decisions: Array.from({ length: 20 }, (_, n) => ({
          taskId: `hist-task-${year}${pad(n + 1, 3)}`,
          key: `H-${year}${pad(n + 1, 3)}`,
          title: `Историческая работа ${year} №${n + 1}`,
          kind: 'standalone',
          discussed: n % 2 === 0,
        })),
        comments: [
          {
            scope: 'meeting',
            subjectId: id,
            body: `Итоги встречи ${date}: согласовали планы на следующую неделю.`,
            createdAt: `${date}T17:00:00.000Z`,
          },
        ],
        changes: [],
        statistics: {
          parents: 0,
          closedChildren: 0,
          totalChildren: 0,
          percent: 0,
          discussed: 10,
          employees: employees.length,
        },
      };
      meetings.push({
        id,
        startedAt: `${date}T09:00:00.000Z`,
        endedAt: `${date}T17:00:00.000Z`,
        previousEnd: null,
        stage: 2,
        cursorId: null,
        notes: `Краткие итоги встречи ${date}`,
        finalSnapshotJson: JSON.stringify(snapshot),
      });
    }
  }

  return {
    ...ws,
    rev,
    tasks,
    atomics,
    cycles,
    baselinePeriods,
    frozenDays,
    events,
    meetings,
  };
}
