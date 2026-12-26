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

/**
 * The state of the usability of a copy (F02). The ownership of a copy and its
 * usability are two different things: a copy of another dataset is not ours,
 * and a copy of our dataset can be unusable.
 */
export type BackupValidity = 'valid' | 'invalid' | 'unknown';

export interface BackupCopy {
  name: string;
  kind: BackupKind;
  size: number;
  path: string;
  /** The copy belongs to the current dataset and may be rotated (R01). */
  owned?: boolean;
  /**
   * The copy can be restored (F02). The field is absent in the copies of the
   * older builds: such a copy is treated as usable, as it was before.
   */
  validity?: BackupValidity;
  /** The reason why the copy cannot be restored (F02). */
  reason?: string;
}

/**
 * Whether the copy can be restored (F02). A copy of an older build without the
 * field is usable: the native side of such a build checked the ownership and
 * the integrity of the file.
 */
export function isValidCopy(copy: BackupCopy): boolean {
  if (copy.validity === undefined) return true;
  return copy.validity === 'valid';
}

/**
 * Whether the copy is ours and can be restored (F02). Only such copies count
 * in the depth of the storage and are shown in the preview of the deletion.
 */
export function isUsableDailyCopy(copy: BackupCopy): boolean {
  return (
    copy.kind === 'daily' &&
    copy.owned !== false &&
    isValidCopy(copy) &&
    Number.isFinite(copy.size) &&
    copy.size > 0
  );
}

export interface MaintenanceStatus {
  folder: string;
  keep: number;
  datasetId?: string;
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
  /** SHA-256 of the checked contents; the restore confirms this version (R06). */
  fingerprint?: string;
  path?: string;
}

export interface BackupRunContext {
  folder?: string;
  datasetId?: string;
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
  return copies.find((copy) => copy.name === name && isUsableDailyCopy(copy));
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
  const daily = copies.filter(isUsableDailyCopy).length;
  return Math.max(0, daily - Math.max(1, keep));
}

/** The copies that the rotation removes: the oldest own daily ones only (R01). */
export function rotationPlan(copies: BackupCopy[], keep: number): BackupCopy[] {
  const daily = copies
    .filter(isUsableDailyCopy)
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
  const manual = /^traceteam-manual-(\d{4}-\d{2}-\d{2})(?:T(\d{2})-(\d{2}))?/.exec(name);
  if (manual) {
    return manual[2] && manual[3] ? `${manual[1]} ${manual[2]}:${manual[3]}` : manual[1];
  }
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
  /** The confirmation is bound to the dataset, the folder and the file (R04). */
  lastFolder?: string;
  lastDatasetId?: string;
  lastCopyName?: string;
  lastCopyDay?: string;
  lastCatchUp?: boolean;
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
    const state: BackupSchedulerState = {
      lastRunDay: text('lastRunDay'),
      lastError: text('lastError'),
      lastErrorDay: text('lastErrorDay'),
      lastMessage: text('lastMessage'),
    };
    const folder = text('lastFolder');
    if (folder) state.lastFolder = folder;
    const datasetId = text('lastDatasetId');
    if (datasetId) state.lastDatasetId = datasetId;
    const copyName = text('lastCopyName');
    if (copyName) state.lastCopyName = copyName;
    const copyDay = text('lastCopyDay');
    if (copyDay) state.lastCopyDay = copyDay;
    if (typeof parsed.lastCatchUp === 'boolean') state.lastCatchUp = parsed.lastCatchUp;
    return state;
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
  context?: BackupRunContext,
): { day: string; catchUp: boolean } | null {
  if (dailyCopyOf(copies, today)) return null;
  const bound =
    state.lastFolder !== undefined ||
    state.lastDatasetId !== undefined ||
    state.lastCopyName !== undefined ||
    state.lastCopyDay !== undefined;
  if (!bound) {
    // The state of the previous version remembers only the day of the run.
    if (state.lastRunDay === today) return null;
    if (state.lastRunDay === previousDay(today)) return { day: today, catchUp: false };
    return pendingBackup(copies, today);
  }
  const folderMatches =
    context?.folder === undefined ||
    state.lastFolder === undefined ||
    state.lastFolder === context.folder;
  const datasetMatches =
    context?.datasetId === undefined ||
    state.lastDatasetId === undefined ||
    state.lastDatasetId === context.datasetId;
  if (!folderMatches || !datasetMatches) return pendingBackup(copies, today);
  const confirmedCopy =
    state.lastCopyName === undefined ||
    copies.some((copy) => copy.name === state.lastCopyName && isUsableDailyCopy(copy));
  if (!confirmedCopy) return pendingBackup(copies, today);
  if (state.lastRunDay === today) return null;
  if (state.lastRunDay === previousDay(today)) return { day: today, catchUp: false };
  return pendingBackup(copies, today);
}

