/** Local registry preferences (panel, widths, sort, filters, search, columns, selection survive restarts). */
import type { AtomicStatus } from '../../domain/model';
import type { RegisterFilters, RegisterSort, RegisterSortKey } from '../../domain/taskQuery';

export type RegisterColumnId =
  | 'no'
  | 'key'
  | 'title'
  | 'type'
  | 'owner'
  | 'status'
  | 'estimate'
  | 'start'
  | 'end'
  | 'progress'
  | 'actions';

export interface RegisterColumnDef {
  id: RegisterColumnId;
  label: string;
  hideable: boolean;
  sortable: boolean;
  grow?: boolean;
}

export const REGISTER_COLUMNS: readonly RegisterColumnDef[] = [
  { id: 'no', label: '№', hideable: true, sortable: false },
  { id: 'key', label: 'Ключ Jira', hideable: true, sortable: true },
  { id: 'title', label: 'Задача', hideable: false, sortable: true, grow: true },
  { id: 'type', label: 'Тип работы', hideable: true, sortable: true },
  { id: 'owner', label: 'Исполнитель', hideable: true, sortable: true },
  { id: 'status', label: 'Статус', hideable: true, sortable: true },
  { id: 'estimate', label: 'Оценка', hideable: true, sortable: true },
  { id: 'start', label: 'Начало', hideable: true, sortable: true },
  { id: 'end', label: 'Окончание', hideable: true, sortable: true },
  { id: 'progress', label: 'Прогресс', hideable: true, sortable: true },
  { id: 'actions', label: '', hideable: true, sortable: false },
];

export const CLOSED_COLUMN_WIDTHS: Record<Exclude<RegisterColumnId, 'title'>, number> = {
  no: 49,
  key: 109,
  type: 149,
  owner: 147,
  status: 144,
  estimate: 95,
  start: 115,
  end: 115,
  progress: 144,
  // Both row actions (edit and delete) must stay fully visible (review #35).
  actions: 84,
};

export const OPEN_COLUMN_WIDTHS: Record<Exclude<RegisterColumnId, 'title'>, number> = {
  no: 36,
  key: 80,
  type: 149,
  owner: 120,
  status: 120,
  estimate: 70,
  start: 88,
  end: 88,
  progress: 122,
  actions: 84,
};

export const COLUMN_WIDTH_MIN = 40;
export const COLUMN_WIDTH_MAX = 1200;
/** Minimal readable width of the task title column (review #35). */
export const TITLE_MIN_WIDTH = 180;

export const REGISTER_PREFS_KEY = 'traceteam.register.prefs';

export interface RegisterPrefs {
  panelOpen: boolean;
  search: string;
  filters: RegisterFilters;
  sort: RegisterSort;
  widths: Partial<Record<RegisterColumnId, number>>;
  hiddenColumns: RegisterColumnId[];
  collapsed: string[];
  selectedTaskId: string | null;
}

export const DEFAULT_REGISTER_PREFS: RegisterPrefs = {
  panelOpen: true,
  search: '',
  filters: { employeeId: null, roleId: null, workTypeId: null, status: null },
  sort: { key: 'order', dir: 'asc' },
  widths: {},
  hiddenColumns: [],
  collapsed: [],
  selectedTaskId: null,
};

const COLUMN_IDS: readonly RegisterColumnId[] = REGISTER_COLUMNS.map((c) => c.id);
const HIDEABLE_IDS: readonly RegisterColumnId[] = REGISTER_COLUMNS.filter((c) => c.hideable).map((c) => c.id);
const SORT_KEYS: readonly RegisterSortKey[] = [
  'order',
  'key',
  'title',
  'type',
  'owner',
  'status',
  'estimate',
  'start',
  'end',
  'progress',
];
const STATUSES: readonly AtomicStatus[] = ['open', 'active', 'paused', 'closed'];

export function clampColumnWidth(width: number): number {
  if (!Number.isFinite(width)) return COLUMN_WIDTH_MIN;
  return Math.min(COLUMN_WIDTH_MAX, Math.max(COLUMN_WIDTH_MIN, Math.round(width)));
}

