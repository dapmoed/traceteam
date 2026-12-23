/** Local planner preferences (theme.md: date, scale, scroll, selection and panel position survive restarts). */
import type { Range } from '../../domain/model';
import { isDateOnly } from '../../domain/model';

export type PlannerPanelPosition = 'bottom' | 'side';

export interface PlannerPanelSizes {
  bottom: number;
  side: number;
}

export interface PlannerPrefs {
  range: Range | null;
  scale: '1' | '2' | null;
  panelPosition: PlannerPanelPosition | null;
  panelSizes: PlannerPanelSizes;
  collapsed: boolean | null;
  selectedTaskId: string | null;
  scrollLeft: number;
  scrollTop: number;
}

export const PLANNER_PREFS_KEY = 'traceteam.planner.prefs';

export const DEFAULT_PANEL_SIZES: PlannerPanelSizes = { bottom: 200, side: 320 };
export const PANEL_SIZE_LIMITS: Record<PlannerPanelPosition, { min: number; max: number }> = {
  bottom: { min: 100, max: 360 },
  side: { min: 220, max: 560 },
};

export function clampPanelSize(position: PlannerPanelPosition, size: number): number {
  if (!Number.isFinite(size)) return DEFAULT_PANEL_SIZES[position];
  const limits = PANEL_SIZE_LIMITS[position];
  return Math.min(limits.max, Math.max(limits.min, Math.round(size)));
}

function defaultPrefs(): PlannerPrefs {
  return {
    range: null,
    scale: null,
    panelPosition: null,
    panelSizes: { ...DEFAULT_PANEL_SIZES },
    collapsed: null,
    selectedTaskId: null,
    scrollLeft: 0,
    scrollTop: 0,
  };
}

function resolveStorage(storage?: Storage | null): Storage | null {
  if (storage !== undefined) return storage;
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}

function parseRange(value: unknown): Range | null {
  if (!value || typeof value !== 'object') return null;
  const r = value as { start?: unknown; end?: unknown };
  if (typeof r.start !== 'string' || typeof r.end !== 'string') return null;
  if (!isDateOnly(r.start) || !isDateOnly(r.end) || r.start > r.end) return null;
  return { start: r.start, end: r.end };
}

export function loadPlannerPrefs(storage?: Storage | null): PlannerPrefs {
  const store = resolveStorage(storage);
  const prefs = defaultPrefs();
  if (!store) return prefs;
  let raw: string | null = null;
  try {
    raw = store.getItem(PLANNER_PREFS_KEY);
  } catch {
    return prefs;
  }
  if (!raw) return prefs;
  let parsed: Record<string, unknown>;
  try {
    const value = JSON.parse(raw) as unknown;
    if (!value || typeof value !== 'object') return prefs;
    parsed = value as Record<string, unknown>;
  } catch {
    return prefs;
  }
  prefs.range = parseRange(parsed.range);
  if (parsed.scale === '1' || parsed.scale === '2') prefs.scale = parsed.scale;
  if (parsed.panelPosition === 'bottom' || parsed.panelPosition === 'side') prefs.panelPosition = parsed.panelPosition;
  const sizes = parsed.panelSizes as { bottom?: unknown; side?: unknown } | undefined;
  if (sizes && typeof sizes === 'object') {
    if (typeof sizes.bottom === 'number') prefs.panelSizes.bottom = clampPanelSize('bottom', sizes.bottom);
    if (typeof sizes.side === 'number') prefs.panelSizes.side = clampPanelSize('side', sizes.side);
  }
  if (typeof parsed.collapsed === 'boolean') prefs.collapsed = parsed.collapsed;
  if (typeof parsed.selectedTaskId === 'string' && parsed.selectedTaskId.length > 0) prefs.selectedTaskId = parsed.selectedTaskId;
  if (typeof parsed.scrollLeft === 'number' && Number.isFinite(parsed.scrollLeft) && parsed.scrollLeft >= 0) prefs.scrollLeft = parsed.scrollLeft;
  if (typeof parsed.scrollTop === 'number' && Number.isFinite(parsed.scrollTop) && parsed.scrollTop >= 0) prefs.scrollTop = parsed.scrollTop;
  return prefs;
}

export function savePlannerPrefs(prefs: PlannerPrefs, storage?: Storage | null): void {
  const store = resolveStorage(storage);
  if (!store) return;
  try {
    store.setItem(PLANNER_PREFS_KEY, JSON.stringify(prefs));
  } catch {
    /* local preferences are optional */
  }
}
