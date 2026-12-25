/** Application contracts C4: ChangeSet, commands and transport types. */
import { z } from 'zod';
import { isDateOnly } from '../domain/model';
import type {
  DateOnly,
  DayKind,
  Filter,
  ID,
  Instant,
  AtomicStatus,
  TaskKind,
} from '../domain/model';

export interface AppError {
  code: string;
  message: string;
  field?: string;
  retryable: boolean;
}

export type Result<T = void> = { ok: true; value: T } | { ok: false; error: AppError };

export const ok = <T>(value: T): Result<T> => ({ ok: true, value });
export const err = <T = never>(error: Omit<AppError, 'retryable'> & { retryable?: boolean }): Result<T> => ({
  ok: false,
  error: { retryable: false, ...error },
});

export const DateOnlySchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine((v) => isDateOnly(v), 'Некорректная дата');

export const PeriodSchema = z
  .object({
    id: z.string().min(1),
    start: DateOnlySchema,
    end: DateOnlySchema,
    workDays: z.number().int().positive(),
    gapBefore: z.number().int().nonnegative(),
  })
  .strict();

export const AllocationSchema = z
  .object({
    day: DateOnlySchema,
    minutes: z.number().int().nonnegative(),
    taskId: z.string(),
    cycleId: z.string(),
    employeeId: z.string(),
    estimatedByDuration: z.boolean(),
    overflowMin: z.number().int().nonnegative(),
  })
  .strict();

export const TaskSchema = z
  .object({
    id: z.string().min(1),
    kind: z.enum(['atomic', 'composite']),
    parentId: z.string().nullable(),
    title: z.string().min(1),
    description: z.string().nullable(),
    jiraKey: z.string().nullable(),
    position: z.number().int(),
    createdAt: z.string(),
    trashGroupId: z.string().nullable(),
  })
  .strict();

export const AtomicSchema = z
  .object({
    taskId: z.string(),
    workTypeId: z.string().nullable(),
    status: z.enum(['open', 'active', 'paused', 'closed']),
    firstStartedOn: DateOnlySchema.nullable(),
    firstPlan: z.array(PeriodSchema).nullable(),
    latestCycleId: z.string().nullable(),
  })
  .strict();

export const CycleSchema = z
  .object({
    id: z.string(),
    taskId: z.string(),
    sequence: z.number().int().positive(),
    employeeId: z.string().nullable(),
    estimateMin: z.number().int().nonnegative().nullable(),
    requestedDays: z.number().int().positive().nullable(),
    periods: z.array(PeriodSchema),
    openedOn: DateOnlySchema,
    closedOn: DateOnlySchema.nullable(),
    frozenAllocation: z.array(AllocationSchema).nullable(),
  })
  .strict();

export const CompositeSchema = z
  .object({
    taskId: z.string(),
    leadAnalystId: z.string().nullable(),
    initialDeadline: DateOnlySchema,
    deadline: DateOnlySchema,
    closedOn: DateOnlySchema.nullable(),
    correctedClosedOn: DateOnlySchema.nullable(),
    deadlineAtClose: DateOnlySchema.nullable(),
  })
  .strict();

const importedDaySchema = z
  .object({
    day: DateOnlySchema,
    kind: z.enum(['workday', 'weekend', 'holiday', 'short', 'working_weekend']),
    minutes: z.number().int().nonnegative(),
    label: z.string().nullable(),
    year: z.number().int(),
    source: z.string(),
  })
  .strict();

const overrideSchema = z
  .object({
    day: DateOnlySchema,
    kind: z.enum(['workday', 'weekend', 'holiday', 'short', 'working_weekend']),
    minutes: z.number().int().nonnegative(),
    label: z.string().nullable(),
  })
  .strict();

const absenceSchema = z
  .object({
    id: z.string(),
    employeeId: z.string(),
    typeId: z.string(),
    start: DateOnlySchema,
    end: DateOnlySchema,
    comment: z.string().nullable(),
  })
  .strict();

