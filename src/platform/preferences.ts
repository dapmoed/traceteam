/**
 * Local preferences of the device (T33).
 *
 * The preferences of the interface are stored on every device separately and
 * are not replaced by the synchronisation of the work data. The schema has a
 * version: an older scheme is migrated without losing the values that are
 * still known.
 */
import type { Result } from '../application/contracts';
import { err, ok } from '../application/contracts';

export const PREFERENCES_VERSION = 2;
export const PREFERENCES_KEY = 'traceteam.preferences';
export const LEGACY_SHELL_KEY = 'traceteam.prefs';
export const LEGACY_PLANNER_KEY = 'traceteam.planner.prefs';

export type ThemeChoice = 'system' | 'light' | 'dark';
export type DateFormat = 'dd.MM.yyyy' | 'dd/MM/yyyy' | 'yyyy-MM-dd';
export function isDateFormat(value: unknown): value is DateFormat {
  return value === 'dd.MM.yyyy' || value === 'dd/MM/yyyy' || value === 'yyyy-MM-dd';
}
export type PlannerScale = '1' | '2';
export type BacklogPanelPosition = 'bottom' | 'side';

export interface GeneralPreferences {
  /** The only language of the MVP. */
  language: 'ru';
  theme: ThemeChoice;
  dateFormat: DateFormat;
  /** 1 — Monday. */
  firstDayOfWeek: 1;
}

export interface PlannerPreferences {
  scale: PlannerScale;
  backlogPanel: BacklogPanelPosition;
  rowHeight: number;
}

export interface ColorPreferences {
  /** Colors of the statuses of the tasks. */
  status: Record<string, string>;
  /** Colors of the work types by their identifier. */
  workTypes: Record<string, string>;
  weekend: string;
  holiday: string;
}

export interface TrashPreferences {
  retentionDays: number;
}

export interface BackupPreferences {
  /** The schedule of the daily copies. */
  schedule: 'daily';
  /** The number of the daily copies that are kept. */
  keep: number;
  /** The folder of the copies; null means the default folder of the system. */
  folder: string | null;
}

export interface Preferences {
  version: number;
  general: GeneralPreferences;
  planner: PlannerPreferences;
  colors: ColorPreferences;
  trash: TrashPreferences;
  backup: BackupPreferences;
  /** The enabled built-in adapters. */
  extensions: string[];
}

export const DEFAULT_STATUS_COLORS: Record<string, string> = {
  open: '#98A6B6',
  analyst: '#F59799',
  dev: '#66C58B',
  test: '#EDCA5A',
  review: '#356AB3',
  paused: '#B94C0C',
  closed: '#603893',
};

export const DEFAULT_WEEKEND_COLOR = '#DCEAFD';
export const DEFAULT_HOLIDAY_COLOR = '#FFE0E0';

const DEFAULT_STATUS_FOREGROUND: Record<string, string> = {
  open: '#111C29',
  analyst: '#431223',
  dev: '#082E1B',
  test: '#392B06',
  review: '#FFFFFF',
  paused: '#FFFFFF',
  closed: '#FFFFFF',
};

