/** Domain command decisions: validate, build ChangeSet from immutable workspace (T08+). */
import type {
  Atomic,
  Composite,
  Context,
  Cycle,
  DateOnly,
  DayKind,
  Employee,
  Task,
  WorkCalendar,
  Workspace,
} from '../domain/model';
import { cloneWs, isDateOnly } from '../domain/model';
import { effectiveCalendar, validateCalendar } from '../domain/calendar';
import { validateEdge } from '../domain/dependencies';
import { allocate, type AllocationResult } from '../domain/allocation';
import { CycleTransitionError, transition } from '../domain/cycles';
import {
  DeadlineError,
  correctClosedOn,
  renegotiate,
  syncParentClosure,
} from '../domain/deadlines';
import { mergeWithPrevious, place, resize, setGap, split } from '../domain/schedule';
import { move, unplan } from '../domain/move';
import { createTree, TreeValidationError } from '../domain/tasks';
import { err, ok, type Change, type Command, type CreateAtomicInput, type CreateTaskTreeInput, type Result, type Write } from './contracts';
import type { DecidedChangeSet } from './contracts';
import { change, fieldError, finalize, newId, taskCycle, writeUpsert } from './changeset';
import { purgePlan, restoreGroup, trashTree } from './trash';
import { calendarWithAbsences, calendarWithImportDays, shiftAfterAbsence } from './calendarChanges';
import { finalizeMeeting } from './meetingSnapshot';
import { meetingDateOf } from './meeting';
import { scheduleChange } from './scheduleCommands';

export { taskCycle };

export function makeChangeSet(ctx: Context, expectedRev: number, writes: Write[], changes: Change[]): DecidedChangeSet {
  return {
    operationId: ctx.operationId,
    generationId: '',
    expectedRev,
    meetingId: ctx.meetingId,
    writes,
    changes,
    at: ctx.now,
    day: ctx.today,
  };
}

/** Mirrors src/integrations/jiraLink normalizeJiraBase without an application-layer cycle. */
function validateJiraBaseSetting(value: string): { ok: true; value: string } | { ok: false; error: string } {
  const trimmed = value.trim();
  if (trimmed === '') return { ok: true, value: '' };
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return { ok: false, error: 'Некорректный адрес сервера Jira' };
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    return { ok: false, error: 'Адрес Jira должен начинаться с http:// или https://' };
  }
  if (!url.hostname) return { ok: false, error: 'В адресе Jira не указан сервер' };
  if (url.username || url.password) return { ok: false, error: 'Адрес Jira не должен содержать логин или пароль' };
  if (url.search || url.hash) return { ok: false, error: 'Базовый адрес Jira не должен содержать параметры или якорь' };
  const path = url.pathname.replace(/\/+$/, '');
  return { ok: true, value: `${url.protocol}//${url.host}${path}` };
}

// ---------- setField ----------

