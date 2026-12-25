/** In-memory adapter for unit/component tests (no Tauri, synthetic data only). */
import type { ApplyChangesResult, ChangeSet } from '../../src/application/contracts';
import { err, ok, type Result } from '../../src/application/contracts';
import type { WorkspaceAdapter } from '../../src/application/store';
import type { Workspace } from '../../src/domain/model';
import { cloneWs } from '../../src/domain/model';

export interface FakeAdapterHooks {
  delay?: (call: number) => number;
  failApply?: (call: number, input: ChangeSet) => { code: string; message: string; retryable?: boolean } | null;
  failRead?: (call: number) => { code: string; message: string } | null;
  /** Simulates a lost response after the change was committed (C4 retry). */
  loseResponse?: (call: number, input: ChangeSet) => { code: string; message: string; retryable?: boolean } | null;
  /**
   * Dev stand only (R10): mirrors the native day sync on read, so the workspace
   * day and revision move when the local day changes.
   */
  syncDay?: () => string | null;
}

export function applyWritesToWorkspace(ws: Workspace, input: ChangeSet): Workspace {
  const next = cloneWs(ws);
  next.rev += 1;
  for (const w of input.writes) {
    const d = (w.data ?? {}) as Record<string, unknown>;
    switch (w.entity) {
      case 'task': {
        const idx = next.tasks.findIndex((t) => t.id === w.id);
        if (w.op === 'delete') {
          next.tasks = next.tasks.filter((t) => t.id !== w.id);
        } else if (w.op === 'trash') {
          if (idx >= 0) next.tasks[idx].trashGroupId = (d.trashGroupId as string) ?? null;
        } else if (w.op === 'restore') {
          if (idx >= 0) next.tasks[idx].trashGroupId = null;
        } else if (idx >= 0) {
          next.tasks[idx] = { ...next.tasks[idx], ...(d as object), kind: next.tasks[idx].kind, id: w.id } as Workspace['tasks'][number];
        } else {
          next.tasks.push({ ...(d as object), id: w.id } as Workspace['tasks'][number]);
        }
        break;
      }
      case 'atomic': {
        const taskId = (d.taskId as string) ?? w.id;
        const idx = next.atomics.findIndex((a) => a.taskId === taskId);
        if (w.op === 'delete') {
          next.atomics = next.atomics.filter((a) => a.taskId !== taskId);
          next.cycles = next.cycles.filter((c) => c.taskId !== taskId);
          next.baselinePeriods = next.baselinePeriods.filter((b) => b.taskId !== taskId);
        } else if (idx >= 0) next.atomics[idx] = { ...next.atomics[idx], ...(d as object), taskId } as Workspace['atomics'][number];
        else next.atomics.push({ ...(d as object), taskId } as Workspace['atomics'][number]);
        break;
      }
      case 'cycle': {
        const idx = next.cycles.findIndex((c) => c.id === w.id);
        if (w.op === 'delete') {
          next.cycles = next.cycles.filter((c) => c.id !== w.id);
          next.frozenDays = next.frozenDays.filter((f) => f.cycleId !== w.id);
          next.atomics = next.atomics.filter((a) => a.latestCycleId !== w.id);
        } else if (idx >= 0) next.cycles[idx] = { ...next.cycles[idx], ...(d as object), id: w.id } as Workspace['cycles'][number];
        else next.cycles.push({ ...(d as object), id: w.id } as Workspace['cycles'][number]);
        break;
      }
      case 'composite': {
        const taskId = (d.taskId as string) ?? w.id;
        const idx = next.composites.findIndex((c) => c.taskId === taskId);
        if (w.op === 'delete') next.composites = next.composites.filter((c) => c.taskId !== taskId);
        else if (idx >= 0) next.composites[idx] = { ...next.composites[idx], ...(d as object), taskId } as Workspace['composites'][number];
        else next.composites.push({ ...(d as object), taskId } as Workspace['composites'][number]);
        break;
      }
      case 'employee': {
        const idx = next.employees.findIndex((e) => e.id === w.id);
        const existing = idx >= 0 ? next.employees[idx] : null;
        if (w.op === 'archive') {
          if (idx >= 0) next.employees[idx].archivedAt = (d.archivedAt as string) ?? new Date().toISOString();
        } else if (idx >= 0) {
          next.employees[idx] = { ...existing!, ...(d as object), id: w.id } as Workspace['employees'][number];
        } else {
          next.employees.push({ ...(d as object), id: w.id } as Workspace['employees'][number]);
        }
        break;
      }
      case 'role': {
        const idx = next.roles.findIndex((r) => r.id === w.id);
        if (w.op === 'archive') {
          if (idx >= 0) next.roles[idx].archivedAt = (d.archivedAt as string) ?? new Date().toISOString();
        } else if (idx >= 0) next.roles[idx] = { ...next.roles[idx], ...(d as object), id: w.id } as Workspace['roles'][number];
        else next.roles.push({ ...(d as object), id: w.id } as Workspace['roles'][number]);
        break;
      }
      case 'work_type': {
        const idx = next.workTypes.findIndex((r) => r.id === w.id);
        if (w.op === 'archive') {
          if (idx >= 0) next.workTypes[idx].archivedAt = (d.archivedAt as string) ?? new Date().toISOString();
        } else if (idx >= 0) next.workTypes[idx] = { ...next.workTypes[idx], ...(d as object), id: w.id } as Workspace['workTypes'][number];
        else next.workTypes.push({ ...(d as object), id: w.id } as Workspace['workTypes'][number]);
        break;
      }
      case 'absence_type': {
        const idx = next.absenceTypes.findIndex((r) => r.id === w.id);
        if (w.op === 'archive') {
          if (idx >= 0) next.absenceTypes[idx].archivedAt = (d.archivedAt as string) ?? new Date().toISOString();
        } else if (idx >= 0) next.absenceTypes[idx] = { ...next.absenceTypes[idx], ...(d as object), id: w.id } as Workspace['absenceTypes'][number];
        else next.absenceTypes.push({ ...(d as object), id: w.id } as Workspace['absenceTypes'][number]);
        break;
      }
      case 'baseline_period': {
        if (w.op === 'delete') {
          next.baselinePeriods = next.baselinePeriods.filter((b) => b.taskId !== w.id);
          break;
        }
        const exists = next.baselinePeriods.some((b) => b.taskId === d.taskId && b.employeeId === d.employeeId && b.start === d.start && b.end === d.end);
        if (!exists) next.baselinePeriods.push(d as unknown as Workspace['baselinePeriods'][number]);
        break;
      }
      case 'frozen_day': {
        const exists = next.frozenDays.some((f) => f.cycleId === d.cycleId && f.day === d.day);
        if (!exists) {
          next.frozenDays.push({ cycleId: d.cycleId as string, day: d.day as string, employeeId: d.employeeId as string, minutes: d.minutes as number, overflowMin: d.overflowMin as number, estimatedByDuration: Boolean(d.estimatedByDuration) });
        }
        break;
      }
      case 'dependency': {
        if (w.op === 'delete') next.dependencies = next.dependencies.filter((x) => x.id !== w.id);
        else if (!next.dependencies.some((x) => x.id === w.id)) next.dependencies.push({ id: w.id, predecessorId: d.predecessorId as string, successorId: d.successorId as string });
        break;
      }
      case 'template': {
        const idx = next.templates.findIndex((t) => t.id === w.id);
        if (w.op === 'archive') { if (idx >= 0) next.templates[idx].archivedAt = (d.archivedAt as string) ?? new Date().toISOString(); }
        else if (idx >= 0) next.templates[idx] = { ...next.templates[idx], ...(d as object), id: w.id } as Workspace['templates'][number];
        else next.templates.push({ ...(d as object), id: w.id } as Workspace['templates'][number]);
        break;
      }
      case 'template_row': {
        if (w.op === 'delete') {
          next.templateRows = next.templateRows.filter((t) => t.id !== w.id);
          next.templateEdges = next.templateEdges.filter((e) => e.predecessorRowId !== w.id && e.successorRowId !== w.id);
        } else {
          const idx = next.templateRows.findIndex((t) => t.id === w.id);
          if (idx >= 0) next.templateRows[idx] = { ...next.templateRows[idx], ...(d as object), id: w.id } as Workspace['templateRows'][number];
          else next.templateRows.push({ ...(d as object), id: w.id } as Workspace['templateRows'][number]);
        }
        break;
      }
      case 'template_edge': {
        if (w.op === 'delete') {
          next.templateEdges = next.templateEdges.filter(
            (e) => !(e.templateId === d.templateId && e.predecessorRowId === d.predecessorRowId && e.successorRowId === d.successorRowId),
          );
        } else if (!next.templateEdges.some((e) => e.templateId === d.templateId && e.predecessorRowId === d.predecessorRowId && e.successorRowId === d.successorRowId)) {
          next.templateEdges.push(d as unknown as Workspace['templateEdges'][number]);
        }
        break;
      }
      case 'note': {
        const idx = next.notes.findIndex((n) => n.id === w.id);
        if (w.op === 'delete') next.notes = next.notes.filter((n) => n.id !== w.id);
        else if (idx >= 0) next.notes[idx] = { ...next.notes[idx], ...(d as object), id: w.id } as Workspace['notes'][number];
        else next.notes.push({ ...(d as object), id: w.id } as Workspace['notes'][number]);
        break;
      }
      case 'trash_group': {
        if (w.op === 'delete') {
          next.trashGroups = next.trashGroups.filter((t) => t.id !== w.id);
        } else if (!next.trashGroups.some((t) => t.id === w.id)) {
          next.trashGroups.push({ ...(d as object), id: w.id } as Workspace['trashGroups'][number]);
        }
        break;
      }
      case 'absence': {
        const idx = next.absences.findIndex((a) => a.id === w.id);
        if (w.op === 'delete') next.absences = next.absences.filter((a) => a.id !== w.id);
        else if (idx >= 0) next.absences[idx] = { ...next.absences[idx], ...(d as object), id: w.id } as Workspace['absences'][number];
        else next.absences.push({ ...(d as object), id: w.id } as Workspace['absences'][number]);
        next.calendar.absences = cloneWs(next.absences);
        break;
      }
      case 'meeting': {
        const idx = next.meetings.findIndex((m) => m.id === w.id);
        if (idx >= 0) next.meetings[idx] = { ...next.meetings[idx], ...(d as object), id: w.id } as Workspace['meetings'][number];
        else next.meetings.push({ ...(d as object), id: w.id } as Workspace['meetings'][number]);
        break;
      }
      case 'agenda_item': {
        const exists = next.agendaItems.some((a) => a.meetingId === d.meetingId && a.stage === d.stage && a.subjectKind === d.subjectKind && a.subjectId === d.subjectId);
        if (!exists) next.agendaItems.push(d as unknown as Workspace['agendaItems'][number]);
        else next.agendaItems = next.agendaItems.map((a) => (a.meetingId === d.meetingId && a.stage === d.stage && a.subjectKind === d.subjectKind && a.subjectId === d.subjectId ? { ...a, ...(d as object) } : a));
        break;
      }
      case 'deadline_change': {
        if (!next.deadlineChanges.some((x) => x.id === w.id)) next.deadlineChanges.push(d as unknown as Workspace['deadlineChanges'][number]);
        break;
      }
      case 'setting': {
        next.settings = { ...next.settings, ...(d as object) } as Workspace['settings'];
        break;
      }
      case 'calendar_day': {
        const day = ((d.day as string) ?? w.id) as string;
        const layer = (d.layer as string) ?? 'override';
        if (w.op === 'delete') {
          if (layer === 'import') delete next.calendar.imports[day];
          else delete next.calendar.overrides[day];
        } else if (layer === 'import') next.calendar.imports[day] = { ...(d as object), day } as never;
        else next.calendar.overrides[day] = { ...(d as object), day } as never;
        break;
      }
      case 'calendar_import': {
        if (!next.calendarImports.some((x) => (x as unknown as { id: string }).id === w.id)) next.calendarImports.push(d as never);
        break;
      }
      case 'calendar_weekly': {
        const weekday = Number(d.weekday ?? w.id);
        if (Number.isInteger(weekday) && weekday >= 0 && weekday < 7) {
          next.calendar.weeklyMinutes[weekday] = Number(d.minutes ?? 0);
        }
        break;
      }
      case 'schedule_conflict': {
        const idx = next.scheduleConflicts.findIndex((x) => x.id === w.id);
        if (idx >= 0) next.scheduleConflicts[idx] = { ...next.scheduleConflicts[idx], ...(d as object), id: w.id } as Workspace['scheduleConflicts'][number];
        else next.scheduleConflicts.push({ ...(d as object), id: w.id } as Workspace['scheduleConflicts'][number]);
        break;
      }
      default:
        break;
    }
  }
  // Mirror the Rust transaction: every change becomes an event row with the new revision.
  if (Array.isArray(input.changes) && input.changes.length > 0) {
    const at = input.at ?? new Date().toISOString();
    const day = input.day ?? next.asOfDay;
    input.changes.forEach((ch, index) => {
      next.events.push({
        id: `${input.operationId}:ev:${index + 1}`,
        operationId: input.operationId,
        rev: next.rev,
        ordinal: index + 1,
        at,
        day,
        entityKind: ch.entityKind,
        entityId: ch.entityId,
        type: ch.type,
        before: ch.before ?? null,
        after: ch.after ?? null,
        meetingId: input.meetingId ?? null,
        comment: ch.comment ?? null,
      });
    });
  }
  return next;
}

