import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import type { Cycle, Workspace } from '../../domain/model';
import { eachDay } from '../../domain/model';
import type { Command, Result } from '../../application/contracts';
import type { DispatchOptions } from '../../application/store';
import { loadPreferences, savePreferences } from '../../platform/preferences';
import { usePreferences } from '../../platform/usePreferences';
import {
  selectPlannerData,
  selectPlannerUtilization,
  selectPlannerWarnings,
} from '../../application/selectors';
import { monthsInRange, rangeTitle, shiftMonths, stripForRuDate, twoMonthRange } from './layout';
import { TimeHeader } from './TimeHeader';
import { TeamRows } from './TeamRows';
import { Backlog } from './Backlog';
import { measureGeometry, hitTest, type Point } from './coordinates';
import {
  applyDragToCell,
  applyDragToPanel,
  beginDrag,
  cancelDrag,
  clearDragTarget,
  commandForDrag,
  edgeFromOffset,
  type DragSession,
} from './gestures';
import {
  clampPanelSize,
  loadPlannerPrefs,
  PANEL_SIZE_LIMITS,
  savePlannerPrefs,
  type PlannerPanelPosition,
  type PlannerPanelSizes,
  type PlannerPrefs,
} from './prefs';
import { QuickCreate, type CreateDispatch } from '../task/QuickCreate';
import { CreateTask } from '../task/CreateTask';
import { RangeCreate } from '../task/RangeCreate';
import { TaskModal } from '../task/TaskModal';
import '../task/create.css';
import './planner.css';

export type { PlannerPanelPosition };

export interface PlannerProps {
  ws: Workspace;
  today?: string;
  initialRange?: { start: string; end: string };
  dayWidth?: number;
  panelPosition?: PlannerPanelPosition;
  readOnly?: boolean;
  dispatch?: (command: Command, options?: DispatchOptions) => Promise<Result<{ rev: number }>>;
  /** Optional synchronous accessor to the workspace after dispatch (for conflict notices). */
  getWorkspace?: () => Workspace;
  onOpenTask?: (taskId: string) => void;
  onCreateTask?: () => void;
  /** Task focused from another screen (registry): the bar is selected and scrolled into view. */
  focusTaskId?: string | null;
  /** Employee focused from the profile (T26, review #23): the row is highlighted and scrolled into view. */
  focusEmployeeId?: string | null;
  /** Called once the focused target has been handled, so the host can clear the request. */
  onFocusHandled?: () => void;
}

const NAME_W = 166;
/** Day column widths from design/themes.md: two months fit with the bottom or right panel. */
const DAY_W_BOTTOM = 20.9;
const DAY_W_SIDE = 15.6;

function oneMonthRange(anchor: string) {
  const [y, m] = anchor.split('-').map(Number);
  const start = `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-01`;
  const days = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const end = `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(days).padStart(2, '0')}`;
  return { start, end };
}

function anchoredRange(anchor: string, scale: '1' | '2') {
  return scale === '2' ? twoMonthRange(anchor) : oneMonthRange(anchor);
}

/** Whether the saved range has the same length as the chosen scale (review #38). */
function rangeMatchesScale(range: { start: string; end: string }, scale: '1' | '2'): boolean {
  const oneMonth = range.start.slice(0, 7) === range.end.slice(0, 7);
  return scale === '1' ? oneMonth : !oneMonth;
}

interface DragRuntime {
  session: DragSession;
  pointerId: number;
  lastPoint: Point;
  rafId: number | null;
  scroll: HTMLElement;
  captureEl: HTMLElement | null;
}

interface ResizeRuntime {
  pointerId: number;
  startX: number;
  startY: number;
  startSize: number;
  position: PlannerPanelPosition;
  captureEl: HTMLElement | null;
}

interface NoticeState {
  kind: 'error' | 'warning';
  messages: string[];
  codes?: string[];
}

type CreateDialogState =
  | { mode: 'quick' }
  | { mode: 'full' }
  | { mode: 'range'; employeeId: string; startDay: string; endDay: string };

interface RangeRuntime {
  pointerId: number;
  employeeId: string;
  startDay: string;
  endDay: string;
  scroll: HTMLElement;
}