function decideSetField(ws: Workspace, cmd: Extract<Command, { type: 'setField' }>, ctx: Context): Result<DecidedChangeSet> {
  const { entity, id, field, value } = cmd;
  switch (entity) {
    case 'task': {
      const task = ws.tasks.find((t) => t.id === id);
      if (!task) return fieldError('id', 'Задача не найдена');
      if (field === 'kind') return fieldError('kind', 'Вид задачи неизменяем');
      const updated: Task = { ...task };
      if (field === 'title') {
        if (typeof value !== 'string' || value.trim().length === 0) return fieldError('title', 'Название не может быть пустым');
        updated.title = value.trim();
      } else if (field === 'description') {
        if (value !== null && typeof value !== 'string') return fieldError('description', 'Некорректное описание');
        updated.description = value === null || value === '' ? null : String(value);
      } else if (field === 'jiraKey') {
        if (value !== null && typeof value !== 'string') return fieldError('jiraKey', 'Некорректный ключ Jira');
        updated.jiraKey = value === null || value === '' ? null : String(value).trim().toUpperCase();
      } else if (field === 'position') {
        if (typeof value !== 'number' || !Number.isInteger(value)) return fieldError('position', 'Некорректная позиция');
        updated.position = value;
      } else if (field === 'parentId') {
        if (value !== null) {
          if (task.kind === 'atomic') return fieldError('parentId', 'Атомарная задача не может стать дочерней');
          const parent = ws.tasks.find((t) => t.id === value);
          if (!parent || parent.kind !== 'composite' || parent.parentId) return fieldError('parentId', 'Недопустимый родитель');
        }
        updated.parentId = value as string | null;
      } else {
        return fieldError(field, `Поле ${field} нельзя изменить`);
      }
      return finalize(ws, ctx, [writeUpsert('task', id, updated)], [change('task', id, 'updated', { [field]: (task as unknown as Record<string, unknown>)[field] }, { [field]: (updated as unknown as Record<string, unknown>)[field] })]);
    }
    case 'atomic': {
      const atomic = ws.atomics.find((a) => a.taskId === id);
      if (!atomic) return fieldError('id', 'Атомарная задача не найдена');
      const updated: Atomic = { ...atomic };
      if (field === 'workTypeId') {
        if (value !== null) {
          const wt = ws.workTypes.find((w) => w.id === value);
          if (!wt || wt.archivedAt) return fieldError('workTypeId', 'Тип работы не найден');
        }
        updated.workTypeId = value as string | null;
      } else if (field === 'status') {
        return fieldError('status', 'Статус меняется отдельной командой');
      } else if (field === 'firstStartedOn' || field === 'firstPlan' || field === 'latestCycleId') {
        return fieldError(field, 'Системное поле нельзя изменить напрямую');
      } else {
        return fieldError(field, `Поле ${field} нельзя изменить`);
      }
      return finalize(ws, ctx, [writeUpsert('atomic', id, updated)], [change('atomic', id, 'updated', { [field]: (atomic as unknown as Record<string, unknown>)[field] }, { [field]: (updated as unknown as Record<string, unknown>)[field] })]);
    }
    case 'cycle': {
      const cycle = ws.cycles.find((c) => c.id === id);
      if (!cycle) return fieldError('id', 'Цикл не найден');
      if (cycle.closedOn) return fieldError('id', 'Закрытый цикл нельзя изменить');
      const updated: Cycle = { ...cycle };
      if (field === 'estimateMin') {
        if (value !== null && (typeof value !== 'number' || !Number.isInteger(value) || value < 0)) {
          return fieldError('estimateMin', 'Оценка должна быть неотрицательным целым числом минут');
        }
        updated.estimateMin = value as number | null;
      } else if (field === 'requestedDays') {
        if (value !== null && (typeof value !== 'number' || !Number.isInteger(value) || value <= 0)) {
          return fieldError('requestedDays', 'Длительность должна быть положительным целым числом дней');
        }
        updated.requestedDays = value as number | null;
      } else if (field === 'employeeId') {
        // Only an unplanned cycle may change its assignee in place (T21 card).
        // A planned cycle is reassigned by moving the whole work (moveCycle).
        if (cycle.periods.length > 0) {
          return fieldError('employeeId', 'Исполнитель запланированной задачи меняется переносом на календаре');
        }
        if (value !== null) {
          const emp = ws.employees.find((e) => e.id === value);
          if (!emp) return fieldError('employeeId', 'Сотрудник не найден');
          if (emp.archivedAt) return fieldError('employeeId', 'Нельзя назначить работу архивному сотруднику');
        }
        updated.employeeId = value as string | null;
      } else if (field === 'sequence' || field === 'taskId' || field === 'periods' || field === 'closedOn' || field === 'frozenAllocation') {
        return fieldError(field, 'Поле меняется отдельной командой');
      } else {
        return fieldError(field, `Поле ${field} нельзя изменить`);
      }
      return finalize(ws, ctx, [writeUpsert('cycle', id, updated)], [change('cycle', id, 'updated', { [field]: (cycle as unknown as Record<string, unknown>)[field] }, { [field]: (updated as unknown as Record<string, unknown>)[field] })]);
    }
    case 'composite': {
      const comp = ws.composites.find((c) => c.taskId === id);
      if (!comp) return fieldError('id', 'Составная задача не найдена');
      const updated: Composite = { ...comp };
      if (field === 'leadAnalystId') {
        if (value !== null) {
          const emp = ws.employees.find((e) => e.id === value);
          if (!emp) return fieldError('leadAnalystId', 'Сотрудник не найден');
          if (emp.archivedAt) return fieldError('leadAnalystId', 'Нельзя назначить архивного сотрудника');
        }
        updated.leadAnalystId = value as string | null;
      } else if (field === 'initialDeadline') {
        return fieldError('initialDeadline', 'Первоначальный срок неизменяем');
      } else if (field === 'deadline' || field === 'closedOn' || field === 'correctedClosedOn' || field === 'deadlineAtClose') {
        return fieldError(field, 'Поле меняется отдельной командой');
      } else {
        return fieldError(field, `Поле ${field} нельзя изменить`);
      }
      return finalize(ws, ctx, [writeUpsert('composite', id, updated)], [change('composite', id, 'updated', { [field]: (comp as unknown as Record<string, unknown>)[field] }, { [field]: (updated as unknown as Record<string, unknown>)[field] })]);
    }
    case 'employee': {
      const emp = ws.employees.find((e) => e.id === id);
      if (!emp) return fieldError('id', 'Сотрудник не найден');
      const updated: Employee = { ...emp };
      if (field === 'fullName') {
        if (typeof value !== 'string' || value.trim().length === 0) return fieldError('fullName', 'Имя не может быть пустым');
        updated.fullName = value.trim();
      } else if (field === 'roleId') {
        const role = ws.roles.find((r) => r.id === value);
        if (!role) return fieldError('roleId', 'Роль не найдена');
        updated.roleId = role.id;
      } else if (field === 'color') {
        if (typeof value !== 'string' || !/^#[0-9a-fA-F]{3,8}$/.test(value)) return fieldError('color', 'Некорректный цвет');
        updated.color = value;
      } else if (field === 'archivedAt') {
        if (value !== null && typeof value !== 'string') return fieldError('archivedAt', 'Некорректная дата архивации');
        updated.archivedAt = value as string | null;
      } else {
        return fieldError(field, `Поле ${field} нельзя изменить`);
      }
      return finalize(ws, ctx, [writeUpsert('employee', id, updated)], [change('employee', id, 'updated', { [field]: (emp as unknown as Record<string, unknown>)[field] }, { [field]: (updated as unknown as Record<string, unknown>)[field] })]);
    }
    case 'role': {
      const role = ws.roles.find((r) => r.id === id);
      if (!role) return fieldError('id', 'Роль не найдена');
      const updated = { ...role };
      if (field === 'name') {
        if (typeof value !== 'string' || value.trim().length === 0) return fieldError('name', 'Название роли не может быть пустым');
        updated.name = value.trim();
      } else if (field === 'color') {
        if (value !== null && typeof value !== 'string') return fieldError('color', 'Некорректный цвет');
        updated.color = value as string | null;
      } else if (field === 'archivedAt') {
        if (value !== null && typeof value !== 'string') return fieldError('archivedAt', 'Некорректная дата архивации');
        updated.archivedAt = value as string | null;
      } else {
        return fieldError(field, `Поле ${field} нельзя изменить`);
      }
      return finalize(ws, ctx, [writeUpsert('role', id, updated)], [change('role', id, 'updated', { [field]: (role as unknown as Record<string, unknown>)[field] }, { [field]: (updated as unknown as Record<string, unknown>)[field] })]);
    }
    case 'workType': {
      const wt = ws.workTypes.find((w) => w.id === id);
      if (!wt) return fieldError('id', 'Тип работы не найден');
      const updated = { ...wt };
      if (field === 'name') {
        if (typeof value !== 'string' || value.trim().length === 0) return fieldError('name', 'Название не может быть пустым');
        updated.name = value.trim();
      } else if (field === 'color') {
        if (typeof value !== 'string' || !/^#[0-9a-fA-F]{3,8}$/.test(value)) return fieldError('color', 'Некорректный цвет');
        updated.color = value;
      } else if (field === 'archivedAt') {
        if (value !== null && typeof value !== 'string') return fieldError('archivedAt', 'Некорректная дата архивации');
        updated.archivedAt = value as string | null;
      } else {
        return fieldError(field, `Поле ${field} нельзя изменить`);
      }
      return finalize(ws, ctx, [writeUpsert('work_type', id, updated)], [change('work_type', id, 'updated', { [field]: (wt as unknown as Record<string, unknown>)[field] }, { [field]: (updated as unknown as Record<string, unknown>)[field] })]);
    }
    case 'absenceType': {
      const at = ws.absenceTypes.find((a) => a.id === id);
      if (!at) return fieldError('id', 'Вид отсутствия не найден');
      const updated = { ...at };
      if (field === 'name') {
        if (typeof value !== 'string' || value.trim().length === 0) return fieldError('name', 'Название не может быть пустым');
        updated.name = value.trim();
      } else if (field === 'unavailable') {
        updated.unavailable = Boolean(value);
      } else if (field === 'code') {
        if (typeof value !== 'string' || value.trim().length === 0) return fieldError('code', 'Код не может быть пустым');
        updated.code = value.trim();
      } else if (field === 'archivedAt') {
        if (value !== null && typeof value !== 'string') return fieldError('archivedAt', 'Некорректная дата архивации');
        updated.archivedAt = value as string | null;
      } else {
        return fieldError(field, `Поле ${field} нельзя изменить`);
      }
      return finalize(ws, ctx, [writeUpsert('absence_type', id, updated)], [change('absence_type', id, 'updated', { [field]: (at as unknown as Record<string, unknown>)[field] }, { [field]: (updated as unknown as Record<string, unknown>)[field] })]);
    }
    case 'template': {
      const tpl = ws.templates.find((t) => t.id === id);
      if (!tpl) return fieldError('id', 'Шаблон не найден');
      const updated = { ...tpl };
      if (field === 'name') {
        if (typeof value !== 'string' || value.trim().length === 0) return fieldError('name', 'Название шаблона не может быть пустым');
        updated.name = value.trim();
      } else if (field === 'description') {
        updated.description = value === null ? null : String(value);
      } else if (field === 'archivedAt') {
        if (value !== null && typeof value !== 'string') return fieldError('archivedAt', 'Некорректная дата архивации');
        updated.archivedAt = value as string | null;
      } else {
        return fieldError(field, `Поле ${field} нельзя изменить`);
      }
      return finalize(ws, ctx, [writeUpsert('template', id, updated)], [change('template', id, 'updated', { [field]: (tpl as unknown as Record<string, unknown>)[field] }, { [field]: (updated as unknown as Record<string, unknown>)[field] })]);
    }
    case 'meeting': {
      const meeting = ws.meetings.find((m) => m.id === id);
      if (!meeting) return fieldError('id', 'Встреча не найдена');
      if (meeting.finalSnapshotJson) return fieldError('id', 'Завершённая встреча неизменяема');
      const updated = { ...meeting };
      if (field === 'cursorId') updated.cursorId = (value as string | null) ?? null;
      else if (field === 'stage') updated.stage = Number(value) === 2 ? 2 : 1;
      else if (field === 'notes') updated.notes = value === null ? null : String(value);
      else if (field === 'endedAt') updated.endedAt = (value as string | null) ?? null;
      else if (field === 'startedAt') {
        if (typeof value !== 'string') return fieldError('startedAt', 'Некорректное время');
        updated.startedAt = value;
      } else return fieldError(field, `Поле ${field} нельзя изменить`);
      return finalize(ws, ctx, [writeUpsert('meeting', id, updated)], [change('meeting', id, 'updated', { [field]: (meeting as unknown as Record<string, unknown>)[field] }, { [field]: (updated as unknown as Record<string, unknown>)[field] })]);
    }
    case 'setting': {
      const current = ws.settings;
      let nextValue: unknown = value;
      if (field === 'jiraBaseUrl') {
        if (typeof value !== 'string') return fieldError('jiraBaseUrl', 'Некорректный адрес Jira');
        const normalized = validateJiraBaseSetting(value);
        if (!normalized.ok) return fieldError('jiraBaseUrl', normalized.error);
        nextValue = normalized.value;
      } else if (field === 'trashRetentionDays') {
        if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > 3650) {
          return fieldError('trashRetentionDays', 'Срок хранения корзины должен быть от 1 до 3650 дней');
        }
      } else if (field === 'standardWorkdayMinutes') {
        if (typeof value !== 'number' || !Number.isInteger(value) || value < 60 || value > 1440) {
          return fieldError('standardWorkdayMinutes', 'Рабочий день должен быть от 60 до 1440 минут');
        }
      } else if (field === 'hideChildrenOfDiscussed') {
        if (typeof value !== 'boolean') return fieldError('hideChildrenOfDiscussed', 'Некорректное значение');
      } else {
        return fieldError(field, `Поле ${field} нельзя изменить`);
      }
      const before = (current as unknown as Record<string, unknown>)[field];
      return finalize(
        ws,
        ctx,
        [writeUpsert('setting', 'workspace-settings', { [field]: nextValue })],
        [change('setting', 'workspace-settings', 'updated', { [field]: before }, { [field]: nextValue })],
      );
    }
    case 'note': {
      const note = ws.notes.find((n) => n.id === id);
      if (!note) return fieldError('id', 'Заметка не найдена');
      if (field !== 'body') return fieldError(field, `Поле ${field} нельзя изменить`);
      const updated = { ...note, body: String(value), updatedAt: ctx.now };
      return finalize(ws, ctx, [writeUpsert('note', id, updated)], [change('note', id, 'updated', { body: note.body }, { body: updated.body })]);
    }
    default:
      return fieldError('entity', 'Неизвестный тип записи');
  }
}

// ---------- createAtomic ----------

export function defaultEstimate(ws: Workspace): number {
  void ws;
  return 480;
}

function decideCreateAtomic(ws: Workspace, input: CreateAtomicInput, ctx: Context): Result<DecidedChangeSet> {
  const title = (input.title ?? '').trim();
  if (!title) return fieldError('title', 'Название не может быть пустым');
  let parent: Task | null = null;
  if (input.parentId) {
    const p = ws.tasks.find((t) => t.id === input.parentId);
    if (!p) return fieldError('parentId', 'Родительская задача не найдена');
    if (p.kind !== 'composite' || p.parentId !== null) return fieldError('parentId', 'Допустим только составной родитель верхнего уровня');
    if (p.trashGroupId) return fieldError('parentId', 'Родительская задача в корзине');
    parent = p;
  }
  if (input.workTypeId) {
    const wt = ws.workTypes.find((w) => w.id === input.workTypeId);
    if (!wt || wt.archivedAt) return fieldError('workTypeId', 'Тип работы не найден');
  }
  if (input.estimateMin !== undefined && input.estimateMin !== null && (typeof input.estimateMin !== 'number' || !Number.isInteger(input.estimateMin) || input.estimateMin < 0)) {
    return fieldError('estimateMin', 'Оценка должна быть неотрицательным целым числом минут');
  }
  if (input.requestedDays !== undefined && input.requestedDays !== null && (typeof input.requestedDays !== 'number' || !Number.isInteger(input.requestedDays) || input.requestedDays <= 0)) {
    return fieldError('requestedDays', 'Длительность должна быть положительным целым числом дней');
  }
  if (input.employeeId) {
    const emp = ws.employees.find((e) => e.id === input.employeeId);
    if (!emp) return fieldError('employeeId', 'Сотрудник не найден');
    if (emp.archivedAt) return fieldError('employeeId', 'Нельзя назначить работу архивному сотруднику');
  }
  const taskId = newId(ctx, 0, 'task');
  const cycleId = newId(ctx, 1, 'cycle');
  const siblings = ws.tasks.filter((t) => (t.parentId ?? null) === (parent?.id ?? null));
  const position = siblings.reduce((m, t) => Math.max(m, t.position), -1) + 1;
  const task: Task = {
    id: taskId,
    kind: 'atomic',
    parentId: parent?.id ?? null,
    title,
    description: input.description ?? null,
    jiraKey: input.jiraKey ? input.jiraKey.trim().toUpperCase() : null,
    position,
    createdAt: ctx.now,
    trashGroupId: null,
  };
  const atomic: Atomic = {
    taskId,
    workTypeId: input.workTypeId ?? null,
    status: 'open',
    firstStartedOn: null,
    firstPlan: null,
    latestCycleId: cycleId,
  };
  const cycle: Cycle = {
    id: cycleId,
    taskId,
    sequence: 1,
    employeeId: input.employeeId ?? null,
    estimateMin: input.estimateMin ?? null,
    requestedDays: input.requestedDays ?? null,
    periods: [],
    openedOn: ctx.today,
    closedOn: null,
    frozenAllocation: null,
  };
  const writes = [writeUpsert('task', taskId, task), writeUpsert('atomic', taskId, atomic), writeUpsert('cycle', cycleId, cycle)];
  const changes: Change[] = [
    change('task', taskId, 'created', null, { title: task.title, jiraKey: task.jiraKey, parentId: task.parentId }),
    change('cycle', cycleId, 'created', null, { taskId, employeeId: cycle.employeeId, estimateMin: cycle.estimateMin }),
  ];
  if (parent) {
    changes.push(change('task', parent.id, 'child_added', null, { childId: taskId }));
    // Composition change: a new open child reopens a closed parent
    const withChild: Workspace = { ...ws, tasks: [...ws.tasks, task], atomics: [...ws.atomics, atomic] };
    const sync = syncParentClosure(withChild, parent.id, ctx);
    if (sync) {
      writes.push(...sync.writes.map((w) => ({ entity: w.entity, op: w.op, id: w.id, data: w.data })));
      changes.push(...sync.changes.map((c) => change(c.entityKind, c.entityId, c.type, c.before, c.after, c.comment)));
    }
  }
  return finalize(ws, ctx, writes, changes);
}

// ---------- createTaskTree (T20) ----------

function activeEmployee(ws: Workspace, employeeId: string): Employee | null {
  const emp = ws.employees.find((e) => e.id === employeeId);
  if (!emp || emp.archivedAt) return null;
  return emp;
}

function activeWorkType(ws: Workspace, workTypeId: string): boolean {
  const wt = ws.workTypes.find((w) => w.id === workTypeId);
  return Boolean(wt && !wt.archivedAt);
}

function validateEstimateValue(value: number | null | undefined, field: string): Result<never> | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
    return fieldError(field, 'Оценка должна быть неотрицательным целым числом минут');
  }
  return null;
}