export function createFakeAdapter(initial: Workspace, hooks: FakeAdapterHooks = {}): WorkspaceAdapter & { calls: ChangeSet[]; ws: () => Workspace } {
  let ws = cloneWs(initial);
  let applyCall = 0;
  let readCall = 0;
  const calls: ChangeSet[] = [];
  const operations = new Map<string, { generationId: string; digest: string; result: ApplyChangesResult }>();
  const adapter: WorkspaceAdapter & { calls: ChangeSet[]; ws: () => Workspace } = {
    calls,
    ws: () => ws,
    async readWorkspace(): Promise<Result<Workspace>> {
      readCall++;
      const f = hooks.failRead?.(readCall);
      if (f) return err(f);
      const syncedDay = hooks.syncDay?.();
      if (syncedDay && syncedDay !== ws.asOfDay) {
        ws = { ...ws, asOfDay: syncedDay, rev: ws.rev + 1 };
      }
      return ok(cloneWs(ws));
    },
    async applyChanges(input: ChangeSet): Promise<Result<ApplyChangesResult>> {
      applyCall++;
      const delay = hooks.delay?.(applyCall) ?? 0;
      if (delay > 0) await new Promise((r) => setTimeout(r, delay));
      const digest = JSON.stringify(input);
      const known = operations.get(input.operationId);
      if (known) {
        if (known.generationId !== input.generationId) {
          return err({ code: 'GENERATION_MISMATCH', message: 'Поколение данных изменилось', retryable: true });
        }
        if (known.digest !== digest) {
          return err({ code: 'OPERATION_CONFLICT', message: 'Идентификатор операции уже использован с другим содержимым' });
        }
        return ok({ ...known.result });
      }
      const fail = hooks.failApply?.(applyCall, input);
      if (fail) return err(fail);
      if (input.expectedRev !== ws.rev) return err({ code: 'STALE_REVISION', message: 'Данные изменились', retryable: true });
      ws = applyWritesToWorkspace(ws, input);
      const result: ApplyChangesResult = { operationId: input.operationId, generationId: ws.generationId, rev: ws.rev };
      operations.set(input.operationId, { generationId: input.generationId, digest, result });
      calls.push(input);
      const lost = hooks.loseResponse?.(applyCall, input);
      if (lost) return err(lost);
      return ok(result);
    },
  };
  return adapter;
}
