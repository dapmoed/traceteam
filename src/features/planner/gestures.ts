/** Drag session state machine for planner bars and backlog placement (T05, T16, T19). */
import type { Cell } from './coordinates';
import type { Command } from '../../application/contracts';
import { move, unplan } from '../../domain/move';
import { place, resize } from '../../domain/schedule';
import type { Cycle, DateOnly, WorkCalendar } from '../../domain/model';

export type ResizeEdge = 'start' | 'end';
export type DragKind = 'move' | ResizeEdge;
export type DragSource = 'bar' | 'backlog';

export interface DragSession {
  kind: DragKind;
  source: DragSource;
  taskId: string;
  cycleId: string;
  periodId: string | null;
  grabbedDay: DateOnly;
  original: Cycle;
  preview: Cycle;
  target: Cell | null;
  /** Pointer is over the «Без плана» panel: dropping a bar removes it from the calendar. */
  overPanel: boolean;
  error: string | null;
  lastValid: boolean;
}

export const EDGE_ZONE_PX = 6;

/** Split a bar into body and two edge zones. */
export function edgeFromOffset(offsetX: number, width: number, edgeSize = EDGE_ZONE_PX): DragKind {
  if (offsetX <= edgeSize) return 'start';
  if (offsetX >= width - edgeSize) return 'end';
  return 'move';
}

export function beginDrag(args: {
  kind: DragKind;
  taskId: string;
  cycleId: string;
  periodId: string | null;
  grabbedDay?: DateOnly;
  cell?: Cell | null;
  cycle: Cycle;
  source?: DragSource;
}): DragSession {
  const source = args.source ?? 'bar';
  return {
    kind: args.kind,
    source,
    taskId: args.taskId,
    cycleId: args.cycleId,
    periodId: args.periodId,
    grabbedDay: args.grabbedDay ?? args.cell?.day ?? '',
    original: args.cycle,
    preview: args.cycle,
    target: args.cell ?? null,
    overPanel: false,
    error: null,
    lastValid: false,
  };
}

/**
 * Compute the preview cycle for a new target cell; errors keep the last valid
 * preview. Backlog items and cycles without periods are placed by C5.1 using
 * the workspace standard day length; existing cycles move by C5.2.
 */
export function applyDragToCell(session: DragSession, cell: Cell, cal: WorkCalendar, standardDayMinutes = 480): DragSession {
  try {
    let preview: Cycle;
    if (session.kind === 'move') {
      if (session.source === 'backlog' || session.original.periods.length === 0) {
        preview = place(session.original, cell.employeeId, cell.day, cal, standardDayMinutes);
      } else {
        preview = move(session.original, session.grabbedDay, cell.day, cell.employeeId, cal);
      }
    } else {
      if (!session.periodId) throw new Error('Не выбран период');
      preview = resize(session.original, session.periodId, session.kind, cell.day, cal);
    }
    return { ...session, preview, target: cell, overPanel: false, error: null, lastValid: true };
  } catch (e) {
    return {
      ...session,
      target: cell,
      overPanel: false,
      error: e instanceof Error ? e.message : 'Недопустимое изменение',
      lastValid: false,
    };
  }
}

/** Preview dropping a moved bar onto the «Без плана» panel: unplan the current cycle. */
export function applyDragToPanel(session: DragSession): DragSession {
  if (session.source !== 'bar' || session.kind !== 'move') return session;
  try {
    const preview = unplan(session.original);
    return { ...session, preview, target: null, overPanel: true, error: null, lastValid: true };
  } catch (e) {
    return {
      ...session,
      target: null,
      overPanel: false,
      error: e instanceof Error ? e.message : 'Недопустимое изменение',
      lastValid: false,
    };
  }
}

/** A backlog drag that left the grid has no drop target. */
export function clearDragTarget(session: DragSession): DragSession {
  return { ...session, preview: session.original, target: null, overPanel: false, lastValid: false, error: null };
}

/** Escape/pointercancel restores the original state exactly. */
export function cancelDrag(session: DragSession): DragSession {
  return { ...session, preview: session.original, error: null, target: null, overPanel: false, lastValid: false };
}

export function committedCycle(session: DragSession): Cycle | null {
  if (!session.lastValid) return null;
  if (JSON.stringify(session.preview) === JSON.stringify(session.original)) return null;
  return session.preview;
}

/**
 * Exactly one domain command for a successful drop, or null when nothing changed.
 * Bar moves keep the grabbed day; edge drags resize only that period; drops on
 * the panel unplan the current cycle; backlog drops place a new period.
 */
export function commandForDrag(session: DragSession): Command | null {
  if (!session.lastValid) return null;
  if (session.overPanel) {
    if (session.source !== 'bar' || session.kind !== 'move') return null;
    if (JSON.stringify(session.preview) === JSON.stringify(session.original)) return null;
    return { type: 'unplanTask', taskId: session.taskId };
  }
  if (!committedCycle(session)) return null;
  const target = session.target;
  if (!target) return null;
  if (session.source === 'backlog' || session.original.periods.length === 0) {
    return { type: 'placeCycle', taskId: session.taskId, employeeId: target.employeeId, start: target.day };
  }
  if (session.kind === 'move') {
    return {
      type: 'moveCycle',
      taskId: session.taskId,
      grabbedDay: session.grabbedDay,
      targetDay: target.day,
      targetEmployeeId: target.employeeId,
    };
  }
  if (!session.periodId) return null;
  return {
    type: 'resizePeriod',
    taskId: session.taskId,
    periodId: session.periodId,
    edge: session.kind,
    day: target.day,
  };
}