function validateDaysValue(value: number | null | undefined, field: string): Result<never> | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'number' || !Number.isInteger(value) || value <= 0) {
    return fieldError(field, 'Длительность должна быть положительным целым числом дней');
  }
  return null;
}

function decideCreateTaskTree(ws: Workspace, input: CreateTaskTreeInput, ctx: Context): Result<DecidedChangeSet> {
  const title = (input.title ?? '').trim();
  if (!title) return fieldError('title', 'Название не может быть пустым');
  const childrenInput = input.children ?? [];
  const composite = childrenInput.length > 0;
  const dependencies = input.dependencies ?? [];

  if (input.jiraKey !== undefined && input.jiraKey !== null && typeof input.jiraKey !== 'string') {
    return fieldError('jiraKey', 'Некорректный ключ Jira');
  }
  if (input.description !== undefined && input.description !== null && typeof input.description !== 'string') {
    return fieldError('description', 'Некорректное описание');
  }
  if (input.workTypeId && !activeWorkType(ws, input.workTypeId)) {
    return fieldError('workTypeId', 'Тип работы не найден');
  }
  if (input.employeeId && !activeEmployee(ws, input.employeeId)) {
    return fieldError('employeeId', 'Сотрудник не найден');
  }
  const rootEstimateError = validateEstimateValue(input.estimateMin, 'estimateMin');
  if (rootEstimateError) return rootEstimateError;
  const rootDaysError = validateDaysValue(input.requestedDays, 'requestedDays');
  if (rootDaysError) return rootDaysError;

  if (composite) {
    if (!input.deadline) return fieldError('deadline', 'Укажите согласованный срок');
    if (!isDateOnly(input.deadline)) return fieldError('deadline', 'Некорректная дата Agreed deadline');
    const initial = input.initialDeadline ?? input.deadline;
    if (!isDateOnly(initial)) return fieldError('initialDeadline', 'Некорректный первоначальный срок');
    if (input.leadAnalystId && !activeEmployee(ws, input.leadAnalystId)) {
      return fieldError('leadAnalystId', 'Сотрудник не найден');
    }
  } else if (input.leadAnalystId) {
    return fieldError('leadAnalystId', 'Ведущий аналитик допустим только у составной задачи');
  }

  for (let i = 0; i < childrenInput.length; i++) {
    const child = childrenInput[i];
    if (!child || typeof child.title !== 'string' || child.title.trim().length === 0) {
      return fieldError(`children.${i}.title`, 'Название не может быть пустым');
    }
    if (child.jiraKey !== undefined && child.jiraKey !== null && typeof child.jiraKey !== 'string') {
      return fieldError(`children.${i}.jiraKey`, 'Некорректный ключ Jira');
    }
    if (child.workTypeId && !activeWorkType(ws, child.workTypeId)) {
      return fieldError(`children.${i}.workTypeId`, 'Тип работы не найден');
    }
    if (child.employeeId && !activeEmployee(ws, child.employeeId)) {
      return fieldError(`children.${i}.employeeId`, 'Сотрудник не найден');
    }
    const estimateError = validateEstimateValue(child.estimateMin, `children.${i}.estimateMin`);
    if (estimateError) return estimateError;
    const daysError = validateDaysValue(child.requestedDays, `children.${i}.requestedDays`);
    if (daysError) return daysError;
  }

  if (!composite && dependencies.length > 0) {
    return fieldError('dependencies', 'Связи задаются только между подзадачами');
  }

  if (input.placement) {
    if (composite) return fieldError('placement', 'На сетке можно создать только одну атомарную задачу');
    const p = input.placement;
    if (!p.employeeId || !activeEmployee(ws, p.employeeId)) {
      return fieldError('placement', 'Сотрудник не найден');
    }
    if (input.employeeId && input.employeeId !== p.employeeId) {
      return fieldError('employeeId', 'Исполнитель не совпадает с выбранной строкой');
    }
    if (!isDateOnly(p.start)) return fieldError('placement', 'Некорректная дата начала');
  }

  let tree;
  try {
    tree = createTree(
      {
        title,
        description: input.description ?? null,
        jiraKey: input.jiraKey ?? null,
        workTypeId: input.workTypeId ?? null,
        employeeId: input.employeeId ?? null,
        estimateMin: input.estimateMin ?? null,
        requestedDays: input.requestedDays ?? null,
        deadline: composite ? input.deadline ?? null : null,
        initialDeadline: composite ? input.initialDeadline ?? input.deadline ?? null : null,
        leadAnalystId: composite ? input.leadAnalystId ?? null : null,
        children: childrenInput,
      },
      ctx,
    );
  } catch (e) {
    if (e instanceof TreeValidationError) {
      const field = e.field ?? 'title';
      const message = field === 'deadline' && !input.deadline ? 'Укажите согласованный срок' : e.message;
      return fieldError(field, message);
    }
    return fieldError('title', e instanceof Error ? e.message : 'Некорректная задача');
  }

  const writes: Write[] = [];
  const changes: Change[] = [];
  writes.push(writeUpsert('task', tree.rootTask.id, tree.rootTask));
  changes.push(
    change('task', tree.rootTask.id, 'created', null, {
      title: tree.rootTask.title,
      jiraKey: tree.rootTask.jiraKey,
      parentId: tree.rootTask.parentId,
    }),
  );

  if (tree.composite) {
    writes.push(writeUpsert('composite', tree.rootTask.id, tree.composite));
    changes.push(
      change('composite', tree.rootTask.id, 'created', null, {
        leadAnalystId: tree.composite.leadAnalystId,
        initialDeadline: tree.composite.initialDeadline,
        deadline: tree.composite.deadline,
      }),
    );
    for (const child of tree.children) {
      writes.push(writeUpsert('task', child.task.id, child.task));
      writes.push(writeUpsert('atomic', child.atomic.taskId, child.atomic));
      writes.push(writeUpsert('cycle', child.cycle.id, child.cycle));
      changes.push(
        change('task', child.task.id, 'created', null, {
          title: child.task.title,
          jiraKey: child.task.jiraKey,
          parentId: child.task.parentId,
        }),
      );
      changes.push(
        change('cycle', child.cycle.id, 'created', null, {
          taskId: child.task.id,
          employeeId: child.cycle.employeeId,
          estimateMin: child.cycle.estimateMin,
        }),
      );
    }
    const acceptedEdges: Array<{ id: string; predecessorId: string; successorId: string }> = [];
    for (let i = 0; i < dependencies.length; i++) {
      const dep = dependencies[i];
      if (
        !dep ||
        !Number.isInteger(dep.predecessorIndex) ||
        !Number.isInteger(dep.successorIndex) ||
        dep.predecessorIndex < 0 ||
        dep.predecessorIndex >= tree.children.length ||
        dep.successorIndex < 0 ||
        dep.successorIndex >= tree.children.length
      ) {
        return fieldError('dependencies', 'Некорректная связь между подзадачами');
      }
      const predecessorId = tree.children[dep.predecessorIndex].task.id;
      const successorId = tree.children[dep.successorIndex].task.id;
      const issues = validateEdge({ edges: acceptedEdges }, { predecessorId, successorId });
      if (issues.length > 0) {
        return fieldError(issues[0].field ?? 'dependencies', issues[0].message);
      }
      const id = newId(ctx, tree.children.length * 2 + 1 + i, `dep${i}`);
      const edge = { id, predecessorId, successorId };
      acceptedEdges.push(edge);
      writes.push(writeUpsert('dependency', id, edge));
      changes.push(change('dependency', id, 'created', null, edge));
    }
  } else {
    const atomicBase = tree.rootAtomic;
    const cycleBase = tree.rootCycle;
    if (!atomicBase || !cycleBase) return fieldError('title', 'Не удалось создать атомарную задачу');
    let atomic: Atomic = atomicBase;
    let cycle: Cycle = cycleBase;
    let placed = false;
    if (input.placement) {
      const p = input.placement;
      try {
        const cal = effectiveCalendar(ws);
        cycle = place(
          { ...cycle, employeeId: p.employeeId },
          p.employeeId,
          p.start,
          cal,
          ws.settings.standardWorkdayMinutes,
        );
      } catch (e) {
        return fieldError('placement', e instanceof Error ? e.message : 'Не удалось разместить задачу на календаре');
      }
      atomic = { ...atomic, firstPlan: cycle.periods.map((x) => ({ ...x })) };
      placed = cycle.periods.length > 0;
    }
    writes.push(writeUpsert('atomic', atomic.taskId, atomic));
    writes.push(writeUpsert('cycle', cycle.id, cycle));
    changes.push(
      change('cycle', cycle.id, 'created', null, {
        taskId: tree.rootTask.id,
        employeeId: cycle.employeeId,
        estimateMin: cycle.estimateMin,
        periods: cycle.periods,
      }),
    );
    if (placed && atomic.firstPlan && cycle.employeeId) {
      changes.push(change('atomic', atomic.taskId, 'first_plan_fixed', { firstPlan: null }, { firstPlan: atomic.firstPlan }));
      for (const per of cycle.periods) {
        writes.push(
          writeUpsert('baseline_period', `${tree.rootTask.id}-${cycle.employeeId}-${per.start}`, {
            taskId: tree.rootTask.id,
            employeeId: cycle.employeeId,
            start: per.start,
            end: per.end,
            workDays: per.workDays,
            gapBefore: per.gapBefore,
          }),
        );
      }
    }
  }
  return finalize(ws, ctx, writes, changes);
}

