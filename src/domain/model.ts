/** Domain model — C2. Pure types; no DOM, React, SQL, network or clocks. */
import { Temporal } from '@js-temporal/polyfill';

export type ID = string;
export type DateOnly = string; // valid YYYY-MM-DD
export type Instant = string; // UTC ISO 8601

export interface Context {
  now: Instant;
  today: DateOnly;
  operationId: ID;
  meetingId: ID | null;
  newIds: ID[];
}

export interface Range {
  start: DateOnly;
  end: DateOnly;
}

export interface Period {
  id: ID;
  start: DateOnly;
  end: DateOnly;
  workDays: number;
  gapBefore: number;
}

export type TaskKind = 'atomic' | 'composite';
export type AtomicStatus = 'open' | 'active' | 'paused' | 'closed';

export interface Task {
  id: ID;
  kind: TaskKind;
  parentId: ID | null;
  title: string;
  description: string | null;
  jiraKey: string | null;
  position: number;
  createdAt: Instant;
  trashGroupId: ID | null;
}

export interface Atomic {
  taskId: ID;
  workTypeId: ID | null;
  status: AtomicStatus;
  firstStartedOn: DateOnly | null;
  /** Snapshot of the plan fixed at first placement; null before first placement. */
  firstPlan: Period[] | null;
  latestCycleId: ID | null;
}

export interface Cycle {
  id: ID;
  taskId: ID;
  sequence: number;
  employeeId: ID | null;
  estimateMin: number | null;
  requestedDays: number | null;
  periods: Period[];
  openedOn: DateOnly;
  closedOn: DateOnly | null;
  frozenAllocation: Allocation[] | null;
}

export interface Composite {
  taskId: ID;
  leadAnalystId: ID | null;
  initialDeadline: DateOnly;
  deadline: DateOnly;
  closedOn: DateOnly | null;
  correctedClosedOn: DateOnly | null;
  deadlineAtClose: DateOnly | null;
}

export interface Allocation {
  day: DateOnly;
  minutes: number;
  taskId: ID;
  cycleId: ID;
  employeeId: ID;
  estimatedByDuration: boolean;
  overflowMin: number;
}

export interface FrozenDay {
  cycleId: ID;
  day: DateOnly;
  employeeId: ID;
  minutes: number;
  overflowMin: number;
  estimatedByDuration: boolean;
}

export interface BaselinePeriod {
  taskId: ID;
  employeeId: ID;
  start: DateOnly;
  end: DateOnly;
  workDays: number;
  gapBefore: number;
}

export type DayLayer = 'weekday' | 'import' | 'override';
export type DayKind = 'workday' | 'weekend' | 'holiday' | 'short' | 'working_weekend';

export interface ImportedDay {
  day: DateOnly;
  kind: DayKind;
  minutes: number;
  label: string | null;
  year: number;
  source: string;
}

export interface DayOverride {
  day: DateOnly;
  kind: DayKind;
  minutes: number;
  label: string | null;
}

export interface Absence {
  id: ID;
  employeeId: ID;
  typeId: ID;
  start: DateOnly;
  end: DateOnly;
  comment: string | null;
}

export interface WorkCalendar {
  /** Minutes per weekday, Monday first. Standard workday is 480 minutes. */
  weeklyMinutes: number[];
  imports: Record<DateOnly, ImportedDay>;
  overrides: Record<DateOnly, DayOverride>;
  absences: Absence[];
}

export interface TaskEvent {
  id: ID;
  operationId: ID;
  rev: number;
  ordinal: number;
  at: Instant;
  day: DateOnly;
  entityKind: string;
  entityId: ID;
  type: string;
  before: unknown | null;
  after: unknown | null;
  meetingId: ID | null;
  comment: string | null;
}

export interface Role {
  id: ID;
  name: string;
  color: string | null;
  archivedAt: Instant | null;
}

export interface Employee {
  id: ID;
  roleId: ID;
  fullName: string;
  color: string;
  archivedAt: Instant | null;
}

export interface WorkType {
  id: ID;
  name: string;
  color: string;
  archivedAt: Instant | null;
}

export interface AbsenceType {
  id: ID;
  code: string;
  name: string;
  unavailable: boolean;
  archivedAt: Instant | null;
}

export interface Dependency {
  id: ID;
  predecessorId: ID;
  successorId: ID;
}

export interface Template {
  id: ID;
  name: string;
  description: string | null;
  archivedAt: Instant | null;
}

export interface TemplateRow {
  id: ID;
  templateId: ID;
  position: number;
  title: string;
  workTypeId: ID | null;
  durationDays: number | null;
  estimateMin: number | null;
}

export interface TemplateEdge {
  templateId: ID;
  predecessorRowId: ID;
  successorRowId: ID;
}

export interface Note {
  id: ID;
  scope: 'task' | 'employee_private' | 'meeting';
  subjectId: ID;
  meetingId: ID | null;
  body: string;
  createdAt: Instant;
  updatedAt: Instant;
}

export interface Meeting {
  id: ID;
  startedAt: Instant;
  endedAt: Instant | null;
  previousEnd: Instant | null;
  stage: number;
  cursorId: ID | null;
  notes: string | null;
  finalSnapshotJson: string | null;
  /** Local calendar day fixed at the meeting start (R10); absent in old drafts. */
  date?: DateOnly | null;
}

