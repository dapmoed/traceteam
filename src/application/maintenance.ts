/**
 * Copies of the database and the restore: the rules of the screen (T34).
 *
 * The layer of the application decides when a copy is due, how many daily
 * copies are removed by the rotation and what the user has to confirm before
 * the database is replaced. The native side only writes the files and checks
 * them.
 */

/** Kind of a copy of the database. */
export type BackupKind = 'daily' | 'manual' | 'preMigration' | 'safety';

export interface BackupCopy {
  name: string;
  kind: BackupKind;
  size: number;
  path: string;
}

export interface MaintenanceStatus {
  folder: string;
  keep: number;
  copies: BackupCopy[];
  /** The copy of the day is missing: the application was closed. */
  missed: boolean;
  /** The copies of the application are not encrypted. */
  encrypted: boolean;
}

export interface MaintenanceResult {
  ok: boolean;
  message: string;
  copies: BackupCopy[];
  generationId: string;
}

export interface VerifyResult {
  ok: boolean;
  message: string;
}

/** The name of the daily copy of the day. */
export function dailyCopyName(day: string): string {
  return `traceteam-${day}.db`;
}

/** The name of the manual copy of the moment. */
export function manualCopyName(stamp: string): string {
  return `traceteam-manual-${stamp}.db`;
}

/** The day that follows the given one. */
export function nextDay(day: string): string {
  const date = new Date(`${day}T00:00:00Z`);
  if (Number.isNaN(date.getTime())) return day;
  date.setUTCDate(date.getUTCDate() + 1);
  return date.toISOString().slice(0, 10);
}

/** The day that precedes the given one. */
export function previousDay(day: string): string {
  const date = new Date(`${day}T00:00:00Z`);
  if (Number.isNaN(date.getTime())) return day;
  date.setUTCDate(date.getUTCDate() - 1);
  return date.toISOString().slice(0, 10);
}

/** The daily copy of the day among the copies. */
export function dailyCopyOf(copies: BackupCopy[], day: string): BackupCopy | undefined {
  const name = dailyCopyName(day);
  return copies.find((copy) => copy.kind === 'daily' && copy.name === name);
}

/**
 * The copy that is due. The copy of the day is made once a day. If the
 * application was not opened on the previous day, one catch-up copy of that
 * day is made instead of a copy for every missed day.
 */
export function pendingBackup(
  copies: BackupCopy[],
  today: string,
): { day: string; catchUp: boolean } | null {
  if (dailyCopyOf(copies, today)) return null;
  const yesterday = previousDay(today);
  if (!dailyCopyOf(copies, yesterday)) {
    // The copy of the previous day is missing: the application was closed.
    // One catch-up copy of that day is made.
    return { day: yesterday, catchUp: true };
  }
  return { day: today, catchUp: false };
}

/** The days without a daily copy before the given day. */
export function missedDays(copies: BackupCopy[], today: string, limit = 30): string[] {
  const missed: string[] = [];
  let day = previousDay(today);
  for (let index = 0; index < limit; index += 1) {
    if (!dailyCopyOf(copies, day)) missed.push(day);
    day = previousDay(day);
  }
  return missed.reverse();
}

/** The number of the daily copies that the rotation removes. */
export function rotationCount(copies: BackupCopy[], keep: number): number {
  const daily = copies.filter((copy) => copy.kind === 'daily').length;
  return Math.max(0, daily - Math.max(1, keep));
}

/** The copies that the rotation removes: the oldest daily ones. */
export function rotationPlan(copies: BackupCopy[], keep: number): BackupCopy[] {
  const daily = copies
    .filter((copy) => copy.kind === 'daily')
    .sort((a, b) => a.name.localeCompare(b.name));
  const count = rotationCount(copies, keep);
  return daily.slice(0, count);
}

/** The Russian name of the kind of a copy. */
export function backupKindLabel(kind: BackupKind): string {
  switch (kind) {
    case 'daily':
      return 'Дневная';
    case 'manual':
      return 'Ручная';
    case 'preMigration':
      return 'Перед миграцией';
    case 'safety':
      return 'Страховочная';
    default:
      return 'Копия';
  }
}