// ---------- Schedule commands (see scheduleCommands.ts) ----------

function decideAddDependency(ws: Workspace, predecessorId: string, successorId: string, ctx: Context): Result<DecidedChangeSet> {
  if (predecessorId === successorId) return fieldError('successorId', 'Задача не может зависеть от самой себя');
  const predTask = ws.tasks.find((t) => t.id === predecessorId);
  const succTask = ws.tasks.find((t) => t.id === successorId);
  if (!predTask || predTask.kind !== 'atomic' || predTask.trashGroupId) return fieldError('predecessorId', 'Предшественник должен быть атомарной задачей');
  if (!succTask || succTask.kind !== 'atomic' || succTask.trashGroupId) return fieldError('successorId', 'Преемник должен быть атомарной задачей');
  const issues = validateEdge({ edges: ws.dependencies }, { predecessorId, successorId });
  if (issues.length > 0) {
    const issue = issues[0];
    return fieldError(issue.field ?? 'successorId', issue.message);
  }
  const id = newId(ctx, 0, 'dep');
  const dep = { id, predecessorId, successorId };
  return finalize(ws, ctx, [writeUpsert('dependency', id, dep)], [change('dependency', id, 'created', null, dep)]);
}

function decideSaveNote(ws: Workspace, cmd: Extract<Command, { type: 'saveNote' }>, ctx: Context): Result<DecidedChangeSet> {
  const body = cmd.body ?? '';
  if (body.trim().length === 0 && cmd.scope !== 'meeting') return fieldError('body', 'Заметка не может быть пустой');
  const id = cmd.noteId ?? newId(ctx, 0, 'note');
  const existing = ws.notes.find((n) => n.id === id);
  if (existing && (existing.scope !== cmd.scope || existing.subjectId !== cmd.subjectId)) {
    return fieldError('noteId', 'Нельзя изменить привязку заметки');
  }
  const stamp = cmd.at ?? ctx.now;
  // A comment written inside a meeting belongs to it (review #18); private notes stay unbound.
  const linkedMeetingId =
    cmd.scope === 'employee_private'
      ? null
      : (cmd.meetingId ?? ctx.meetingId ?? (cmd.scope === 'meeting' ? cmd.subjectId : null));
  const note = existing
    ? { ...existing, body, updatedAt: stamp }
    : {
        id,
        scope: cmd.scope,
        subjectId: cmd.subjectId,
        meetingId: linkedMeetingId,
        body,
        createdAt: stamp,
        updatedAt: stamp,
      };
  // The common note of a draft is also kept in the meeting record itself; a
  // finished meeting stays immutable (review #15, #16).
  const meetingId = cmd.scope === 'meeting' ? (cmd.meetingId ?? cmd.subjectId) : null;
  const meeting = meetingId ? ws.meetings.find((m) => m.id === meetingId) : null;
  if (meeting?.finalSnapshotJson) return fieldError('meetingId', 'Завершённая встреча неизменяема');
  const writes: Write[] = [];
  if (meeting) writes.push(writeUpsert('meeting', meeting.id, { ...meeting, notes: body }));
  writes.push(writeUpsert('note', id, note));
  return finalize(ws, ctx, writes, [change('note', id, existing ? 'updated' : 'created', existing ? { body: existing.body } : null, { body: note.body, scope: note.scope, subjectId: note.subjectId })]);
}


