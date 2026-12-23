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