/** The size of a file for the screen. */
export function formatSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 КБ';
  if (bytes < 1024) return `${bytes} Б`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} КБ`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} МБ`;
}

/** The date of the name of a copy for the screen. */
export function copyDate(name: string): string {
  const daily = /^traceteam-(\d{4}-\d{2}-\d{2})\.db$/.exec(name);
  if (daily) return daily[1];
  const manual = /^traceteam-manual-(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})/.exec(name);
  if (manual) return `${manual[1]} ${manual[2]}:${manual[3]}`;
  return name;
}

// ---------- The scheduler of the daily copies (review #05) ----------

/** The moment of the last scheduled run and its outcome, kept on the device. */
export const BACKUP_SCHEDULER_KEY = 'traceteam.backup.scheduler';
/** The event that tells the open screens about a change of the copies. */
export const MAINTENANCE_EVENT = 'traceteam.maintenance';

export interface BackupSchedulerState {
  lastRunDay: string | null;
  lastError: string | null;
  lastErrorDay: string | null;
  lastMessage: string | null;
}

const EMPTY_SCHEDULER_STATE: BackupSchedulerState = {
  lastRunDay: null,
  lastError: null,
  lastErrorDay: null,
  lastMessage: null,
};

function resolveSchedulerStorage(storage?: Storage | null): Storage | null {
  if (storage !== undefined) return storage;
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}

export function loadBackupSchedulerState(storage?: Storage | null): BackupSchedulerState {
  const store = resolveSchedulerStorage(storage);
  if (!store) return { ...EMPTY_SCHEDULER_STATE };
  let raw: string | null = null;
  try {
    raw = store.getItem(BACKUP_SCHEDULER_KEY);
  } catch {
    return { ...EMPTY_SCHEDULER_STATE };
  }
  if (!raw) return { ...EMPTY_SCHEDULER_STATE };
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const text = (key: string): string | null =>
      typeof parsed[key] === 'string' && (parsed[key] as string).length > 0
        ? (parsed[key] as string)
        : null;
    return {
      lastRunDay: text('lastRunDay'),
      lastError: text('lastError'),
      lastErrorDay: text('lastErrorDay'),
      lastMessage: text('lastMessage'),
    };
  } catch {
    return { ...EMPTY_SCHEDULER_STATE };
  }
}

export function saveBackupSchedulerState(
  state: BackupSchedulerState,
  storage?: Storage | null,
): void {
  const store = resolveSchedulerStorage(storage);
  if (!store) return;
  try {
    store.setItem(BACKUP_SCHEDULER_KEY, JSON.stringify(state));
  } catch {
    /* local preferences are optional */
  }
}

/** Tells the open screens that the copies or the scheduler state changed. */
export function notifyMaintenanceChanged(): void {
  if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
    window.dispatchEvent(new CustomEvent(MAINTENANCE_EVENT));
  }
}

/** The stamp of a copy: the given day and the local time of the moment. */
export function backupStamp(day: string, now: Date = new Date()): string {
  const time = [now.getHours(), now.getMinutes(), now.getSeconds()]
    .map((part) => String(part).padStart(2, '0'))
    .join('-');
  return `${day}T${time}`;
}

/**
 * The next copy that the scheduler has to make. A daily copy is made once a
 * day; after a missed day exactly one catch-up copy is made, then the daily
 * copy of the next day follows the schedule. A failed attempt is repeated
 * because `lastRunDay` is only set after a confirmed copy.
 */
export function nextScheduledBackup(
  copies: BackupCopy[],
  today: string,
  state: BackupSchedulerState,
): { day: string; catchUp: boolean } | null {
  if (dailyCopyOf(copies, today)) return null;
  if (state.lastRunDay === today) return null;
  if (state.lastRunDay === previousDay(today)) return { day: today, catchUp: false };
  return pendingBackup(copies, today);
}

