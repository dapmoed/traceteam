/**
 * Obligations to the customer: the compliance with the Agreed deadline
 * (T30; docs/design/analytics.md, §8.3, C5.5).
 *
 * Only composite parents take part in the statistics of the deadlines:
 * standalone atomic tasks and subtasks are excluded from both denominators.
 * The actual completion date of the last child never rewrites the agreed
 * deadline — the renegotiations are stored separately.
 */
import type { DateOnly, ID, Workspace } from './model.ts';
import { effectiveCalendar } from './calendar.ts';
import { deadlineResult, effectiveClose } from './deadlines.ts';
import { atomicOf, childrenTasks, compositeMatches, currentCycleOf, type ReportFilter } from './reportFilter.ts';

export interface DeadlineDetail {
  taskId: ID;
  key: string | null;
  title: string;
  leadAnalystId: ID | null;
  /** The parent is closed at the moment of the report. */
  closed: boolean;
  /** Actual completion date with the manual correction applied. */
  effectiveClose: DateOnly | null;
  initialDeadline: DateOnly;
  deadline: DateOnly;
  /** Deadline that was in force at the moment of closing. */
  deadlineAtClose: DateOnly | null;
  metCurrent: boolean | null;
  metInitial: boolean | null;
  /** Reporting month of the effective completion date. */
  reportMonth: string | null;
  /** Renegotiations of the deadline of the parent. */
  changes: number;
  /** Shift of the deadline against the initial one in working days with a sign. */
  shiftWorkdays: number | null;
  /** The parent is open and its current deadline is earlier than the control day. */
  overdue: boolean;
  /** The parent is open and its deadline is inside the risk horizon. */
  atRisk: boolean;
}

export interface DeadlineReport {
  /** Closed parents of the period. */
  closedCount: number;
  /** Closed parents completed not later than the deadline in force. */
  onTimeCurrent: number;
  /** Closed parents completed not later than the initial deadline. */
  onTimeInitial: number;
  /** Renegotiations of the deadline inside the selection. */
  changes: number;
  /** Mean shift of the deadline in working days with a sign; null without changes. */
  meanShiftWorkdays: number | null;
  /** Open parents with an expired deadline. */
  overdue: number;
  /** Open parents close to their deadline. */
  atRisk: number;
  details: DeadlineDetail[];
}

/** Risk horizon of the report: the days before the deadline. */
const RISK_HORIZON_DAYS = 7;

function addDays(day: DateOnly, days: number): DateOnly {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

/** Whether the day is a working day of the team calendar. */
function isWorkingDay(cal: ReturnType<typeof effectiveCalendar>, day: DateOnly): boolean {
  const override = cal.overrides?.[day];
  if (override) return override.minutes > 0 && override.kind !== 'weekend';
  const imported = cal.imports?.[day];
  if (imported) return imported.minutes > 0 && imported.kind !== 'weekend';
  const weekday = (new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7;
  return (cal.weeklyMinutes[weekday] ?? 0) > 0;
}

/**
 * Shift of the deadline in working days with a sign. Only the team calendar
 * is used: the absence of one employee does not shift the whole team.
 */
export function shiftInWorkdays(ws: Workspace, from: DateOnly, to: DateOnly): number {
  if (from === to) return 0;
  const cal = effectiveCalendar(ws);
  const sign: 1 | -1 = to > from ? 1 : -1;
  let count = 0;
  let cursor = from;
  let guard = 0;
  while (cursor !== to && guard < 4000) {
    const next = addDays(cursor, sign);
    if (isWorkingDay(cal, next)) count += 1;
    cursor = next;
    guard += 1;
  }
  return sign * count;
}

/**
 * Deadline report of the selection: only composite parents take part. The
 * closed parents are counted by their effective completion date with the
 * manual correction applied, not by the days of the event graph.
 */
export function deadlineReport(ws: Workspace, filter: ReportFilter): DeadlineReport {
  const details: DeadlineDetail[] = [];
  const control = ws.asOfDay;
  const horizon = addDays(control, RISK_HORIZON_DAYS);

  let changes = 0;
  let shiftSum = 0;
  let shiftCount = 0;

  for (const task of ws.tasks) {
    if (task.trashGroupId || task.kind !== 'composite') continue;
    if (!compositeMatches(ws, filter, task.id)) continue;
    const composite = ws.composites.find((c) => c.taskId === task.id);
    if (!composite) continue;

    const result = deadlineResult(composite);
    const closed = result.closed;

    // The actual completion date of the last child never rewrites the agreed
    // deadline: it only defines the month and the fact of the completion.
    const corrected = effectiveClose(composite);
    const lastChildClose = closed ? lastChildCloseDay(ws, task.id) : null;
    const reportClose = corrected ?? lastChildClose;

    // A closed parent belongs to the period of its effective completion date.
    const inPeriod = reportClose !== null && reportClose >= filter.from && reportClose <= filter.to;
    if (closed && !inPeriod) continue;

    const metCurrent = closed && reportClose !== null ? reportClose <= (result.deadlineAtClose as DateOnly) : null;
    const metInitial = closed && reportClose !== null ? reportClose <= composite.initialDeadline : null;

    const taskChanges = ws.deadlineChanges.filter((c) => c.taskId === task.id);
    changes += taskChanges.length;
    for (const change of taskChanges) {
      shiftSum += shiftInWorkdays(ws, change.oldDay, change.newDay);
      shiftCount += 1;
    }

    const overdue = !closed && composite.deadline < control;
    const atRisk = !closed && composite.deadline >= control && composite.deadline <= horizon;

    details.push({
      taskId: task.id,
      key: task.jiraKey,
      title: task.title,
      leadAnalystId: composite.leadAnalystId,
      closed,
      effectiveClose: reportClose,
      initialDeadline: composite.initialDeadline,
      deadline: composite.deadline,
      deadlineAtClose: result.deadlineAtClose,
      metCurrent,
      metInitial,
      reportMonth: reportClose ? reportClose.slice(0, 7) : null,
      changes: taskChanges.length,
      shiftWorkdays: taskChanges.length > 0 ? shiftInWorkdays(ws, composite.initialDeadline, composite.deadline) : null,
      overdue,
      atRisk,
    });
  }

  const closedDetails = details.filter((d) => d.closed);
  return {
    closedCount: closedDetails.length,
    onTimeCurrent: closedDetails.filter((d) => d.metCurrent === true).length,
    onTimeInitial: closedDetails.filter((d) => d.metInitial === true).length,
    changes,
    meanShiftWorkdays: shiftCount > 0 ? Math.round((shiftSum / shiftCount) * 10) / 10 : null,
    overdue: details.filter((d) => d.overdue).length,
    atRisk: details.filter((d) => d.atRisk).length,
    details,
  };
}

/** Closing day of the last closed child of the parent. */
function lastChildCloseDay(ws: Workspace, parentId: ID): DateOnly | null {
  let last: DateOnly | null = null;
  for (const child of childrenTasks(ws, parentId)) {
    const atomic = atomicOf(ws, child.id);
    if (!atomic || atomic.status !== 'closed') continue;
    const cycle = currentCycleOf(ws, child.id);
    const day = cycle?.closedOn ?? null;
    if (day && (last === null || day > last)) last = day;
  }
  return last;
}