export function Planner({
  ws,
  today = ws.asOfDay,
  initialRange,
  dayWidth,
  panelPosition: initialPanelPosition,
  readOnly,
  dispatch,
  getWorkspace,
  onOpenTask,
  onCreateTask,
  focusTaskId,
  focusEmployeeId,
  onFocusHandled,
}: PlannerProps) {
  // The device settings are the single source of truth for the planner scale,
  // the panel position and the row height (review #38); the legacy key keeps
  // only the window state (range, panel sizes, collapse, selection, scroll).
  const devicePrefs = usePreferences();
  const [stored] = useState(() => loadPlannerPrefs());
  const [scale, setScale] = useState<'1' | '2'>(() => devicePrefs.planner.scale);
  const [range, setRange] = useState(() => {
    if (initialRange) return initialRange;
    if (stored.range && rangeMatchesScale(stored.range, devicePrefs.planner.scale)) return stored.range;
    return anchoredRange(today, devicePrefs.planner.scale);
  });
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(() =>
    stored.selectedTaskId && ws.tasks.some((t) => t.id === stored.selectedTaskId) ? stored.selectedTaskId : null,
  );
  const [panelPosition, setPanelPosition] = useState<PlannerPanelPosition>(
    () => initialPanelPosition ?? devicePrefs.planner.backlogPanel,
  );
  const [panelSizes, setPanelSizes] = useState<PlannerPanelSizes>(() => ({
    bottom: clampPanelSize('bottom', stored.panelSizes.bottom),
    side: clampPanelSize('side', stored.panelSizes.side),
  }));
  const [collapsed, setCollapsed] = useState(() => stored.collapsed ?? false);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [dragSession, setDragSession] = useState<DragSession | null>(null);
  const [notice, setNotice] = useState<NoticeState | null>(null);
  const [createDialog, setCreateDialog] = useState<CreateDialogState | null>(null);
  const [openTaskId, setOpenTaskId] = useState<string | null>(null);
  const [selectedEmployeeId, setSelectedEmployeeId] = useState<string | null>(null);
  const [rangeSelection, setRangeSelection] = useState<{ employeeId: string; startDay: string; endDay: string } | null>(
    null,
  );

  const rootRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const backlogRef = useRef<HTMLElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const runtimeRef = useRef<DragRuntime | null>(null);
  const resizeRef = useRef<ResizeRuntime | null>(null);
  const rangeRef = useRef<RangeRuntime | null>(null);
  const lastBarDownRef = useRef<{ taskId: string; at: number } | null>(null);

  const data = useMemo(() => selectPlannerData(ws), [ws]);
  const calendar = data.calendar;
  const days = useMemo(() => eachDay(range.start, range.end), [range]);
  const months = useMemo(() => monthsInRange(range), [range]);
  const employees = data.employees;
  const utilizationByEmployee = useMemo(() => selectPlannerUtilization(ws, range), [ws, range]);
  const effectiveDayWidth = dayWidth ?? (panelPosition === 'side' ? DAY_W_SIDE : DAY_W_BOTTOM);

  const daysRef = useRef(days);
  const dayWidthRef = useRef(effectiveDayWidth);
  const latestRef = useRef({ ws, dispatch, getWorkspace, readOnly, calendar, standardDayMinutes: ws.settings.standardWorkdayMinutes });
  const prefsRef = useRef<PlannerPrefs>({
    range,
    scale,
    panelPosition,
    panelSizes,
    collapsed,
    selectedTaskId,
    scrollLeft: stored.scrollLeft,
    scrollTop: stored.scrollTop,
  });

  useEffect(() => {
    daysRef.current = days;
    dayWidthRef.current = effectiveDayWidth;
    latestRef.current = { ws, dispatch, getWorkspace, readOnly, calendar, standardDayMinutes: ws.settings.standardWorkdayMinutes };
  }, [days, effectiveDayWidth, ws, dispatch, getWorkspace, readOnly, calendar]);

  useEffect(() => {
    prefsRef.current = {
      range,
      scale,
      panelPosition,
      panelSizes,
      collapsed,
      selectedTaskId,
      scrollLeft: prefsRef.current.scrollLeft,
      scrollTop: prefsRef.current.scrollTop,
    };
    savePlannerPrefs(prefsRef.current);
  }, [range, scale, panelPosition, panelSizes, collapsed, selectedTaskId]);

  // Restore scroll position saved by a previous session.
  useEffect(() => {
    const scroll = scrollRef.current;
    if (!scroll) return;
    if (stored.scrollLeft > 0) scroll.scrollLeft = stored.scrollLeft;
    if (stored.scrollTop > 0) scroll.scrollTop = stored.scrollTop;
  }, [stored]);

  // Focus a task coming from another screen (registry, T22): select it and scroll the bar into view.
  useEffect(() => {
    if (!focusTaskId) return;
    const timer = setTimeout(() => {
      setSelectedTaskId(focusTaskId);
      const atomic = ws.atomics.find((a) => a.taskId === focusTaskId) ?? null;
      const cycle = atomic?.latestCycleId
        ? (ws.cycles.find((c) => c.id === atomic.latestCycleId) ?? null)
        : (ws.cycles.filter((c) => c.taskId === focusTaskId).sort((a, b) => b.sequence - a.sequence)[0] ?? null);
      const periods = cycle?.periods ?? [];
      if (periods.length > 0) {
        const first = periods[0].start;
        const last = periods[periods.length - 1].end;
        if (first < range.start || last > range.end) {
          setRange({ start: oneMonthRange(first).start, end: oneMonthRange(last).end });
        }
      }
      // The bar may appear only after the range changed, so the element is polled for a moment.
      let attempts = 0;
      const scroll = () => {
        const root = rootRef.current;
        const target = root?.querySelector<HTMLElement>(`[data-task-id="${focusTaskId}"]`);
        if (!target) {
          attempts += 1;
          if (attempts < 10) setTimeout(scroll, 50);
          return;
        }
        if (target.closest('.backlog')) setCollapsed(false);
        if (typeof target.scrollIntoView === 'function') {
          target.scrollIntoView({ block: 'center', inline: 'center' });
        }
      };
      setTimeout(scroll, 0);
      onFocusHandled?.();
    }, 0);
    return () => clearTimeout(timer);
  }, [focusTaskId, onFocusHandled, range.end, range.start, ws]);

  // Focus the employee coming from the profile (T26, review #23): highlight the row and scroll it into view.
  useEffect(() => {
    if (!focusEmployeeId) return;
    const timer = setTimeout(() => {
      setSelectedEmployeeId(focusEmployeeId);
      let attempts = 0;
      const scroll = () => {
        const root = rootRef.current;
        const target = root?.querySelector<HTMLElement>(`[data-testid="employee-row-${focusEmployeeId}"]`);
        if (!target) {
          attempts += 1;
          if (attempts < 10) setTimeout(scroll, 50);
          return;
        }
        if (typeof target.scrollIntoView === 'function') {
          target.scrollIntoView({ block: 'center', inline: 'nearest' });
        }
      };
      setTimeout(scroll, 0);
      onFocusHandled?.();
    }, 0);
    return () => clearTimeout(timer);
  }, [focusEmployeeId, onFocusHandled]);

  const handleScroll = () => {
    const scroll = scrollRef.current;
    if (!scroll) return;
    prefsRef.current = { ...prefsRef.current, scrollLeft: scroll.scrollLeft, scrollTop: scroll.scrollTop };
    savePlannerPrefs(prefsRef.current);
  };

  const cancelCurrentDrag = useCallback(() => {
    const rt = runtimeRef.current;
    if (!rt) return;
    rt.session = cancelDrag(rt.session);
    if (rt.rafId !== null) cancelAnimationFrame(rt.rafId);
    try {
      rt.scroll.releasePointerCapture(rt.pointerId);
    } catch {
      /* pointer capture not available */
    }
    try {
      rt.captureEl?.releasePointerCapture(rt.pointerId);
    } catch {
      /* ignore */
    }
    runtimeRef.current = null;
    setDragSession(null);
  }, []);

  useEffect(() => {
    if (readOnly) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (runtimeRef.current) {
        cancelCurrentDrag();
        return;
      }
      if (rangeRef.current) {
        rangeRef.current = null;
        setRangeSelection(null);
        return;
      }
      if (createDialog) setCreateDialog(null);
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [readOnly, cancelCurrentDrag, createDialog]);

  const updateFromPoint = useCallback((clientX: number, clientY: number) => {
    const rt = runtimeRef.current;
    if (!rt) return;
    rt.lastPoint = { x: clientX, y: clientY };
    const { calendar: cal, standardDayMinutes } = latestRef.current;
    // Dropping a moved bar onto the «Без плана» panel returns it to the panel.
    if (rt.session.source === 'bar' && rt.session.kind === 'move') {
      const panel = backlogRef.current;
      if (panel) {
        const rect = panel.getBoundingClientRect();
        if (
          rect.width > 0 &&
          rect.height > 0 &&
          clientX >= rect.left &&
          clientX <= rect.right &&
          clientY >= rect.top &&
          clientY <= rect.bottom
        ) {
          const next = applyDragToPanel(rt.session);
          rt.session = next;
          setDragSession(next);
          return;
        }
      }
    }
    const geometry = measureGeometry(rt.scroll, NAME_W, dayWidthRef.current, daysRef.current);
    const cell = hitTest({ x: clientX, y: clientY }, geometry);
    if (!cell) {
      if (rt.session.source === 'backlog' && rt.session.target) {
        const next = clearDragTarget(rt.session);
        rt.session = next;
        setDragSession(next);
      } else if (rt.session.overPanel) {
        const next = cancelDrag(rt.session);
        rt.session = next;
        setDragSession(next);
      }
      return;
    }
    const next = applyDragToCell(rt.session, cell, cal, standardDayMinutes);
    rt.session = next;
    setDragSession(next);
  }, []);

  const finishDrag = useCallback(() => {
    const rt = runtimeRef.current;
    if (!rt) return;
    const session = rt.session;
    if (rt.rafId !== null) cancelAnimationFrame(rt.rafId);
    try {
      rt.scroll.releasePointerCapture(rt.pointerId);
    } catch {
      /* ignore */
    }
    try {
      rt.captureEl?.releasePointerCapture(rt.pointerId);
    } catch {
      /* ignore */
    }
    runtimeRef.current = null;
    setDragSession(null);
    const command = commandForDrag(session);
    if (!command) {
      if (session.error) setNotice({ kind: 'error', messages: [session.error] });
      return;
    }
    const dispatchFn = latestRef.current.dispatch;
    if (!dispatchFn) {
      setNotice({ kind: 'error', messages: ['Сохранение недоступно'] });
      return;
    }
    void dispatchFn(command).then((res) => {
      if (!res.ok) {
        setNotice({ kind: 'error', messages: [res.error.message] });
        return;
      }
      const wsAfter = latestRef.current.getWorkspace?.() ?? latestRef.current.ws;
      const warnings = selectPlannerWarnings(wsAfter, session.taskId);
      if (warnings.length > 0) {
        setNotice({
          kind: 'warning',
          messages: warnings.map((w) => w.message),
          codes: warnings.map((w) => w.code),
        });
      } else {
        setNotice(null);
      }
    });
  }, []);

  const runAutoScroll = useCallback(() => {
    const rt = runtimeRef.current;
    if (!rt) return;
    const tick = () => {
      const current = runtimeRef.current;
      if (!current) return;
      const scroll = current.scroll;
      const box = scroll.getBoundingClientRect();
      const p = current.lastPoint;
      const margin = 30;
      const step = 16;
      let dx = 0;
      let dy = 0;
      if (p.x >= box.left && p.x <= box.right && p.y >= box.top && p.y <= box.bottom) {
        if (p.x < box.left + NAME_W + margin) dx = -step;
        else if (p.x > box.right - margin) dx = step;
        if (p.y < box.top + margin) dy = -step;
        else if (p.y > box.bottom - margin) dy = step;
      }
      if (dx !== 0 || dy !== 0) {
        const beforeL = scroll.scrollLeft;
        const beforeT = scroll.scrollTop;
        scroll.scrollLeft = beforeL + dx;
        scroll.scrollTop = beforeT + dy;
        if (scroll.scrollLeft !== beforeL || scroll.scrollTop !== beforeT) {
          updateFromPoint(p.x, p.y);
        }
      }
      current.rafId = requestAnimationFrame(tick);
    };
    rt.rafId = requestAnimationFrame(tick);
  }, [updateFromPoint]);

  useEffect(() => {
    const onMove = (e: PointerEvent) => {
      const rz = resizeRef.current;
      if (rz && rz.pointerId === e.pointerId) {
        const delta = rz.position === 'bottom' ? rz.startY - e.clientY : rz.startX - e.clientX;
        const nextSize = clampPanelSize(rz.position, rz.startSize + delta);
        setPanelSizes((prev) => (prev[rz.position] === nextSize ? prev : { ...prev, [rz.position]: nextSize }));
        return;
      }
      const rr = rangeRef.current;
      if (rr && (e.pointerId === rr.pointerId || typeof e.pointerId !== 'number')) {
        const geometry = measureGeometry(rr.scroll, NAME_W, dayWidthRef.current, daysRef.current);
        const cell = hitTest({ x: e.clientX, y: e.clientY }, geometry);
        if (cell && cell.day !== rr.endDay) {
          rr.endDay = cell.day;
          setRangeSelection({ employeeId: rr.employeeId, startDay: rr.startDay, endDay: cell.day });
        }
        return;
      }
      const rt = runtimeRef.current;
      if (!rt || e.pointerId !== rt.pointerId) return;
      updateFromPoint(e.clientX, e.clientY);
    };
    const onUp = (e: PointerEvent) => {
      const rz = resizeRef.current;
      if (rz && rz.pointerId === e.pointerId) {
        resizeRef.current = null;
        try {
          rz.captureEl?.releasePointerCapture(e.pointerId);
        } catch {
          /* ignore */
        }
        return;
      }
      const rr = rangeRef.current;
      if (rr && (e.pointerId === rr.pointerId || typeof e.pointerId !== 'number')) {
        rangeRef.current = null;
        try {
          rr.scroll.releasePointerCapture(e.pointerId);
        } catch {
          /* ignore */
        }
        const startDay = rr.startDay <= rr.endDay ? rr.startDay : rr.endDay;
        const endDay = rr.startDay <= rr.endDay ? rr.endDay : rr.startDay;
        setRangeSelection(null);
        setCreateDialog({ mode: 'range', employeeId: rr.employeeId, startDay, endDay });
        return;
      }
      const rt = runtimeRef.current;
      if (!rt || e.pointerId !== rt.pointerId) return;
      finishDrag();
    };
    const onCancel = (e: PointerEvent) => {
      const rz = resizeRef.current;
      if (rz && rz.pointerId === e.pointerId) {
        resizeRef.current = null;
        return;
      }
      const rr = rangeRef.current;
      if (rr && (e.pointerId === rr.pointerId || typeof e.pointerId !== 'number')) {
        rangeRef.current = null;
        setRangeSelection(null);
        return;
      }
      const rt = runtimeRef.current;
      if (!rt || e.pointerId !== rt.pointerId) return;
      cancelCurrentDrag();
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
    };
  }, [updateFromPoint, finishDrag, cancelCurrentDrag]);

  useEffect(
    () => () => {
      if (runtimeRef.current?.rafId != null) cancelAnimationFrame(runtimeRef.current.rafId);
    },
    [],
  );

  const handlePointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (readOnly || createDialog || openTaskId) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    const target = (e.target as HTMLElement).closest('.task-bar') as HTMLElement | null;
    if (!target) {
      const dayEl = (e.target as HTMLElement).closest('.day-col') as HTMLElement | null;
      lastBarDownRef.current = null;
      if (!dayEl) return;
      const employeeId = dayEl.dataset.employee;
      const day = dayEl.dataset.day;
      if (!employeeId || !day) return;
      const scroll = scrollRef.current;
      if (!scroll) return;
      rangeRef.current = { pointerId: e.pointerId, employeeId, startDay: day, endDay: day, scroll };
      setRangeSelection({ employeeId, startDay: day, endDay: day });
      setNotice(null);
      try {
        scroll.setPointerCapture(e.pointerId);
      } catch {
        /* pointer capture not available in some test environments */
      }
      e.preventDefault();
      return;
    }
    const scroll = scrollRef.current;
    if (!scroll) return;
    const { taskId, cycleId, periodId } = target.dataset;
    if (!taskId || !cycleId || !periodId) return;
    // Pointer capture retargets click/dblclick to the scroll container; remember
    // the bar under the pointer so a double click can still open its card.
    lastBarDownRef.current = { taskId, at: Date.now() };
    const cycle = data.cycleById.get(cycleId);
    if (!cycle) return;
    const atomic = data.atomicById.get(taskId);
    if (atomic?.status === 'closed') {
      setNotice({ kind: 'error', messages: ['Закрытую задачу нельзя планировать'] });
      return;
    }
    if (cycle.closedOn) {
      setNotice({ kind: 'error', messages: ['Закрытый цикл нельзя изменить'] });
      return;
    }
    const rect = target.getBoundingClientRect();
    const kind = edgeFromOffset(e.clientX - rect.left, rect.width);
    const geometry = measureGeometry(scroll, NAME_W, dayWidthRef.current, daysRef.current);
    const cell = hitTest({ x: e.clientX, y: e.clientY }, geometry);
    if (!cell) return;
    const session = beginDrag({ kind, taskId, cycleId, periodId, grabbedDay: cell.day, cell, cycle, source: 'bar' });
    runtimeRef.current = {
      session,
      pointerId: e.pointerId,
      lastPoint: { x: e.clientX, y: e.clientY },
      rafId: null,
      scroll,
      captureEl: null,
    };
    setDragSession(session);
    setSelectedTaskId(taskId);
    setNotice(null);
    try {
      scroll.setPointerCapture(e.pointerId);
    } catch {
      /* pointer capture not available in some test environments */
    }
    e.preventDefault();
    runAutoScroll();
  };

  const handleBacklogDragStart = useCallback(
    (taskId: string, e: ReactPointerEvent<HTMLButtonElement>) => {
      if (latestRef.current.readOnly || openTaskId) return;
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      const scroll = scrollRef.current;
      if (!scroll) return;
      const currentData = selectPlannerData(latestRef.current.ws);
      const cycle = currentData.currentCycleByTask.get(taskId);
      if (!cycle) return;
      const atomic = currentData.atomicById.get(taskId);
      if (atomic?.status === 'closed' || cycle.closedOn) return;
      const session = beginDrag({
        kind: 'move',
        taskId,
        cycleId: cycle.id,
        periodId: null,
        cell: null,
        cycle,
        source: 'backlog',
      });
      runtimeRef.current = {
        session,
        pointerId: e.pointerId,
        lastPoint: { x: e.clientX, y: e.clientY },
        rafId: null,
        scroll,
        captureEl: e.currentTarget,
      };
      setDragSession(session);
      setSelectedTaskId(taskId);
      setNotice(null);
      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch {
        /* ignore */
      }
      runAutoScroll();
    },
    [runAutoScroll, openTaskId],
  );

  const handleOpenTask = useCallback(
    (taskId: string) => {
      if (readOnly) return;
      setOpenTaskId(taskId);
      setSelectedTaskId(taskId);
      onOpenTask?.(taskId);
    },
    [onOpenTask, readOnly],
  );

  const handleGridDoubleClick = (e: ReactMouseEvent<HTMLDivElement>) => {
    if (readOnly || openTaskId || createDialog) return;
    const bar = (e.target as HTMLElement).closest('.task-bar') as HTMLElement | null;
    let taskId = bar?.dataset.taskId ?? null;
    if (!taskId) {
      const last = lastBarDownRef.current;
      if (last && Date.now() - last.at < 1000) taskId = last.taskId;
    }
    if (!taskId) return;
    lastBarDownRef.current = null;
    e.preventDefault();
    handleOpenTask(taskId);
  };

  const handleCloseCard = useCallback(() => {
    const id = openTaskId;
    setOpenTaskId(null);
    if (!id) return;
    window.setTimeout(() => {
      const root = rootRef.current;
      if (!root) return;
      const selector = `[data-task-id="${id.replace(/"/g, '')}"]`;
      const bar = root.querySelector<HTMLElement>(`.task-bar${selector}`);
      const backlogItem = root.querySelector<HTMLElement>(`[data-testid="backlog-item-${id}"]`);
      const fallback = root.querySelector<HTMLElement>('[data-testid="backlog-item"]');
      const target = bar ?? backlogItem ?? fallback;
      target?.focus();
    }, 0);
  }, [openTaskId]);

  const cycleOverrides = useMemo(() => {
    if (!dragSession || (!dragSession.target && !dragSession.overPanel)) return null;
    const map = new Map<string, Cycle>();
    map.set(dragSession.cycleId, dragSession.preview);
    return map;
  }, [dragSession]);

  const dropPreview = useMemo(() => {
    if (!dragSession || !dragSession.target) return null;
    const preview = dragSession.preview;
    if (preview.employeeId && preview.periods.length > 0) {
      return { employeeId: preview.employeeId, day: preview.periods[0].start };
    }
    return dragSession.target;
  }, [dragSession]);

  const handleToday = () => {
    const nextRange = anchoredRange(today, scale);
    setRange(nextRange);
    requestAnimationFrame(() => {
      const scroll = scrollRef.current;
      if (!scroll) return;
      const list = eachDay(nextRange.start, nextRange.end);
      const idx = list.indexOf(today);
      if (idx >= 0) scroll.scrollLeft = Math.max(0, idx * dayWidthRef.current - 200);
    });
  };

  const shift = (delta: number) => {
    setRange((r) => {
      if (scale === '2') return shiftMonths(r, delta);
      const [y, m] = r.start.split('-').map(Number);
      const total = y * 12 + (m - 1) + delta;
      const ny = Math.floor(total / 12);
      const nm = (total % 12) + 1;
      return oneMonthRange(`${String(ny).padStart(4, '0')}-${String(nm).padStart(2, '0')}-01`);
    });
  };

  const handleScale = (value: '1' | '2') => {
    setScale(value);
    // Keep the month of «today» visible when it is inside the current range.
    const anchor = today >= range.start && today <= range.end ? today : range.start;
    setRange(anchoredRange(anchor, value));
    const current = loadPreferences();
    void savePreferences({ planner: { ...current.planner, scale: value } });
  };

  const startResize = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    resizeRef.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      startSize: panelSizes[panelPosition],
      position: panelPosition,
      captureEl: e.currentTarget,
    };
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      /* ignore */
    }
    e.preventDefault();
  };

  const adjustPanelSize = (delta: number) => {
    setPanelSizes((prev) => {
      const next = clampPanelSize(panelPosition, prev[panelPosition] + delta);
      return prev[panelPosition] === next ? prev : { ...prev, [panelPosition]: next };
    });
  };

  const handleResizerKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    let delta = 0;
    if (panelPosition === 'bottom') {
      if (e.key === 'ArrowUp') delta = 20;
      else if (e.key === 'ArrowDown') delta = -20;
    } else if (e.key === 'ArrowLeft') delta = 20;
    else if (e.key === 'ArrowRight') delta = -20;
    if (!delta) return;
    e.preventDefault();
    adjustPanelSize(delta);
  };

  const togglePanelPosition = () => {
    const next: PlannerPanelPosition = panelPosition === 'bottom' ? 'side' : 'bottom';
    setPanelPosition(next);
    const current = loadPreferences();
    void savePreferences({ planner: { ...current.planner, backlogPanel: next } });
  };

  const toggleCollapsed = () => setCollapsed((c) => !c);

  const toggleFilters = () => {
    setFiltersOpen((open) => {
      const next = !open;
      if (next) setCollapsed(false);
      return next;
    });
  };

  const createDispatch = useCallback<CreateDispatch>(async (command, options) => {
    const dispatchFn = latestRef.current.dispatch;
    if (!dispatchFn) {
      return {
        ok: false,
        error: { code: 'NO_DISPATCH', message: 'Сохранение недоступно', retryable: false },
      };
    }
    return dispatchFn(command, options);
  }, []);
  const closeCreate = useCallback(() => setCreateDialog(null), []);

  const grid = (
    <div
      className="grid-scroll"
      data-testid="grid-scroll"
      ref={scrollRef}
      onScroll={handleScroll}
      onPointerDown={handlePointerDown}
      onDoubleClick={handleGridDoubleClick}
    >
      <div className="grid-inner" style={{ width: NAME_W + days.length * effectiveDayWidth }}>
        <TimeHeader
          days={days}
          months={months}
          dayWidth={effectiveDayWidth}
          today={today}
          calendar={calendar}
          nameWidth={NAME_W}
          employeeCount={employees.length}
        />
        <TeamRows
          ws={ws}
          employees={employees}
          calendar={calendar}
          days={days}
          dayWidth={effectiveDayWidth}
          nameWidth={NAME_W}
          today={today}
          selectedTaskId={selectedTaskId}
          selectedEmployeeId={selectedEmployeeId}
          onSelectTask={setSelectedTaskId}
          onOpenTask={handleOpenTask}
          readOnly={readOnly}
          cycleOverrides={cycleOverrides}
          dropPreview={dropPreview}
          draggingTaskId={dragSession?.taskId ?? null}
          utilizationByEmployee={utilizationByEmployee}
          rangeSelection={rangeSelection}
          rowHeight={devicePrefs.planner.rowHeight}
          workTypeColors={devicePrefs.colors.workTypes}
        />
      </div>
      {dragSession?.error && (
        <div className="drag-error" role="alert" data-testid="drag-error">
          {dragSession.error}
        </div>
      )}
    </div>
  );

  const panelSize = panelSizes[panelPosition];
  const sizeLimits = PANEL_SIZE_LIMITS[panelPosition];
  const resizer = !collapsed && (
    <div
      className={`panel-resizer panel-resizer-${panelPosition === 'side' ? 'vertical' : 'horizontal'}`}
      role="separator"
      aria-orientation={panelPosition === 'side' ? 'vertical' : 'horizontal'}
      aria-label="Размер панели «Без плана»"
      aria-valuemin={sizeLimits.min}
      aria-valuemax={sizeLimits.max}
      aria-valuenow={panelSize}
      tabIndex={0}
      data-testid="panel-resizer"
      onPointerDown={startResize}
      onKeyDown={handleResizerKeyDown}
    />
  );

  const backlog = (
    <Backlog
      ws={ws}
      onSelectTask={setSelectedTaskId}
      onOpenTask={handleOpenTask}
      collapsed={collapsed}
      onCollapse={toggleCollapsed}
      onTogglePosition={togglePanelPosition}
      panelPosition={panelPosition}
      filtersOpen={filtersOpen}
      size={panelSize}
      dropActive={dragSession?.overPanel ?? false}
      readOnly={readOnly}
      onDragStart={handleBacklogDragStart}
      rootRef={backlogRef}
      searchInputRef={searchInputRef}
    />
  );

  return (
    <div
      className="planner-root"
      ref={rootRef}
      data-testid="planner"
      data-panel-position={panelPosition}
      data-scale={scale}
      data-row-height={devicePrefs.planner.rowHeight}
      data-range-start={range.start}
      data-range-end={range.end}
    >
      <div className="toolbar planner-toolbar">
        <button type="button" className="btn" onClick={handleToday} data-testid="btn-today">
          Сегодня
        </button>
        <div className="toolbar-nav">
          <button type="button" className="btn btn-icon" onClick={() => shift(-1)} aria-label="Предыдущий период" data-testid="btn-prev">
            ‹
          </button>
          <button type="button" className="btn btn-icon" onClick={() => shift(1)} aria-label="Следующий период" data-testid="btn-next">
            ›
          </button>
        </div>
        <h1 className="toolbar-title" data-testid="planner-title">
          {rangeTitle(range)}
        </h1>
        <label className="sr-only" htmlFor="planner-scale">
          Масштаб
        </label>
        <select
          id="planner-scale"
          className="select"
          value={scale}
          onChange={(e) => handleScale(e.target.value as '1' | '2')}
          data-testid="planner-scale"
        >
          <option value="2">2 месяца</option>
          <option value="1">1 месяц</option>
        </select>
        <span className="toolbar-spacer" />
        <button
          type="button"
          className="btn"
          onClick={toggleFilters}
          aria-expanded={filtersOpen}
          data-testid="btn-filters"
        >
          Фильтры {filtersOpen ? '▴' : '▾'}
        </button>
        {!readOnly && (
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => (onCreateTask ? onCreateTask() : setCreateDialog({ mode: 'quick' }))}
            data-testid="btn-create-task"
          >
            + Создать задачу
          </button>
        )}
      </div>
      {notice && (
        <div
          className={`planner-notice planner-notice-${notice.kind}`}
          data-testid="planner-notice"
          role={notice.kind === 'error' ? 'alert' : 'status'}
        >
          {notice.kind === 'error' ? (
            <p className="planner-notice-text" data-testid="planner-error">
              {notice.messages.join(' · ')}
            </p>
          ) : (
            <div className="planner-warnings" data-testid="planner-warnings">
              {notice.messages.map((message, index) => (
                <p
                  key={`${notice.codes?.[index] ?? 'WARN'}-${index}`}
                  className="planner-warning"
                  data-testid={`planner-warning-${notice.codes?.[index] ?? 'WARN'}`}
                >
                  {message}
                </p>
              ))}
            </div>
          )}
          <button
            type="button"
            className="btn btn-ghost btn-icon planner-notice-dismiss"
            onClick={() => setNotice(null)}
            aria-label="Закрыть сообщение"
            data-testid="planner-notice-dismiss"
          >
            ×
          </button>
        </div>
      )}
      {panelPosition === 'side' ? (
        <div className="planner-body panel-side" data-testid="planner-body">
          {grid}
          {resizer}
          {backlog}
        </div>
      ) : (
        <>
          <div className="planner-body panel-bottom" data-testid="planner-body">
            {grid}
          </div>
          {resizer}
          {backlog}
        </>
      )}
      <div className="planner-legend" data-testid="planner-legend">
        <span data-testid="legend-open"><i className="legend-swatch" style={{ background: 'var(--status-open-bg)' }} /> Открыта</span>
        <span data-testid="legend-analyst"><i className="legend-swatch" style={{ background: 'var(--status-analyst-bg)' }} /> Аналитика</span>
        <span data-testid="legend-dev"><i className="legend-swatch" style={{ background: 'var(--status-dev-bg)' }} /> Разработка</span>
        <span data-testid="legend-test"><i className="legend-swatch" style={{ background: 'var(--status-test-bg)' }} /> Тестирование</span>
        <span data-testid="legend-review"><i className="legend-swatch" style={{ background: 'var(--status-review-bg)' }} /> Ревью</span>
        <span data-testid="legend-paused"><i className="legend-swatch" style={{ background: 'var(--status-paused-bg)' }} /> На паузе</span>
        <span data-testid="legend-closed"><i className="legend-swatch" style={{ background: 'var(--status-closed-bg)' }} /> Закрыта</span>
        <span data-testid="legend-absence"><i className="legend-swatch legend-absence" /> Отсутствие</span>
        <span data-testid="legend-weekend"><i className="legend-swatch" style={{ background: 'var(--day-weekend-bg)' }} /> Выходной</span>
        <span data-testid="legend-holiday"><i className="legend-swatch" style={{ background: 'var(--day-holiday-bg)' }} /> Праздник</span>
        <span className="legend-today">Сегодня, {stripForRuDate(today)}</span>
      </div>
      {createDialog && (
        <div className="create-modal-backdrop" data-testid="create-modal-backdrop">
          <div
            className="create-modal"
            role="dialog"
            aria-modal="true"
            aria-label="Создание задачи"
            data-testid="create-modal"
          >
            <div className="create-modal-head">
              <h2 data-testid="create-modal-title">
                {createDialog.mode === 'range' ? 'Задача из календаря' : 'Новая задача'}
              </h2>
              {createDialog.mode !== 'range' && (
                <div className="create-tabs" role="tablist" aria-label="Способ создания">
                  <button
                    type="button"
                    role="tab"
                    aria-selected={createDialog.mode === 'quick'}
                    data-testid="create-tab-quick"
                    onClick={() => setCreateDialog({ mode: 'quick' })}
                  >
                    Быстрое создание
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={createDialog.mode === 'full'}
                    data-testid="create-tab-full"
                    onClick={() => setCreateDialog({ mode: 'full' })}
                  >
                    Полная карточка
                  </button>
                </div>
              )}
              <button
                type="button"
                className="btn btn-ghost btn-icon create-modal-close"
                onClick={closeCreate}
                aria-label="Закрыть"
                data-testid="create-modal-close"
              >
                ×
              </button>
            </div>
            <div className="create-modal-body">
              {createDialog.mode === 'quick' && (
                <QuickCreate
                  ws={ws}
                  dispatch={createDispatch}
                  onCreated={closeCreate}
                  onCancel={closeCreate}
                  onSwitchToFull={() => setCreateDialog({ mode: 'full' })}
                />
              )}
              {createDialog.mode === 'full' && (
                <CreateTask ws={ws} dispatch={createDispatch} onCreated={closeCreate} onCancel={closeCreate} />
              )}
              {createDialog.mode === 'range' && (
                <RangeCreate
                  ws={ws}
                  dispatch={createDispatch}
                  initial={{
                    employeeId: createDialog.employeeId,
                    startDay: createDialog.startDay,
                    endDay: createDialog.endDay,
                  }}
                  onCreated={closeCreate}
                  onCancel={closeCreate}
                />
              )}
            </div>
          </div>
        </div>
      )}
      {openTaskId && (
        <TaskModal
          key={openTaskId}
          ws={ws}
          taskId={openTaskId}
          dispatch={dispatch}
          readOnly={readOnly}
          onClose={handleCloseCard}
        />
      )}
    </div>
  );
}