export const WorkCalendarSchema = z
  .object({
    weeklyMinutes: z.array(z.number().int().nonnegative()).length(7),
    imports: z.record(z.string(), importedDaySchema),
    overrides: z.record(z.string(), overrideSchema),
    absences: z.array(absenceSchema),
  })
  .strict();

export const WorkspaceSchema = z
  .object({
    schemaVersion: z.literal(1),
    datasetId: z.string().min(1),
    generationId: z.string().min(1),
    rev: z.number().int().nonnegative(),
    asOfDay: DateOnlySchema,
    calendar: WorkCalendarSchema,
    settings: z
      .object({
        jiraBaseUrl: z.string(),
        trashRetentionDays: z.number().int().nonnegative(),
        standardWorkdayMinutes: z.number().int().positive(),
        hideChildrenOfDiscussed: z.boolean(),
      })
      .strict(),
    roles: z.array(z.object({ id: z.string(), name: z.string().min(1), color: z.string().nullable(), archivedAt: z.string().nullable() }).strict()),
    employees: z.array(z.object({ id: z.string(), roleId: z.string(), fullName: z.string().min(1), color: z.string(), archivedAt: z.string().nullable() }).strict()),
    workTypes: z.array(z.object({ id: z.string(), name: z.string(), color: z.string(), archivedAt: z.string().nullable() }).strict()),
    absenceTypes: z.array(z.object({ id: z.string(), code: z.string(), name: z.string(), unavailable: z.boolean(), archivedAt: z.string().nullable() }).strict()),
    tasks: z.array(TaskSchema),
    atomics: z.array(AtomicSchema),
    composites: z.array(CompositeSchema),
    cycles: z.array(CycleSchema),
    baselinePeriods: z.array(
      z.object({
        taskId: z.string(),
        employeeId: z.string(),
        start: DateOnlySchema,
        end: DateOnlySchema,
        workDays: z.number().int().positive(),
        gapBefore: z.number().int().nonnegative(),
      }),
    ),
    frozenDays: z.array(z.record(z.string(), z.unknown())),
    dependencies: z.array(z.object({ id: z.string(), predecessorId: z.string(), successorId: z.string() }).strict()),
    templates: z.array(z.object({ id: z.string(), name: z.string(), description: z.string().nullable(), archivedAt: z.string().nullable() }).strict()),
    templateRows: z.array(
      z.object({
        id: z.string(),
        templateId: z.string(),
        position: z.number().int(),
        title: z.string(),
        workTypeId: z.string().nullable(),
        durationDays: z.number().int().positive().nullable(),
        estimateMin: z.number().int().nonnegative().nullable(),
      }),
    ),
    templateEdges: z.array(z.object({ templateId: z.string(), predecessorRowId: z.string(), successorRowId: z.string() })),
    events: z.array(z.record(z.string(), z.unknown())),
    notes: z.array(
      z.object({
        id: z.string(),
        scope: z.enum(['task', 'employee_private', 'meeting']),
        subjectId: z.string(),
        meetingId: z.string().nullable(),
        body: z.string(),
        createdAt: z.string(),
        updatedAt: z.string(),
      }),
    ),
    meetings: z.array(z.record(z.string(), z.unknown())),
    agendaItems: z.array(z.record(z.string(), z.unknown())),
    deadlineChanges: z.array(z.record(z.string(), z.unknown())),
    trashGroups: z.array(z.record(z.string(), z.unknown())),
    calendarImports: z.array(z.record(z.string(), z.unknown())),
    absences: z.array(absenceSchema),
    scheduleConflicts: z.array(z.record(z.string(), z.unknown())),
  })
  .strict();

export function parseWorkspace(input: unknown): Result<import('../domain/model').Workspace> {
  const parsed = WorkspaceSchema.safeParse(input);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return err({
      code: 'INVALID_WORKSPACE',
      message: `Некорректный формат данных: ${issue ? `${issue.path.join('.')} — ${issue.message}` : 'неизвестная ошибка'}`,
      field: issue?.path.join('.'),
    });
  }
  return ok(parsed.data as unknown as import('../domain/model').Workspace);
}