export interface AgendaItem {
  meetingId: ID;
  stage: number;
  subjectKind: string;
  subjectId: ID;
  position: number;
  discussedAt: Instant | null;
  skippedReason: string | null;
}

export interface DeadlineChange {
  id: ID;
  taskId: ID;
  oldDay: DateOnly;
  newDay: DateOnly;
  comment: string | null;
  eventId: ID;
}

export interface TrashGroup {
  id: ID;
  removedAt: Instant;
  rootId: ID;
}

export interface ScheduleConflict {
  id: ID;
  cycleId: ID;
  day: DateOnly;
  reason: string;
  previousMinutes: number | null;
  resolvedAt: Instant | null;
}

export interface CalendarImport {
  id: ID;
  year: number;
  country: string;
  source: string;
  importedAt: Instant;
}

export interface WorkspaceSettings {
  jiraBaseUrl: string;
  trashRetentionDays: number;
  standardWorkdayMinutes: number;
  hideChildrenOfDiscussed: boolean;
}

export interface Workspace {
  schemaVersion: 1;
  datasetId: ID;
  generationId: ID;
  rev: number;
  asOfDay: DateOnly;
  calendar: WorkspaceCal;
  settings: WorkspaceSettings;
  roles: Role[];
  employees: Employee[];
  workTypes: WorkType[];
  absenceTypes: AbsenceType[];
  tasks: Task[];
  atomics: Atomic[];
  composites: Composite[];
  cycles: Cycle[];
  baselinePeriods: BaselinePeriod[];
  frozenDays: FrozenDay[];
  dependencies: Dependency[];
  templates: Template[];
  templateRows: TemplateRow[];
  templateEdges: TemplateEdge[];
  events: TaskEvent[];
  notes: Note[];
  meetings: Meeting[];
  agendaItems: AgendaItem[];
  deadlineChanges: DeadlineChange[];
  trashGroups: TrashGroup[];
  calendarImports: CalendarImport[];
  absences: Absence[];
  scheduleConflicts: ScheduleConflict[];
}

/** Calendar as stored in the workspace (imports/overrides are maps keyed by day). */
export type WorkspaceCal = WorkCalendar;

export interface Filter {
  from: DateOnly;
  to: DateOnly;
  employeeIds: ID[];
  roleIds: ID[];
  workTypeIds: ID[];
  statuses: AtomicStatus[];
}

export interface Warning {
  code: string;
  message: string;
  taskId?: ID;
  day?: DateOnly;
}

export interface ValidationIssue {
  code: string;
  message: string;
  field?: string;
}

// ---------- Date helpers (calendar arithmetic, no milliseconds/86400000) ----------

export function isDateOnly(value: unknown): value is DateOnly {
  if (typeof value !== 'string') return false;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  try {
    const d = Temporal.PlainDate.from(value);
    return d.toString() === value;
  } catch {
    return false;
  }
}

export function assertDateOnly(value: string): DateOnly {
  if (!isDateOnly(value)) throw new Error(`Некорректная дата: ${value}`);
  return value;
}

export function toPlainDate(day: DateOnly) {
  return Temporal.PlainDate.from(assertDateOnly(day));
}

export function fromPlainDate(d: Temporal.PlainDate): DateOnly {
  return d.toString();
}

export function addDays(day: DateOnly, n: number): DateOnly {
  return toPlainDate(day).add({ days: n }).toString();
}

export function compareDays(a: DateOnly, b: DateOnly): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function minDay(a: DateOnly, b: DateOnly): DateOnly {
  return a <= b ? a : b;
}

export function maxDay(a: DateOnly, b: DateOnly): DateOnly {
  return a >= b ? a : b;
}

export function eachDay(start: DateOnly, end: DateOnly): DateOnly[] {
  const out: DateOnly[] = [];
  if (start > end) return out;
  let cur = toPlainDate(start);
  const last = toPlainDate(end);
  while (Temporal.PlainDate.compare(cur, last) <= 0) {
    out.push(cur.toString());
    cur = cur.add({ days: 1 });
  }
  return out;
}

export function daysBetweenInclusive(start: DateOnly, end: DateOnly): number {
  if (start > end) return 0;
  // dateUntil on calendar dates, not wall-clock milliseconds
  return toPlainDate(end).since(toPlainDate(start)).days + 1;
}

/** 0 = Monday … 6 = Sunday. */
export function weekdayIndex(day: DateOnly): number {
  return toPlainDate(day).dayOfWeek - 1;
}

export function isWeekendDate(day: DateOnly): boolean {
  const w = weekdayIndex(day);
  return w === 5 || w === 6;
}

export function formatRu(day: DateOnly): string {
  const [y, m, d] = day.split('-');
  return `${d}.${m}.${y}`;
}

export function toInstant(d: Date): Instant {
  return d.toISOString();
}

export function sortPeriods(periods: Period[]): Period[] {
  return [...periods].sort((a, b) => (a.start < b.start ? -1 : a.start > b.start ? 1 : a.end < b.end ? -1 : a.end > b.end ? 1 : 0));
}

export function cloneWs<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}