function decideCreateEmployee(ws: Workspace, cmd: Extract<Command, { type: 'createEmployee' }>, ctx: Context): Result<DecidedChangeSet> {
  const fullName = (cmd.fullName ?? '').trim();
  if (!fullName) return fieldError('fullName', 'Имя сотрудника не может быть пустым');
  const role = ws.roles.find((r) => r.id === cmd.roleId);
  if (!role) return fieldError('roleId', 'Роль не найдена');
  const color = cmd.color ?? '#66C58B';
  if (!/^#[0-9a-fA-F]{3,8}$/.test(color)) return fieldError('color', 'Некорректный цвет');
  const id = newId(ctx, 0, 'emp');
  const emp: Employee = { id, roleId: role.id, fullName, color, archivedAt: null };
  return finalize(ws, ctx, [writeUpsert('employee', id, emp)], [change('employee', id, 'created', null, emp)]);
}

function decideUpdateEmployee(ws: Workspace, cmd: Extract<Command, { type: 'updateEmployee' }>, ctx: Context): Result<DecidedChangeSet> {
  const emp = ws.employees.find((e) => e.id === cmd.id);
  if (!emp) return fieldError('id', 'Сотрудник не найден');
  const fullName = typeof cmd.fullName === 'string' ? cmd.fullName.trim() : '';
  if (!fullName) return fieldError('fullName', 'Имя не может быть пустым');
  const role = ws.roles.find((r) => r.id === cmd.roleId);
  if (!role) return fieldError('roleId', 'Роль не найдена');
  if (typeof cmd.color !== 'string' || !/^#[0-9a-fA-F]{3,8}$/.test(cmd.color)) {
    return fieldError('color', 'Некорректный цвет');
  }
  const updated: Employee = { ...emp, fullName, roleId: role.id, color: cmd.color };
  const before: Record<string, unknown> = {};
  const after: Record<string, unknown> = {};
  if (emp.fullName !== updated.fullName) {
    before.fullName = emp.fullName;
    after.fullName = updated.fullName;
  }
  if (emp.roleId !== updated.roleId) {
    before.roleId = emp.roleId;
    after.roleId = updated.roleId;
  }
  if (emp.color !== updated.color) {
    before.color = emp.color;
    after.color = updated.color;
  }
  if (Object.keys(after).length === 0) return finalize(ws, ctx, [], []);
  return finalize(ws, ctx, [writeUpsert('employee', emp.id, updated)], [change('employee', emp.id, 'updated', before, after)]);
}

function decideCreateRole(ws: Workspace, cmd: Extract<Command, { type: 'createRole' }>, ctx: Context): Result<DecidedChangeSet> {
  const name = (cmd.name ?? '').trim();
  if (!name) return fieldError('name', 'Название роли не может быть пустым');
  const id = newId(ctx, 0, 'role');
  const role = { id, name, color: cmd.color ?? null, archivedAt: null };
  return finalize(ws, ctx, [writeUpsert('role', id, role)], [change('role', id, 'created', null, role)]);
}

function decideCreateWorkType(ws: Workspace, cmd: Extract<Command, { type: 'createWorkType' }>, ctx: Context): Result<DecidedChangeSet> {
  const name = (cmd.name ?? '').trim();
  if (!name) return fieldError('name', 'Название типа работы не может быть пустым');
  if (!/^#[0-9a-fA-F]{3,8}$/.test(cmd.color ?? '')) return fieldError('color', 'Некорректный цвет');
  const id = newId(ctx, 0, 'wt');
  const wt = { id, name, color: cmd.color, archivedAt: null };
  return finalize(ws, ctx, [writeUpsert('work_type', id, wt)], [change('work_type', id, 'created', null, wt)]);
}

function decideCreateAbsenceType(ws: Workspace, cmd: Extract<Command, { type: 'createAbsenceType' }>, ctx: Context): Result<DecidedChangeSet> {
  const name = (cmd.name ?? '').trim();
  const code = (cmd.code ?? '').trim();
  if (!name) return fieldError('name', 'Название вида отсутствия не может быть пустым');
  if (!code) return fieldError('code', 'Код вида отсутствия не может быть пустым');
  if (ws.absenceTypes.some((a) => a.code === code)) return fieldError('code', 'Такой код уже используется');
  const id = newId(ctx, 0, 'at');
  const at = { id, code, name, unavailable: cmd.unavailable ?? true, archivedAt: null };
  return finalize(ws, ctx, [writeUpsert('absence_type', id, at)], [change('absence_type', id, 'created', null, at)]);
}

function decideCreateTemplate(ws: Workspace, cmd: Extract<Command, { type: 'createTemplate' }>, ctx: Context): Result<DecidedChangeSet> {
  const name = (cmd.name ?? '').trim();
  if (!name) return fieldError('name', 'Название шаблона не может быть пустым');
  const templateId = newId(ctx, 0, 'tpl');
  const template = { id: templateId, name, description: cmd.description ?? null, archivedAt: null };
  const writes: Write[] = [writeUpsert('template', templateId, template)];
  const changes: Change[] = [change('template', templateId, 'created', null, template)];
  (cmd.rows ?? []).forEach((row, i) => {
    const title = (row.title ?? '').trim();
    if (!title) throw new Error('Строка шаблона без названия');
    const rowId = newId(ctx, i + 1, `tplrow${i}`);
    const tr = { id: rowId, templateId, position: i, title, workTypeId: row.workTypeId ?? null, durationDays: row.durationDays ?? null, estimateMin: row.estimateMin ?? null };
    writes.push(writeUpsert('template_row', rowId, tr));
    changes.push(change('template_row', rowId, 'created', null, tr));
  });
  return finalize(ws, ctx, writes, changes);
}

function decideAddTemplateRow(ws: Workspace, cmd: Extract<Command, { type: 'addTemplateRow' }>, ctx: Context): Result<DecidedChangeSet> {
  const template = ws.templates.find((t) => t.id === cmd.templateId);
  if (!template) return fieldError('templateId', 'Шаблон не найден');
  const title = (cmd.title ?? '').trim();
  if (!title) return fieldError('title', 'Название строки не может быть пустым');
  if (cmd.durationDays !== undefined && cmd.durationDays !== null && (typeof cmd.durationDays !== 'number' || !Number.isInteger(cmd.durationDays) || cmd.durationDays <= 0)) {
    return fieldError('durationDays', 'Длительность должна быть положительной');
  }
  if (cmd.estimateMin !== undefined && cmd.estimateMin !== null && (typeof cmd.estimateMin !== 'number' || !Number.isInteger(cmd.estimateMin) || cmd.estimateMin < 0)) {
    return fieldError('estimateMin', 'Оценка должна быть неотрицательной');
  }
  const rows = ws.templateRows.filter((r) => r.templateId === template.id);
  const position = rows.reduce((m, r) => Math.max(m, r.position), -1) + 1;
  const id = newId(ctx, 0, 'tplrow');
  const row = { id, templateId: template.id, position, title, workTypeId: cmd.workTypeId ?? null, durationDays: cmd.durationDays ?? null, estimateMin: cmd.estimateMin ?? null };
  return finalize(ws, ctx, [writeUpsert('template_row', id, row)], [change('template_row', id, 'created', null, row)]);
}

function decideRemoveTemplateRow(ws: Workspace, cmd: Extract<Command, { type: 'removeTemplateRow' }>, ctx: Context): Result<DecidedChangeSet> {
  const row = ws.templateRows.find((r) => r.id === cmd.rowId && r.templateId === cmd.templateId);
  if (!row) return fieldError('rowId', 'Строка шаблона не найдена');
  const edges = ws.templateEdges.filter((e) => e.templateId === cmd.templateId && (e.predecessorRowId === row.id || e.successorRowId === row.id));
  const writes: Write[] = [
    { entity: 'template_row', op: 'delete', id: row.id },
    ...edges.map((e) => ({ entity: 'template_edge' as const, op: 'delete' as const, id: `${e.templateId}:${e.predecessorRowId}:${e.successorRowId}` })),
  ];
  const changes: Change[] = [change('template_row', row.id, 'deleted', row, null)];
  return finalize(ws, ctx, writes, changes);
}

function templateReachable(edges: Workspace['templateEdges'], templateId: string, fromRowId: string, targetRowId: string): boolean {
  const adj = new Map<string, string[]>();
  for (const e of edges) {
    if (e.templateId !== templateId) continue;
    const list = adj.get(e.predecessorRowId) ?? [];
    list.push(e.successorRowId);
    adj.set(e.predecessorRowId, list);
  }
  const stack = [fromRowId];
  const seen = new Set<string>();
  while (stack.length > 0) {
    const cur = stack.pop() as string;
    if (cur === targetRowId) return true;
    if (seen.has(cur)) continue;
    seen.add(cur);
    for (const next of adj.get(cur) ?? []) stack.push(next);
  }
  return false;
}

function decideAddTemplateEdge(ws: Workspace, cmd: Extract<Command, { type: 'addTemplateEdge' }>, ctx: Context): Result<DecidedChangeSet> {
  const template = ws.templates.find((t) => t.id === cmd.templateId && !t.archivedAt);
  if (!template) return fieldError('templateId', 'Шаблон не найден');
  const pred = ws.templateRows.find((r) => r.id === cmd.predecessorRowId && r.templateId === template.id);
  const succ = ws.templateRows.find((r) => r.id === cmd.successorRowId && r.templateId === template.id);
  if (!pred || !succ) return fieldError('rowId', 'Строка шаблона не найдена');
  if (pred.id === succ.id) return fieldError('successorRowId', 'Строка не может зависеть от себя');
  if (ws.templateEdges.some((e) => e.templateId === template.id && e.predecessorRowId === pred.id && e.successorRowId === succ.id)) {
    return fieldError('successorRowId', 'Связь уже существует');
  }
  if (templateReachable(ws.templateEdges, template.id, succ.id, pred.id)) {
    return fieldError('successorRowId', 'Связь создаёт цикл в шаблоне');
  }
  const id = `${template.id}:${pred.id}:${succ.id}`;
  const edge = { templateId: template.id, predecessorRowId: pred.id, successorRowId: succ.id };
  return finalize(ws, ctx, [writeUpsert('template_edge', id, edge)], [change('template_edge', id, 'created', null, edge)]);
}

function decideRemoveTemplateEdge(ws: Workspace, cmd: Extract<Command, { type: 'removeTemplateEdge' }>, ctx: Context): Result<DecidedChangeSet> {
  const edge = ws.templateEdges.find(
    (e) => e.templateId === cmd.templateId && e.predecessorRowId === cmd.predecessorRowId && e.successorRowId === cmd.successorRowId,
  );
  if (!edge) return fieldError('rowId', 'Связь шаблона не найдена');
  const id = `${edge.templateId}:${edge.predecessorRowId}:${edge.successorRowId}`;
  return finalize(
    ws,
    ctx,
    [{ entity: 'template_edge', op: 'delete', id, data: { ...edge } }],
    [change('template_edge', id, 'deleted', edge, null)],
  );
}

function decideDeleteTemplate(ws: Workspace, cmd: Extract<Command, { type: 'deleteTemplate' }>, ctx: Context): Result<DecidedChangeSet> {
  const template = ws.templates.find((t) => t.id === cmd.templateId);
  if (!template) return fieldError('templateId', 'Шаблон не найден');
  const rows = ws.templateRows.filter((r) => r.templateId === cmd.templateId);
  const writes: Write[] = [
    ...rows.map((r) => ({ entity: 'template_row' as const, op: 'delete' as const, id: r.id })),
    { entity: 'template', op: 'archive', id: template.id, data: { archivedAt: ctx.now } },
  ];
  const changes: Change[] = [
    ...rows.map((r) => change('template_row', r.id, 'deleted', r, null)),
    change('template', template.id, 'archived', template, { ...template, archivedAt: ctx.now }),
  ];
  return finalize(ws, ctx, writes, changes);
}

// ---------- changeStatus (T13) ----------

/** Real allocation provider used by closing: distributes the estimate over the planned periods (T17). */
export function allocatePlan(cycle: Cycle, cal: WorkCalendar, standardDayMinutes: number): AllocationResult {
  return allocate(cycle, cal, standardDayMinutes);
}

function decideChangeStatus(ws: Workspace, cmd: Extract<Command, { type: 'changeStatus' }>, ctx: Context): Result<DecidedChangeSet> {
  const task = ws.tasks.find((t) => t.id === cmd.taskId);
  if (!task) return fieldError('taskId', 'Задача не найдена');
  if (task.trashGroupId) return fieldError('taskId', 'Задача находится в корзине');
  if (task.kind !== 'atomic') return fieldError('taskId', 'Статус составной задачи вычисляется автоматически');
  const atomic = ws.atomics.find((a) => a.taskId === task.id);
  if (!atomic) return fieldError('taskId', 'Атомарная задача не найдена');
  const cycles = ws.cycles.filter((c) => c.taskId === task.id);
  const cal = effectiveCalendar(ws);
  let result;
  try {
    result = transition(
      { task, atomic, cycles },
      cmd.to,
      ctx,
      {
        calendar: cal,
        standardDayMinutes: ws.settings.standardWorkdayMinutes,
        allocationProvider: allocatePlan,
        comment: cmd.comment ?? null,
      },
    );
  } catch (e) {
    if (e instanceof CycleTransitionError) return err({ code: e.code, message: e.message, field: e.field });
    return err({ code: 'VALIDATION_ERROR', message: e instanceof Error ? e.message : 'Недопустимая смена статуса' });
  }
  const writes: Write[] = result.writes.map((w) => ({ entity: w.entity, op: w.op, id: w.id, data: w.data }));
  const changes: Change[] = result.changes.map((c) => ({
    entityKind: c.entityKind,
    entityId: c.entityId,
    type: c.type,
    before: c.before,
    after: c.after,
    comment: c.comment,
  }));
  // Closing/reopening a child recalculates the composite parent closure
  if (task.parentId) {
    const nextWs: Workspace = {
      ...ws,
      atomics: ws.atomics.map((a) => (a.taskId === task.id ? result.atomic : a)),
    };
    const sync = syncParentClosure(nextWs, task.parentId, ctx);
    if (sync) {
      writes.push(...sync.writes.map((w) => ({ entity: w.entity, op: w.op, id: w.id, data: w.data })));
      changes.push(...sync.changes.map((c) => change(c.entityKind, c.entityId, c.type, c.before, c.after, c.comment)));
    }
  }
  return finalize(ws, ctx, writes, changes);
}

// ---------- Agreed deadline commands (T14) ----------

function decideRenegotiateDeadline(ws: Workspace, cmd: Extract<Command, { type: 'renegotiateDeadline' }>, ctx: Context): Result<DecidedChangeSet> {
  const task = ws.tasks.find((t) => t.id === cmd.taskId);
  if (!task) return fieldError('taskId', 'Задача не найдена');
  if (task.trashGroupId) return fieldError('taskId', 'Задача находится в корзине');
  if (task.kind !== 'composite') return fieldError('taskId', 'Согласованный срок задаётся только для составной задачи');
  const comp = ws.composites.find((c) => c.taskId === task.id);
  if (!comp) return fieldError('taskId', 'Составная задача не найдена');
  try {
    const res = renegotiate(comp, cmd.day, cmd.comment ?? null, ctx);
    const writes: Write[] = res.writes.map((w) => ({ entity: w.entity, op: w.op, id: w.id, data: w.data }));
    const changes: Change[] = res.changes.map((c) => change(c.entityKind, c.entityId, c.type, c.before, c.after, c.comment));
    return finalize(ws, ctx, writes, changes);
  } catch (e) {
    if (e instanceof DeadlineError) return err({ code: e.code, message: e.message, field: e.field });
    return err({ code: 'VALIDATION_ERROR', message: e instanceof Error ? e.message : 'Недопустимый срок' });
  }
}

function decideCorrectClosedOn(ws: Workspace, cmd: Extract<Command, { type: 'correctClosedOn' }>, ctx: Context): Result<DecidedChangeSet> {
  const task = ws.tasks.find((t) => t.id === cmd.taskId);
  if (!task) return fieldError('taskId', 'Задача не найдена');
  if (task.trashGroupId) return fieldError('taskId', 'Задача находится в корзине');
  if (task.kind !== 'composite') return fieldError('taskId', 'Дата закрытия корректируется только у составной задачи');
  const comp = ws.composites.find((c) => c.taskId === task.id);
  if (!comp) return fieldError('taskId', 'Составная задача не найдена');
  try {
    const res = correctClosedOn(comp, cmd.day, ctx);
    const writes: Write[] = res.writes.map((w) => ({ entity: w.entity, op: w.op, id: w.id, data: w.data }));
    const changes: Change[] = res.changes.map((c) => change(c.entityKind, c.entityId, c.type, c.before, c.after, c.comment));
    return finalize(ws, ctx, writes, changes);
  } catch (e) {
    if (e instanceof DeadlineError) return err({ code: e.code, message: e.message, field: e.field });
    return err({ code: 'VALIDATION_ERROR', message: e instanceof Error ? e.message : 'Недопустимая дата закрытия' });
  }
}


/** T23: move a task tree to the trash (soft deletion, one group per operation). */
function decideDeleteTask(ws: Workspace, cmd: Extract<Command, { type: 'deleteTask' }>, ctx: Context): Result<DecidedChangeSet> {
  const groupId = newId(ctx, 0, 'trash');
  const plan = trashTree(ws, cmd.taskId, ctx, groupId);
  if (!plan) return fieldError('taskId', 'Задача не найдена или уже в корзине');
  const writes: Write[] = [writeUpsert('trash_group', plan.group.id, plan.group)];
  const changes: Change[] = [change('trash_group', plan.group.id, 'created', null, plan.group)];
  for (const id of plan.taskIds) {
    const task = ws.tasks.find((t) => t.id === id);
    if (!task) continue;
    writes.push({ entity: 'task', op: 'trash', id, data: { trashGroupId: plan.group.id } });
    changes.push(change('task', id, 'trashed', { trashGroupId: task.trashGroupId }, { trashGroupId: plan.group.id }));
  }
  return finalize(ws, ctx, writes, changes);
}

/** T23: restore the whole group; blocked when a Jira key of the group is already taken. */
function decideRestoreTrashGroup(
  ws: Workspace,
  cmd: Extract<Command, { type: 'restoreTrashGroup' }>,
  ctx: Context,
): Result<DecidedChangeSet> {
  const plan = restoreGroup(ws, cmd.groupId);
  if (plan.taskIds.length === 0) return fieldError('groupId', 'Группа корзины не найдена');
  if (plan.blocked) return fieldError('groupId', plan.blocked);
  const writes: Write[] = [];
  const changes: Change[] = [];
  for (const id of plan.taskIds) {
    const task = ws.tasks.find((t) => t.id === id);
    if (!task) continue;
    writes.push({ entity: 'task', op: 'restore', id, data: {} });
    changes.push(change('task', id, 'restored', { trashGroupId: task.trashGroupId }, { trashGroupId: null }));
  }
  writes.push({ entity: 'trash_group', op: 'delete', id: cmd.groupId, data: {} });
  changes.push(change('trash_group', cmd.groupId, 'deleted', { id: cmd.groupId }, null));
  return finalize(ws, ctx, writes, changes);
}

/** T23: remove the expired groups; live work, private notes and meeting snapshots stay intact. */
function decidePurgeDue(ws: Workspace, cmd: Extract<Command, { type: 'purgeDue' }>, ctx: Context): Result<DecidedChangeSet> {
  const plan = purgePlan(ws, cmd.now);
  const writes: Write[] = [];
  const changes: Change[] = [];
  if (plan.groups.length === 0) return finalize(ws, ctx, writes, changes);
  for (const id of plan.dependencyIds) {
    writes.push({ entity: 'dependency', op: 'delete', id, data: {} });
    changes.push(change('dependency', id, 'deleted', null, null));
  }
  for (const id of plan.noteIds) {
    writes.push({ entity: 'note', op: 'delete', id, data: {} });
    changes.push(change('note', id, 'deleted', null, null));
  }
  for (const id of plan.cycleIds) {
    writes.push({ entity: 'cycle', op: 'delete', id, data: {} });
    changes.push(change('cycle', id, 'deleted', null, null));
  }
  for (const id of plan.baselineTaskIds) {
    writes.push({ entity: 'baseline_period', op: 'delete', id, data: {} });
  }
  for (const id of plan.taskIds) {
    const task = ws.tasks.find((t) => t.id === id);
    if (!task) continue;
    writes.push({ entity: task.kind === 'composite' ? 'composite' : 'atomic', op: 'delete', id, data: {} });
    writes.push({ entity: 'task', op: 'delete', id, data: {} });
    changes.push(change('task', id, 'purged', { trashGroupId: task.trashGroupId }, null));
  }
  for (const group of plan.groups) {
    writes.push({ entity: 'trash_group', op: 'delete', id: group.id, data: {} });
    changes.push(change('trash_group', group.id, 'purged', group, null));
  }
  return finalize(ws, ctx, writes, changes);
}


const CALENDAR_DAY_KINDS: readonly DayKind[] = ['workday', 'weekend', 'holiday', 'short', 'working_weekend'];

/** T24: import the annual calendar into the import layer; manual corrections keep priority. */
function decideImportCalendar(
  ws: Workspace,
  cmd: Extract<Command, { type: 'importCalendar' }>,
  ctx: Context,
): Result<DecidedChangeSet> {
  if (!Number.isInteger(cmd.year) || cmd.year < 2000 || cmd.year > 2100) {
    return fieldError('year', 'Некорректный год календаря');
  }
  if (!cmd.country.trim()) return fieldError('country', 'Не указан регион календаря');
  if (!cmd.source.trim()) return fieldError('source', 'Не указан источник календаря');
  // Every line is validated before anything is written: one bad row rejects the
  // whole ChangeSet, so the import is applied atomically (review #04).
  const seen = new Set<string>();
  for (const day of cmd.days) {
    if (!isDateOnly(day.day)) return fieldError('days', 'Некорректная дата в календаре');
    if (day.day.slice(0, 4) !== String(cmd.year)) {
      return fieldError('days', `Дата ${day.day} не относится к ${cmd.year} году`);
    }
    if (seen.has(day.day)) return fieldError('days', `День ${day.day} указан дважды`);
    if (!CALENDAR_DAY_KINDS.includes(day.kind)) {
      return fieldError('kind', `Недопустимый вид дня ${day.day}`);
    }
    if (!Number.isInteger(day.minutes) || day.minutes < 0 || day.minutes > 1440) {
      return fieldError('minutes', `Некорректная длительность дня ${day.day}`);
    }
    if (day.label !== null && typeof day.label !== 'string') {
      return fieldError('label', `Некорректное название дня ${day.day}`);
    }
    seen.add(day.day);
  }

  const importId = newId(ctx, 0, 'cal');
  const writes: Write[] = [];
  const changes: Change[] = [];
  const importRecord = {
    id: importId,
    year: cmd.year,
    country: cmd.country,
    source: cmd.source,
    importedAt: cmd.importedAt,
  };
  // calendar_day.import_id references calendar_imports(id): the import record
  // is always written first (review #04, C4).
  writes.push(writeUpsert('calendar_import', importId, importRecord));
  changes.push(change('calendar_import', importId, 'created', null, importRecord));

  // Replace the import layer of this year only: days missing from the new
  // version are removed, other years and manual corrections stay untouched.
  for (const [day, existing] of Object.entries(ws.calendar.imports ?? {})) {
    if (!(existing.year === cmd.year || day.startsWith(`${cmd.year}-`))) continue;
    if (seen.has(day)) continue;
    writes.push({ entity: 'calendar_day', op: 'delete', id: day, data: { day, layer: 'import' } });
    changes.push(change('calendar_day', day, 'removed', existing, null));
  }
  for (const day of cmd.days) {
    const data = {
      day: day.day,
      layer: 'import',
      kind: day.kind,
      minutes: day.minutes,
      label: day.label,
      year: cmd.year,
      source: cmd.source,
      importId,
      importDay: day.day,
    };
    writes.push(writeUpsert('calendar_day', day.day, data));
    changes.push(
      change('calendar_day', day.day, 'imported', ws.calendar.imports?.[day.day] ?? null, data),
    );
  }

  if (cmd.moves && cmd.moves.length > 0) {
    const nextCalendar = calendarWithImportDays(
      ws,
      cmd.year,
      cmd.days.map((day) => ({ ...day, year: cmd.year, source: cmd.source })),
      cmd.source,
    );
    const nextWs: Workspace = { ...ws, calendar: nextCalendar };
    const movedTasks = new Set<string>();
    for (const planned of cmd.moves) {
      if (!isDateOnly(planned.grabbedDay) || !isDateOnly(planned.to) || !isDateOnly(planned.targetDay)) {
        return fieldError('moves', 'Некорректная дата переноса работы');
      }
      if (planned.grabbedDay > planned.to) {
        return fieldError('moves', 'Дата окончания переноса раньше даты начала');
      }
      if (movedTasks.has(planned.taskId)) {
        return fieldError('moves', 'Работа указана для переноса дважды');
      }
      movedTasks.add(planned.taskId);
      const res = scheduleChange(
        nextWs,
        planned.taskId,
        (cycle, cal) => shiftAfterAbsence(cycle, planned.employeeId, planned.grabbedDay, planned.to, cal),
        ctx,
        'moved',
      );
      if (!res.ok) return res;
      writes.push(...res.value.writes);
      changes.push(...res.value.changes);
    }
  }
  return finalize(ws, ctx, writes, changes);
}

/** T24: change the standard working week (0 means a day off, up to 24 hours). */
function decideSetCalendarWeek(
  ws: Workspace,
  cmd: Extract<Command, { type: 'setCalendarWeek' }>,
  ctx: Context,
): Result<DecidedChangeSet> {
  if (!Number.isInteger(cmd.weekday) || cmd.weekday < 0 || cmd.weekday > 6) {
    return fieldError('weekday', 'Некорректный день недели');
  }
  if (!Number.isInteger(cmd.minutes) || cmd.minutes < 0 || cmd.minutes > 1440) {
    return fieldError('minutes', 'Некорректная длительность рабочего дня');
  }
  const previous = ws.calendar.weeklyMinutes[cmd.weekday] ?? 0;
  if (previous === cmd.minutes) return finalize(ws, ctx, [], []);
  const nextWeekly = [...ws.calendar.weeklyMinutes];
  nextWeekly[cmd.weekday] = cmd.minutes;
  const issues = validateCalendar({ ...ws.calendar, weeklyMinutes: nextWeekly });
  if (issues.length > 0) return fieldError('minutes', issues[0]);
  const data = { weekday: cmd.weekday, minutes: cmd.minutes };
  return finalize(ws, ctx, [writeUpsert('calendar_weekly', String(cmd.weekday), data)], [
    change(
      'calendar_weekly',
      String(cmd.weekday),
      'updated',
      { weekday: cmd.weekday, minutes: previous },
      data,
    ),
  ]);
}

/** T24: manual correction of a day (override layer, priority over the import). */
function decideSetCalendarDay(
  ws: Workspace,
  cmd: Extract<Command, { type: 'setCalendarDay' }>,
  ctx: Context,
): Result<DecidedChangeSet> {
  if (!isDateOnly(cmd.day)) return fieldError('day', 'Некорректная дата');
  if (cmd.minutes < 0) return fieldError('minutes', 'Отрицательная длительность рабочего дня');
  const data = {
    day: cmd.day,
    layer: cmd.layer,
    kind: cmd.kind,
    minutes: cmd.minutes,
    label: cmd.label,
  };
  const previous = ws.calendar[cmd.layer === 'override' ? 'overrides' : 'imports']?.[cmd.day] ?? null;
  return finalize(ws, ctx, [writeUpsert('calendar_day', cmd.day, data)], [
    change('calendar_day', cmd.day, 'corrected', previous, data),
  ]);
}


/** T25: apply new availability and the selected replan in one transaction. */
function decideApplyAbsences(
  ws: Workspace,
  cmd: Extract<Command, { type: 'applyAbsences' }>,
  ctx: Context,
): Result<DecidedChangeSet> {
  const writes: Write[] = [];
  const changes: Change[] = [];
  for (const absence of cmd.absences) {
    if (!isDateOnly(absence.start) || !isDateOnly(absence.end)) {
      return fieldError('start', 'Некорректная дата отсутствия');
    }
    if (absence.start > absence.end) return fieldError('end', 'Дата окончания раньше даты начала');
    if (!ws.employees.some((e) => e.id === absence.employeeId)) {
      return fieldError('employeeId', 'Сотрудник не найден');
    }
    if (!ws.absenceTypes.some((t) => t.id === absence.typeId)) {
      return fieldError('typeId', 'Тип отсутствия не найден');
    }
    const id = `absence-${absence.employeeId}-${absence.typeId}-${absence.start}`;
    const record = {
      id,
      employeeId: absence.employeeId,
      typeId: absence.typeId,
      start: absence.start,
      end: absence.end,
      comment: absence.comment ?? null,
    };
    writes.push(writeUpsert('absence', id, record));
    changes.push(change('absence', id, 'created', null, record));
  }
  // The replan is calculated on the calendar with the new availability.
  const cal = calendarWithAbsences(
    ws,
    cmd.absences.map((a) => ({ employeeId: a.employeeId, typeId: a.typeId, start: a.start, end: a.end })),
  );
  for (const planned of cmd.moves) {
    const res = scheduleChange(
      ws,
      planned.taskId,
      (cycle) => shiftAfterAbsence(cycle, planned.employeeId, planned.grabbedDay, planned.to, cal),
      ctx,
      'moved',
    );
    if (!res.ok) return res;
    writes.push(...res.value.writes);
    changes.push(...res.value.changes);
  }
  return finalize(ws, ctx, writes, changes);
}


/** T27 (review #14, #16): open the one unfinished draft or create it with a unique id. */
function decideStartMeeting(
  ws: Workspace,
  cmd: Extract<Command, { type: 'startMeeting' }>,
  ctx: Context,
): Result<DecidedChangeSet> {
  if (!cmd.meetingId) return fieldError('meetingId', 'Не указан идентификатор встречи');
  if (!cmd.startedAt) return fieldError('startedAt', 'Некорректное время встречи');
  const date = cmd.date ?? ctx.today;
  if (!isDateOnly(date)) return fieldError('date', 'Некорректная дата встречи');
  const existing = ws.meetings.find((m) => !m.endedAt && !m.finalSnapshotJson);
  if (existing) {
    if (existing.id === cmd.meetingId) return finalize(ws, ctx, [], []);
    return fieldError('meetingId', 'Незавершённая встреча уже открыта');
  }
  if (ws.meetings.some((m) => m.id === cmd.meetingId)) {
    return fieldError('meetingId', 'Идентификатор встречи уже используется');
  }
  const record = {
    id: cmd.meetingId,
    startedAt: cmd.startedAt,
    endedAt: null,
    previousEnd: cmd.previousEnd ?? null,
    stage: 1,
    cursorId: null,
    notes: '',
    finalSnapshotJson: null,
    date,
  };
  const writes: Write[] = [writeUpsert('meeting', cmd.meetingId, record)];
  const seen = new Set<string>();
  let position = 0;
  for (const seed of cmd.agenda ?? []) {
    if (!seed?.subjectId) continue;
    const kind = seed.subjectKind || 'task';
    const key = `${kind}:${seed.subjectId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const item = {
      meetingId: cmd.meetingId,
      stage: 1,
      subjectKind: kind,
      subjectId: seed.subjectId,
      position,
      discussedAt: null,
      skippedReason: null,
    };
    position += 1;
    writes.push(writeUpsert('agenda_item', `${cmd.meetingId}:1:${key}`, item));
  }
  return finalize(ws, ctx, writes, [
    change('meeting', cmd.meetingId, 'created', null, { id: cmd.meetingId, startedAt: cmd.startedAt, date }),
  ]);
}

/** T27 (review #14): persist the discussion mark of the first stage in the draft. */
function decideSetMeetingDiscussed(
  ws: Workspace,
  cmd: Extract<Command, { type: 'setMeetingDiscussed' }>,
  ctx: Context,
): Result<DecidedChangeSet> {
  const meeting = ws.meetings.find((m) => m.id === cmd.meetingId);
  if (!meeting) return fieldError('meetingId', 'Встреча не найдена');
  if (meeting.finalSnapshotJson) return fieldError('meetingId', 'Завершённая встреча неизменяема');
  const existing = ws.agendaItems.find(
    (item) =>
      item.meetingId === cmd.meetingId &&
      item.stage === 1 &&
      item.subjectId === cmd.taskId,
  );
  const wasDiscussed = Boolean(existing?.discussedAt);
  if (existing && wasDiscussed === cmd.discussed) return finalize(ws, ctx, [], []);
  if (!existing && !cmd.discussed) return finalize(ws, ctx, [], []);
  const subjectKind = existing?.subjectKind ?? 'task';
  const item = {
    meetingId: cmd.meetingId,
    stage: 1,
    subjectKind,
    subjectId: cmd.taskId,
    position: existing?.position ?? cmd.position ?? 0,
    discussedAt: cmd.discussed ? ctx.now : null,
    skippedReason: existing?.skippedReason ?? null,
  };
  return finalize(ws, ctx, [
    writeUpsert('agenda_item', `${cmd.meetingId}:1:${subjectKind}:${cmd.taskId}`, item),
  ], []);
}

/** T28: finish the meeting and store its immutable snapshot. */
function decideFinalizeMeeting(
  ws: Workspace,
  cmd: Extract<Command, { type: 'finalizeMeeting' }>,
  ctx: Context,
): Result<DecidedChangeSet> {
  const existing = ws.meetings.find((m) => m.id === cmd.meetingId);
  if (existing?.finalSnapshotJson) return fieldError('meetingId', 'Встреча уже завершена');
  if (cmd.date !== undefined && !isDateOnly(cmd.date)) return fieldError('date', 'Некорректная дата встречи');
  const date = existing
    ? meetingDateOf(existing, cmd.date ?? ctx.today)
    : (cmd.date ?? ctx.today);
  const snapshot = finalizeMeeting(ws, cmd.meetingId, ctx, {
    discussed: cmd.discussed,
    notes: cmd.notes,
    startedAt: cmd.startedAt,
    previousEnd: existing?.previousEnd ?? null,
    date,
  });
  const record = {
    id: cmd.meetingId,
    startedAt: cmd.startedAt,
    endedAt: ctx.now,
    previousEnd: existing?.previousEnd ?? null,
    stage: 2,
    cursorId: existing?.cursorId ?? null,
    notes: cmd.notes,
    finalSnapshotJson: JSON.stringify(snapshot),
    date,
  };
  return finalize(ws, ctx, [writeUpsert('meeting', cmd.meetingId, record)], [
    change('meeting', cmd.meetingId, 'finalized', null, { id: cmd.meetingId, endedAt: ctx.now }),
  ]);
}

export function decide(ws: Workspace, command: Command, ctx: Context): Result<DecidedChangeSet> {
  // A finished meeting is immutable: no command may add late events with its id (R11).
  if (ctx.meetingId) {
    const meeting = ws.meetings.find((m) => m.id === ctx.meetingId);
    if (meeting?.finalSnapshotJson) {
      return err({
        code: 'MEETING_FINALIZED',
        message: 'Встреча завершена. Начните новую встречу.',
      });
    }
  }
  switch (command.type) {
    case 'setField':
      return decideSetField(ws, command, ctx);
    case 'createAtomic':
      return decideCreateAtomic(ws, command.input, ctx);
    case 'createTaskTree':
      return decideCreateTaskTree(ws, command.input, ctx);
    case 'placeCycle':
      return scheduleChange(
        ws,
        command.taskId,
        (cycle, cal) => place(cycle, command.employeeId, command.start, cal, ws.settings.standardWorkdayMinutes),
        ctx,
        'planned',
      );
    case 'moveCycle':
      return scheduleChange(
        ws,
        command.taskId,
        (cycle, cal) => move(cycle, command.grabbedDay, command.targetDay, command.targetEmployeeId, cal),
        ctx,
        'moved',
      );
    case 'resizePeriod':
      return scheduleChange(
        ws,
        command.taskId,
        (cycle, cal) => resize(cycle, command.periodId, command.edge, command.day, cal),
        ctx,
        'resized',
      );
    case 'splitPeriod':
      return scheduleChange(ws, command.taskId, (cycle, cal) => split(cycle, command.day, cal), ctx, 'split');
    case 'setGap':
      return scheduleChange(ws, command.taskId, (cycle, cal) => setGap(cycle, command.periodId, command.gapBefore, cal), ctx, 'gap_changed');
    case 'mergePeriods':
      return scheduleChange(ws, command.taskId, (cycle, cal) => mergeWithPrevious(cycle, command.periodId, cal), ctx, 'merged');
    case 'unplanTask':
      return scheduleChange(ws, command.taskId, (cycle) => unplan(cycle), ctx, 'unplanned');
    case 'addDependency':
      return decideAddDependency(ws, command.predecessorId, command.successorId, ctx);
    case 'removeDependency': {
      const dep = ws.dependencies.find((d) => d.id === command.id);
      if (!dep) return fieldError('id', 'Связь не найдена');
      return finalize(ws, ctx, [{ entity: 'dependency', op: 'delete', id: dep.id }], [change('dependency', dep.id, 'removed', dep, null)]);
    }
    case 'saveNote':
      return decideSaveNote(ws, command, ctx);
    case 'deleteNote': {
      const note = ws.notes.find((n) => n.id === command.noteId);
      if (!note) return fieldError('noteId', 'Заметка не найдена');
      return finalize(ws, ctx, [{ entity: 'note', op: 'delete', id: note.id }], [change('note', note.id, 'deleted', note, null)]);
    }
    case 'createEmployee':
      return decideCreateEmployee(ws, command, ctx);
    case 'updateEmployee':
      return decideUpdateEmployee(ws, command, ctx);
    case 'createRole':
      return decideCreateRole(ws, command, ctx);
    case 'createWorkType':
      return decideCreateWorkType(ws, command, ctx);
    case 'createAbsenceType':
      return decideCreateAbsenceType(ws, command, ctx);
    case 'createTemplate':
      try {
        return decideCreateTemplate(ws, command, ctx);
      } catch (e) {
        return fieldError('title', e instanceof Error ? e.message : 'Некорректный шаблон');
      }
    case 'addTemplateRow':
      return decideAddTemplateRow(ws, command, ctx);
    case 'removeTemplateRow':
      return decideRemoveTemplateRow(ws, command, ctx);
    case 'addTemplateEdge':
      return decideAddTemplateEdge(ws, command, ctx);
    case 'removeTemplateEdge':
      return decideRemoveTemplateEdge(ws, command, ctx);
    case 'deleteTemplate':
      return decideDeleteTemplate(ws, command, ctx);
    case 'changeStatus':
      return decideChangeStatus(ws, command, ctx);
    case 'renegotiateDeadline':
      return decideRenegotiateDeadline(ws, command, ctx);
    case 'correctClosedOn':
      return decideCorrectClosedOn(ws, command, ctx);
    case 'deleteTask':
      return decideDeleteTask(ws, command, ctx);
    case 'restoreTrashGroup':
      return decideRestoreTrashGroup(ws, command, ctx);
    case 'purgeDue':
      return decidePurgeDue(ws, command, ctx);
    case 'startMeeting':
      return decideStartMeeting(ws, command, ctx);
    case 'setMeetingDiscussed':
      return decideSetMeetingDiscussed(ws, command, ctx);
    case 'finalizeMeeting':
      return decideFinalizeMeeting(ws, command, ctx);
    case 'applyAbsences':
      return decideApplyAbsences(ws, command, ctx);
    case 'importCalendar':
      return decideImportCalendar(ws, command, ctx);
    case 'setCalendarWeek':
      return decideSetCalendarWeek(ws, command, ctx);
    case 'setCalendarDay':
      return decideSetCalendarDay(ws, command, ctx);
    default:
      return fieldError('type', 'Неизвестная команда');
  }
}

export function tryApplyLocal(ws: Workspace, command: Command, ctx: Context): Result<{ ws: Workspace; changeSet: DecidedChangeSet }> {
  const res = decide(ws, command, ctx);
  if (!res.ok) return res;
  return ok({ ws: cloneWs(ws), changeSet: res.value });
}

export function validDay(value: unknown, field = 'day'): Result<DateOnly> {
  if (typeof value !== 'string' || !isDateOnly(value)) return fieldError(field, 'Некорректная дата');
  return ok(value);
}