/** The part of the port that the scheduler needs. */
export interface BackupRunnerPort {
  status(folder: string | null, keep: number, today: string, days?: string[]): Promise<import('./contracts').Result<MaintenanceStatus>>;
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

/** Whether the native result confirms the actual copy in the resolved folder. */
export function confirmCreatedCopy(
  copies: BackupCopy[],
  day: string,
  folder?: string,
): BackupCopy | undefined {
  const name = dailyCopyName(day);
  const prefix = folder ? folder.replace(/[\\/]+$/, '') : '';
  return copies.find((copy) => {
    if (copy.name !== name || !isUsableDailyCopy(copy)) return false;
    if (prefix && !copy.path.startsWith(prefix)) return false;
    return true;
  });
}

/**
 * Runs the daily copy if it is due. The scheduler lives in the lifecycle of
 * the application, not in the settings screen: a fresh profile and a launch
 * after a missed day get a copy without opening the settings. A failure
 * keeps the error for the screen and is retried on the next run. The
 * confirmation is bound to the dataset, the folder and the actual file; the
 * result of the native write is verified (R04). Calls are serialized so
 * parallel focus/timer events do not make a second copy.
 */
let schedulerQueue: Promise<unknown> = Promise.resolve();

export function runScheduledBackup(
  port: BackupRunnerPort,
  options: ScheduledBackupOptions,
): Promise<ScheduledBackupOutcome> {
  const run = () => runScheduledBackupInner(port, options);
  const result = schedulerQueue.then(run, run);
  schedulerQueue = result.then(
    () => undefined,
    () => undefined,
  );
  return result;
}

async function runScheduledBackupInner(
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
    const days = new Set([today, previousDay(today)]);
    if (state.lastCopyDay) days.add(state.lastCopyDay);
    statusResult = await port.status(folder, keep, today, [...days]);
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
  const resolvedFolder = statusResult.value.folder;
  const datasetId = statusResult.value.datasetId;
  const next = nextScheduledBackup(copies, today, state, {
    folder: resolvedFolder,
    datasetId,
  });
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
  const confirmed = confirmCreatedCopy(runResult.value.copies, next.day, resolvedFolder);
  if (!confirmed) {
    const message = `Копия за ${next.day} не подтверждена после записи: файл не найден в папке копий`;
    remember({ ...state, lastError: message, lastErrorDay: today, lastMessage: null });
    return {
      status: 'failed',
      day: next.day,
      catchUp: next.catchUp,
      message,
      error: message,
      copies: runResult.value.copies,
      state,
    };
  }
  const message = next.catchUp
    ? `Создана догоняющая копия за ${next.day}: приложение не было открыто в этот день`
    : `Создана дневная копия за ${next.day}`;
  remember({
    lastRunDay: today,
    lastError: null,
    lastErrorDay: null,
    lastMessage: message,
    lastFolder: resolvedFolder,
    ...(datasetId ? { lastDatasetId: datasetId } : {}),
    lastCopyName: confirmed.name,
    lastCopyDay: next.day,
    lastCatchUp: next.catchUp,
  });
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