/** Effective column width: null for auto-growing title column without a custom width. */
export function effectiveColumnWidth(
  id: RegisterColumnId,
  widths: Partial<Record<RegisterColumnId, number>>,
  panelOpen: boolean,
): number | null {
  const custom = widths[id];
  if (id === 'title') {
    if (typeof custom !== 'number' || !Number.isFinite(custom)) return null;
    return Math.max(TITLE_MIN_WIDTH, clampColumnWidth(custom));
  }
  if (typeof custom === 'number' && Number.isFinite(custom)) return clampColumnWidth(custom);
  const base = panelOpen ? OPEN_COLUMN_WIDTHS : CLOSED_COLUMN_WIDTHS;
  return base[id];
}

function resolveStorage(storage?: Storage | null): Storage | null {
  if (storage !== undefined) return storage;
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}

function defaultPrefs(): RegisterPrefs {
  return {
    panelOpen: DEFAULT_REGISTER_PREFS.panelOpen,
    search: DEFAULT_REGISTER_PREFS.search,
    filters: { ...DEFAULT_REGISTER_PREFS.filters },
    sort: { ...DEFAULT_REGISTER_PREFS.sort },
    widths: {},
    hiddenColumns: [],
    collapsed: [],
    selectedTaskId: null,
  };
}

export function loadRegisterPrefs(storage?: Storage | null): RegisterPrefs {
  const store = resolveStorage(storage);
  const prefs = defaultPrefs();
  if (!store) return prefs;
  let raw: string | null = null;
  try {
    raw = store.getItem(REGISTER_PREFS_KEY);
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
  if (typeof parsed.panelOpen === 'boolean') prefs.panelOpen = parsed.panelOpen;
  if (typeof parsed.search === 'string') prefs.search = parsed.search;

  const rawFilters = parsed.filters;
  if (rawFilters && typeof rawFilters === 'object') {
    const f = rawFilters as Record<string, unknown>;
    const id = (v: unknown) => (typeof v === 'string' && v.trim().length > 0 ? v : null);
    prefs.filters = {
      employeeId: id(f.employeeId),
      roleId: id(f.roleId),
      workTypeId: id(f.workTypeId),
      status: typeof f.status === 'string' && (STATUSES as readonly string[]).includes(f.status)
        ? (f.status as AtomicStatus)
        : null,
    };
  }

  const rawSort = parsed.sort;
  if (rawSort && typeof rawSort === 'object') {
    const s = rawSort as Record<string, unknown>;
    if (typeof s.key === 'string' && (SORT_KEYS as readonly string[]).includes(s.key)) {
      prefs.sort.key = s.key as RegisterSortKey;
    }
    if (s.dir === 'asc' || s.dir === 'desc') prefs.sort.dir = s.dir;
  }

  const rawWidths = parsed.widths;
  if (rawWidths && typeof rawWidths === 'object') {
    const w = rawWidths as Record<string, unknown>;
    const nextWidths: Partial<Record<RegisterColumnId, number>> = {};
    for (const id of COLUMN_IDS) {
      const value = w[id];
      if (typeof value === 'number' && Number.isFinite(value)) nextWidths[id] = clampColumnWidth(value);
    }
    prefs.widths = nextWidths;
  }

  if (Array.isArray(parsed.hiddenColumns)) {
    const seen = new Set<RegisterColumnId>();
    for (const item of parsed.hiddenColumns) {
      if (typeof item === 'string' && (HIDEABLE_IDS as readonly string[]).includes(item)) {
        seen.add(item as RegisterColumnId);
      }
    }
    prefs.hiddenColumns = [...seen];
  }

  if (Array.isArray(parsed.collapsed)) {
    const seen = new Set<string>();
    for (const item of parsed.collapsed) {
      if (typeof item === 'string' && item.length > 0) seen.add(item);
    }
    prefs.collapsed = [...seen];
  }

  if (typeof parsed.selectedTaskId === 'string' && parsed.selectedTaskId.length > 0) {
    prefs.selectedTaskId = parsed.selectedTaskId;
  }

  return prefs;
}

export function saveRegisterPrefs(prefs: RegisterPrefs, storage?: Storage | null): void {
  const store = resolveStorage(storage);
  if (!store) return;
  try {
    store.setItem(REGISTER_PREFS_KEY, JSON.stringify(prefs));
  } catch {
    /* local preferences are optional */
  }
}