function readableForeground(hex: string): string {
  const value = hex.trim().replace(/^#/, '');
  if (!/^[0-9a-fA-F]{6}$/.test(value)) return '#FFFFFF';
  const channels = [0, 2, 4].map((offset) => {
    const s = parseInt(value.slice(offset, offset + 2), 16) / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  const luminance = 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
  return luminance > 0.32 ? '#111C29' : '#FFFFFF';
}

/** The approved values of the first run. */
export function defaultPreferences(): Preferences {
  return {
    version: PREFERENCES_VERSION,
    general: { language: 'ru', theme: 'system', dateFormat: 'dd.MM.yyyy', firstDayOfWeek: 1 },
    planner: { scale: '2', backlogPanel: 'bottom', rowHeight: 56 },
    colors: {
      status: { ...DEFAULT_STATUS_COLORS },
      workTypes: {},
      weekend: DEFAULT_WEEKEND_COLOR,
      holiday: DEFAULT_HOLIDAY_COLOR,
    },
    trash: { retentionDays: 30 },
    backup: { schedule: 'daily', keep: 30, folder: null },
    extensions: [],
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

function readJson(store: Storage | null, key: string): Record<string, unknown> | null {
  if (!store) return null;
  let raw: string | null = null;
  try {
    raw = store.getItem(key);
  } catch {
    return null;
  }
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as unknown;
    if (!value || typeof value !== 'object') return null;
    return value as Record<string, unknown>;
  } catch {
    return null;
  }
}

function asString(value: unknown, fallback: string): string {
  return typeof value === 'string' && value.length > 0 ? value : fallback;
}

function asNumber(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function asStringMap(value: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!value || typeof value !== 'object') return out;
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    if (typeof item === 'string' && /^#[0-9a-fA-F]{6}$/.test(item)) out[key] = item;
  }
  return out;
}

/** The scheme of the first version: flat values without groups. */
interface LegacyPreferences {
  theme?: unknown;
  language?: unknown;
  dateFormat?: unknown;
  firstDayOfWeek?: unknown;
  plannerScale?: unknown;
  panelPosition?: unknown;
  rowHeight?: unknown;
  trashRetentionDays?: unknown;
  backupKeep?: unknown;
  backupFolder?: unknown;
}

/**
 * Migrates the values of an older scheme: the known values are moved into the
 * groups of the current scheme, the unknown ones are dropped. The values that
 * the user has set are never lost.
 */
function migrateLegacy(legacy: LegacyPreferences, target: Preferences): Preferences {
  const prefs = target;
  if (legacy.theme === 'system' || legacy.theme === 'light' || legacy.theme === 'dark') {
    prefs.general.theme = legacy.theme;
  }
  if (legacy.language === 'ru') prefs.general.language = 'ru';
  if (isDateFormat(legacy.dateFormat)) prefs.general.dateFormat = legacy.dateFormat;
  if (legacy.firstDayOfWeek === 1) prefs.general.firstDayOfWeek = 1;
  if (legacy.plannerScale === '1' || legacy.plannerScale === '2') prefs.planner.scale = legacy.plannerScale;
  if (legacy.panelPosition === 'bottom' || legacy.panelPosition === 'side') {
    prefs.planner.backlogPanel = legacy.panelPosition;
  }
  if (typeof legacy.rowHeight === 'number' && Number.isFinite(legacy.rowHeight)) {
    prefs.planner.rowHeight = legacy.rowHeight;
  }
  if (typeof legacy.trashRetentionDays === 'number' && Number.isFinite(legacy.trashRetentionDays)) {
    prefs.trash.retentionDays = legacy.trashRetentionDays;
  }
  if (typeof legacy.backupKeep === 'number' && Number.isFinite(legacy.backupKeep)) {
    prefs.backup.keep = legacy.backupKeep;
  }
  if (typeof legacy.backupFolder === 'string') prefs.backup.folder = legacy.backupFolder;
  return prefs;
}

/** Reads the values of the current scheme. */
function readCurrent(parsed: Record<string, unknown>, target: Preferences): Preferences {
  const prefs = target;
  const general = parsed.general;
  if (general && typeof general === 'object') {
    const g = general as Record<string, unknown>;
    if (g.language === 'ru') prefs.general.language = 'ru';
    if (g.theme === 'system' || g.theme === 'light' || g.theme === 'dark') prefs.general.theme = g.theme;
    if (isDateFormat(g.dateFormat)) prefs.general.dateFormat = g.dateFormat;
    if (g.firstDayOfWeek === 1) prefs.general.firstDayOfWeek = 1;
  }
  const planner = parsed.planner;
  if (planner && typeof planner === 'object') {
    const p = planner as Record<string, unknown>;
    if (p.scale === '1' || p.scale === '2') prefs.planner.scale = p.scale;
    if (p.backlogPanel === 'bottom' || p.backlogPanel === 'side') prefs.planner.backlogPanel = p.backlogPanel;
    prefs.planner.rowHeight = Math.max(36, Math.min(120, asNumber(p.rowHeight, prefs.planner.rowHeight)));
  }
  const colors = parsed.colors;
  if (colors && typeof colors === 'object') {
    const c = colors as Record<string, unknown>;
    prefs.colors.status = { ...prefs.colors.status, ...asStringMap(c.status) };
    prefs.colors.workTypes = { ...prefs.colors.workTypes, ...asStringMap(c.workTypes) };
    prefs.colors.weekend = asString(c.weekend, prefs.colors.weekend);
    prefs.colors.holiday = asString(c.holiday, prefs.colors.holiday);
  }
  const trash = parsed.trash;
  if (trash && typeof trash === 'object') {
    const t = trash as Record<string, unknown>;
    prefs.trash.retentionDays = Math.max(1, Math.round(asNumber(t.retentionDays, prefs.trash.retentionDays)));
  }
  const backup = parsed.backup;
  if (backup && typeof backup === 'object') {
    const b = backup as Record<string, unknown>;
    if (b.schedule === 'daily') prefs.backup.schedule = 'daily';
    prefs.backup.keep = Math.max(1, Math.round(asNumber(b.keep, prefs.backup.keep)));
    prefs.backup.folder = typeof b.folder === 'string' ? b.folder : null;
  }
  if (Array.isArray(parsed.extensions)) {
    prefs.extensions = parsed.extensions.filter((item): item is string => typeof item === 'string');
  }
  return prefs;
}

/**
 * The preferences of the device. The scheme of the storage is migrated to the
 * given version; the values of the older schemes are kept.
 */
export function loadPreferences(
  version: number = PREFERENCES_VERSION,
  storage?: Storage | null,
): Preferences {
  const prefs = defaultPreferences();
  const store = resolveStorage(storage);
  const parsed = readJson(store, PREFERENCES_KEY);
  if (parsed) {
    const stored = parsed.version;
    if (typeof stored === 'number' && stored >= 2) {
      readCurrent(parsed, prefs);
    } else {
      // The first scheme: the values are in the groups of the old keys.
      const legacyShell = readJson(store, LEGACY_SHELL_KEY);
      const legacyPlanner = readJson(store, LEGACY_PLANNER_KEY);
      migrateLegacy(
        {
          ...(parsed as LegacyPreferences),
          theme: (parsed as LegacyPreferences).theme ?? legacyShell?.theme,
          plannerScale: (parsed as LegacyPreferences).plannerScale ?? legacyPlanner?.scale,
          panelPosition: (parsed as LegacyPreferences).panelPosition ?? legacyPlanner?.panelPosition,
        },
        prefs,
      );
      readCurrent(parsed, prefs);
    }
  } else {
    // The first run: the values of the older keys of the shell and the planner.
    const legacyShell = readJson(store, LEGACY_SHELL_KEY);
    const legacyPlanner = readJson(store, LEGACY_PLANNER_KEY);
    if (legacyShell || legacyPlanner) {
      migrateLegacy(
        {
          theme: legacyShell?.theme,
          plannerScale: legacyPlanner?.scale,
          panelPosition: legacyPlanner?.panelPosition,
        },
        prefs,
      );
    }
  }
  prefs.version = version;
  return prefs;
}

/** A patch of the preferences: the groups and their values are optional. */
export type PreferencesPatch = {
  [K in keyof Preferences]?: Preferences[K] extends unknown[]
    ? Preferences[K]
    : Preferences[K] extends object
      ? Partial<Preferences[K]>
      : Preferences[K];
};

/** Merges the patch into the preferences of the device and saves them. */
export async function savePreferences(
  patch: PreferencesPatch,
  storage?: Storage | null,
): Promise<Result<Preferences>> {
  const store = resolveStorage(storage);
  if (!store) {
    return err({ code: 'NO_STORAGE', message: 'Настройки не сохраняются на этом устройстве', retryable: false });
  }
  const current = loadPreferences(PREFERENCES_VERSION, store);
  const next: Preferences = {
    version: PREFERENCES_VERSION,
    general: { ...current.general, ...(patch.general ?? {}) },
    planner: { ...current.planner, ...(patch.planner ?? {}) },
    colors: {
      ...current.colors,
      ...(patch.colors ?? {}),
      status: { ...current.colors.status, ...(patch.colors?.status ?? {}) },
      workTypes: { ...current.colors.workTypes, ...(patch.colors?.workTypes ?? {}) },
    },
    trash: { ...current.trash, ...(patch.trash ?? {}) },
    backup: { ...current.backup, ...(patch.backup ?? {}) },
    extensions: patch.extensions ?? current.extensions,
  };
  try {
    store.setItem(PREFERENCES_KEY, JSON.stringify(next));
  } catch {
    return err({ code: 'SAVE_FAILED', message: 'Настройки не сохранены', retryable: true });
  }
  if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
    window.dispatchEvent(new CustomEvent('traceteam.preferences'));
  }
  return ok(next);
}

/**
 * Applies the preferences to the document: the theme and the colors of the
 * statuses and of the calendar.
 */
export function applyPreferences(prefs: Preferences, resolvedTheme: 'light' | 'dark'): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  root.dataset.theme = resolvedTheme;
  root.style.colorScheme = resolvedTheme;
  for (const [status, color] of Object.entries(prefs.colors.status)) {
    root.style.setProperty(`--status-${status}-bg`, color);
    const defaultColor = DEFAULT_STATUS_COLORS[status];
    const foreground =
      defaultColor && color.toLowerCase() === defaultColor.toLowerCase()
        ? (DEFAULT_STATUS_FOREGROUND[status] ?? readableForeground(color))
        : readableForeground(color);
    root.style.setProperty(`--status-${status}-fg`, foreground);
  }
  // The weekend and holiday defaults differ between the light and the dark
  // theme; an inline override is set only for a color chosen by the user.
  if (prefs.colors.weekend.toLowerCase() !== DEFAULT_WEEKEND_COLOR.toLowerCase()) {
    root.style.setProperty('--day-weekend-bg', prefs.colors.weekend);
  } else {
    root.style.removeProperty('--day-weekend-bg');
  }
  if (prefs.colors.holiday.toLowerCase() !== DEFAULT_HOLIDAY_COLOR.toLowerCase()) {
    root.style.setProperty('--day-holiday-bg', prefs.colors.holiday);
  } else {
    root.style.removeProperty('--day-holiday-bg');
  }
  for (const [id, color] of Object.entries(prefs.colors.workTypes)) {
    root.style.setProperty(`--worktype-${id}`, color);
  }
}