/** Transport-level DTOs (C4). */
export interface ApplyChangesResult {
  operationId: ID;
  generationId: ID;
  rev: number;
}

export type EntityName =
  | 'task'
  | 'atomic'
  | 'cycle'
  | 'period'
  | 'baseline_period'
  | 'frozen_day'
  | 'composite'
  | 'dependency'
  | 'role'
  | 'employee'
  | 'work_type'
  | 'absence_type'
  | 'template'
  | 'template_row'
  | 'template_edge'
  | 'note'
  | 'meeting'
  | 'agenda_item'
  | 'deadline_change'
  | 'trash_group'
  | 'calendar_day'
  | 'calendar_import'
  | 'calendar_weekly'
  | 'absence'
  | 'schedule_conflict'
  | 'setting';

export type WriteOp = 'upsert' | 'archive' | 'trash' | 'restore' | 'delete';

export interface Write {
  entity: EntityName;
  op: WriteOp;
  id: ID;
  data?: Record<string, unknown>;
}

export interface Change {
  entityKind: EntityName;
  entityId: ID;
  type: string;
  before: unknown | null;
  after: unknown | null;
  comment?: string | null;
}

export interface ChangeSet {
  operationId: ID;
  generationId: ID;
  expectedRev: number;
  meetingId: ID | null;
  writes: Write[];
  changes: Change[];
  /** Context timestamps are carried so Rust stores events deterministically. */
  at?: Instant;
  day?: DateOnly;
}

export interface WorkspaceSnapshotDto {
  workspace: import('../domain/model').Workspace;
}

export interface WorkspaceFilterDto extends Filter {
  from: DateOnly;
  to: DateOnly;
}

export type TaskStatusFilter = AtomicStatus[];
export type TaskKindFilter = TaskKind[];

// ---------- Commands (discriminated union, C4) ----------

export type FieldEntity =
  | 'task'
  | 'atomic'
  | 'cycle'
  | 'composite'
  | 'employee'
  | 'role'
  | 'workType'
  | 'absenceType'
  | 'template'
  | 'meeting'
  | 'note'
  | 'setting';

export interface CreateAtomicInput {
  title: string;
  jiraKey?: string | null;
  description?: string | null;
  workTypeId?: ID | null;
  employeeId?: ID | null;
  estimateMin?: number | null;
  requestedDays?: number | null;
  parentId?: ID | null;
}

export interface CreateTaskTreeChildInput {
  title: string;
  description?: string | null;
  jiraKey?: string | null;
  workTypeId?: ID | null;
  employeeId?: ID | null;
  estimateMin?: number | null;
  requestedDays?: number | null;
}

/** Single creation command for standalone atomic work, composite trees, and calendar placements (T20). */
export interface CreateTaskTreeInput {
  title: string;
  jiraKey?: string | null;
  description?: string | null;
  workTypeId?: ID | null;
  employeeId?: ID | null;
  estimateMin?: number | null;
  requestedDays?: number | null;
  deadline?: DateOnly | null;
  initialDeadline?: DateOnly | null;
  leadAnalystId?: ID | null;
  children?: CreateTaskTreeChildInput[];
  /** FS edges between created children by their index in `children`. */
  dependencies?: Array<{ predecessorIndex: number; successorIndex: number }>;
  /** Calendar creation places a single standalone atomic task in the same command. */
  placement?: { employeeId: ID; start: DateOnly } | null;
}