/** The part of the port that the scheduler needs. */
export interface BackupRunnerPort {
  status(folder: string | null, keep: number, today: string): Promise<import('./contracts').Result<MaintenanceStatus>>;
  run(
    folder: string | null,
    keep: number,
    day: string,
    manual: boolean,
    stamp: string,
  ): Promise<import('./contracts').Result<MaintenanceResult>>;
}

export interface ScheduledBackupOptions {
  folder: string | null;
  keep: number;
  today: string;
  schedule: 'daily';
  /** The injected clock for the stamp of a manual test copy. */
  now?: Date;
  storage?: Storage | null;
}

export interface ScheduledBackupOutcome {
  status: 'created' | 'skipped' | 'failed';
  day?: string;
  catchUp?: boolean;
  message: string;
  error?: string;
  copies?: BackupCopy[];
  state: BackupSchedulerState;
}

/**
 * Runs the daily copy if it is due. The scheduler lives in the lifecycle of
 * the application, not in the settings screen: a fresh profile and a launch
 * after a missed day get a copy without opening the settings. A failure
 * keeps the error for the screen and is retried on the next run.
 */
export async function runScheduledBackup(
  port: BackupRunnerPort,
  options: ScheduledBackupOptions,
): Promise<ScheduledBackupOutcome> {
  const { folder, keep, today, schedule } = options;
  const storage = options.storage;
  let state = loadBackupSchedulerState(storage);
  if (schedule !== 'daily') {
    return { status: 'skipped', message: 'Расписание копий отключено', state };
  }
  const remember = (next: BackupSchedulerState): BackupSchedulerState => {
    state = next;
    saveBackupSchedulerState(state, storage);
    notifyMaintenanceChanged();
    return state;
  };

  let statusResult: import('./contracts').Result<MaintenanceStatus>;
  try {
    statusResult = await port.status(folder, keep, today);
  } catch {
    statusResult = {
      ok: false,
      error: { code: 'BACKUP_STATUS_FAILED', message: 'Не удалось проверить состояние копий', retryable: true },
    };
  }
  if (!statusResult.ok) {
    const message = statusResult.error.message;
    remember({ ...state, lastError: message, lastErrorDay: today, lastMessage: null });
    return { status: 'failed', message, error: message, state };
  }
  const copies = statusResult.value.copies;
  const next = nextScheduledBackup(copies, today, state);
  if (!next) {
    return { status: 'skipped', message: 'Дневная копия уже создана', copies, state };
  }

  let runResult: import('./contracts').Result<MaintenanceResult>;
  try {
    runResult = await port.run(folder, keep, next.day, false, backupStamp(next.day, options.now));
  } catch {
    runResult = {
      ok: false,
      error: { code: 'BACKUP_FAILED', message: 'Не удалось создать копию базы данных', retryable: true },
    };
  }
  if (!runResult.ok) {
    const message = runResult.error.message;
    remember({ ...state, lastError: message, lastErrorDay: today, lastMessage: null });
    return {
      status: 'failed',
      day: next.day,
      catchUp: next.catchUp,
      message,
      error: message,
      copies,
      state,
    };
  }
  const message = next.catchUp
    ? `Создана догоняющая копия за ${next.day}: приложение не было открыто в этот день`
    : `Создана дневная копия за ${next.day}`;
  remember({ lastRunDay: today, lastError: null, lastErrorDay: null, lastMessage: message });
  return {
    status: 'created',
    day: next.day,
    catchUp: next.catchUp,
    message,
    copies: runResult.value.copies,
    state,
  };
}

/** The warning that the user confirms before the restore. */
export function restoreWarning(copy: BackupCopy): string {
  const date = copyDate(copy.name);
  return [
    `База данных будет заменена копией ${copy.name} (от ${date}).`,
    'Текущее состояние сохранится страховочной копией, но все правки после снятия копии будут потеряны.',
    'Запись и синхронизация на время восстановления остановлены.',
  ].join(' ');
}

/** Whether the restore has to be confirmed by the user. */
export function restoreNeedsConfirmation(): boolean {
  return true;
}