export type Command =
  | { type: 'setField'; entity: FieldEntity; id: ID; field: string; value: unknown }
  | { type: 'createAtomic'; input: CreateAtomicInput }
  | { type: 'createTaskTree'; input: CreateTaskTreeInput }
  | { type: 'changeStatus'; taskId: ID; to: 'open' | 'active' | 'paused' | 'closed'; comment?: string | null }
  | { type: 'renegotiateDeadline'; taskId: ID; day: DateOnly; comment?: string | null }
  | { type: 'correctClosedOn'; taskId: ID; day: DateOnly | null }
  | { type: 'placeCycle'; taskId: ID; employeeId: ID; start: DateOnly }
  | { type: 'moveCycle'; taskId: ID; grabbedDay: DateOnly; targetDay: DateOnly; targetEmployeeId: ID | null }
  | { type: 'resizePeriod'; taskId: ID; periodId: ID; edge: 'start' | 'end'; day: DateOnly }
  | { type: 'splitPeriod'; taskId: ID; day: DateOnly }
  | { type: 'setGap'; taskId: ID; periodId: ID; gapBefore: number }
  | { type: 'mergePeriods'; taskId: ID; periodId: ID }
  | { type: 'unplanTask'; taskId: ID }
  | { type: 'addDependency'; predecessorId: ID; successorId: ID }
  | { type: 'removeDependency'; id: ID }
  | { type: 'deleteTask'; taskId: ID }
  | { type: 'restoreTrashGroup'; groupId: ID }
  | { type: 'purgeDue'; now: Instant }
  | {
      type: 'importCalendar';
      year: number;
      country: string;
      source: string;
      importedAt: Instant;
      days: Array<{ day: DateOnly; kind: DayKind; minutes: number; label: string | null }>;
      /** Works selected for the replan after the calendar conflict (C5). */
      moves?: Array<{ taskId: ID; employeeId: ID; grabbedDay: DateOnly; to: DateOnly; targetDay: DateOnly }>;
    }
  | { type: 'setCalendarWeek'; weekday: number; minutes: number }
  | {
      type: 'startMeeting';
      meetingId: ID;
      startedAt: Instant;
      /** Local calendar day fixed at the meeting start (R10). */
      date?: DateOnly;
      previousEnd?: Instant | null;
      agenda: Array<{ subjectKind: string; subjectId: ID }>;
    }
  | {
      type: 'setMeetingDiscussed';
      meetingId: ID;
      taskId: ID;
      discussed: boolean;
      position?: number;
    }
  | {
      type: 'finalizeMeeting';
      meetingId: ID;
      discussed: ID[];
      notes: string;
      startedAt: Instant;
      /** Local calendar day of the meeting when it is not stored yet (R10). */
      date?: DateOnly;
    }
  | {
      type: 'applyAbsences';
      absences: Array<{
        employeeId: ID;
        typeId: ID;
        start: DateOnly;
        end: DateOnly;
        comment: string | null;
      }>;
      moves: Array<{ taskId: ID; employeeId: ID; grabbedDay: DateOnly; to: DateOnly; targetDay: DateOnly }>;
    }
  | {
      type: 'setCalendarDay';
      day: DateOnly;
      layer: 'import' | 'override';
      kind: DayKind;
      minutes: number;
      label: string | null;
    }
  | { type: 'createEmployee'; fullName: string; roleId: ID; color?: string }
  | { type: 'updateEmployee'; id: ID; fullName: string; roleId: ID; color: string }
  | { type: 'createRole'; name: string; color?: string | null }
  | { type: 'createWorkType'; name: string; color: string }
  | { type: 'createAbsenceType'; code: string; name: string; unavailable?: boolean }
  | { type: 'createTemplate'; name: string; description?: string | null; rows?: Array<{ title: string; workTypeId?: ID | null; durationDays?: number | null; estimateMin?: number | null }> }
  | { type: 'addTemplateRow'; templateId: ID; title: string; workTypeId?: ID | null; durationDays?: number | null; estimateMin?: number | null }
  | { type: 'removeTemplateRow'; templateId: ID; rowId: ID }
  | { type: 'addTemplateEdge'; templateId: ID; predecessorRowId: ID; successorRowId: ID }
  | { type: 'removeTemplateEdge'; templateId: ID; predecessorRowId: ID; successorRowId: ID }
  | { type: 'deleteTemplate'; templateId: ID }
  | {
      type: 'saveNote';
      noteId?: ID | null;
      scope: 'task' | 'employee_private' | 'meeting';
      subjectId: ID;
      meetingId?: ID | null;
      body: string;
      at?: Instant | null;
    }
  | { type: 'deleteNote'; noteId: ID };

export interface DecidedChangeSet extends ChangeSet {
  at: Instant;
  day: DateOnly;
}
