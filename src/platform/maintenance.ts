/**
 * The native calls of the maintenance (T34).
 *
 * Inside Tauri the copies are written by the native side into the chosen
 * folder and the restore replaces the database file. In the browser stand the
 * port works with a demo set of copies: nothing is written to the disk and
 * the screen says so.
 */
import { invoke } from '@tauri-apps/api/core';
import type { Result } from '../application/contracts';
import { err, ok } from '../application/contracts';
import { normalizeNativeError } from '../application/tauriAdapter';
import type {
  BackupCopy,
  BackupValidity,
  MaintenanceResult,
  MaintenanceStatus,
  VerifyResult,
} from '../application/maintenance';
import { dailyCopyName, manualCopyName } from '../application/maintenance';
import { isTauriRuntime } from './runtime';

export interface BackupEntryDto {
  name: string;
  kind: string;
  size: number;
  path: string;
  owned?: boolean;
  /** The state of the usability of the copy: valid, invalid or unknown (F02). */
  validity?: BackupValidity;
  /** The reason why the copy cannot be restored (F02). */
  reason?: string;
}

export interface BackupStatusDto {
  folder: string;
  keep: number;
  datasetId?: string;
  copies: BackupEntryDto[];
  missed: boolean;
  encrypted: boolean;
}

export interface MaintenanceResultDto {
  ok: boolean;
  message: string;
  copies: BackupEntryDto[];
  generationId: string;
}

export interface VerifyResultDto {
  ok: boolean;
  message: string;
  fingerprint?: string;
  path?: string;
}

/** The port of the maintenance: the screen works with this interface only. */
export interface MaintenancePort {
  /** Whether the copies are written to the disk of the machine. */
  readonly real: boolean;
  status(folder: string | null, keep: number, today: string, days?: string[]): Promise<Result<MaintenanceStatus>>;
  run(
    folder: string | null,
    keep: number,
    day: string,
    manual: boolean,
    stamp: string,
  ): Promise<Result<MaintenanceResult>>;
  verify(source: string): Promise<Result<VerifyResult>>;
  /**
   * Restores the database from the copy. The fingerprint of the checked
   * version is mandatory: the restore confirms the exact version of the file
   * that the user has confirmed (F04).
   */
  restore(
    folder: string | null,
    source: string,
    expectedFingerprint: string,
  ): Promise<Result<MaintenanceResult>>;
  chooseFolder(): Promise<Result<string | null>>;
}

function toCopy(entry: BackupEntryDto): BackupCopy {
  return {
    name: entry.name,
    kind: (entry.kind as BackupCopy['kind']) ?? 'daily',
    size: entry.size,
    path: entry.path,
    owned: entry.owned,
    ...(entry.validity ? { validity: entry.validity } : {}),
    ...(entry.reason ? { reason: entry.reason } : {}),
  };
}

/** The port of the desktop application. */
export function nativeMaintenancePort(): MaintenancePort {
  return {
    real: true,
    async status(folder, keep, today, days) {
      try {
        const dto = await invoke<BackupStatusDto>('backup_status', { folder, keep, today, days });
        return ok({
          folder: dto.folder,
          keep: dto.keep,
          datasetId: dto.datasetId,
          copies: dto.copies.map(toCopy),
          missed: dto.missed,
          encrypted: dto.encrypted,
        });
      } catch (e) {
        return { ok: false, error: normalizeNativeError(e) };
      }
    },
    async run(folder, keep, day, manual, stamp) {
      try {
        const dto = await invoke<MaintenanceResultDto>('run_backup', {
          folder,
          keep,
          today: day,
          manual,
          stamp,
        });
        return ok({
          ok: dto.ok,
          message: dto.message,
          copies: dto.copies.map(toCopy),
          generationId: dto.generationId,
        });
      } catch (e) {
        return { ok: false, error: normalizeNativeError(e) };
      }
    },
    async verify(source) {
      try {
        const dto = await invoke<VerifyResultDto>('verify_backup', { source });
        return ok({
          ok: dto.ok,
          message: dto.message,
          ...(dto.fingerprint ? { fingerprint: dto.fingerprint } : {}),
          ...(dto.path ? { path: dto.path } : {}),
        });
      } catch (e) {
        return { ok: false, error: normalizeNativeError(e) };
      }
    },
    async restore(folder, source, expectedFingerprint) {
      try {
        const dto = await invoke<MaintenanceResultDto>('restore_backup', {
          folder,
          source,
          expectedFingerprint,
        });
        return ok({
          ok: dto.ok,
          message: dto.message,
          copies: dto.copies.map(toCopy),
          generationId: dto.generationId,
        });
      } catch (e) {
        return { ok: false, error: normalizeNativeError(e) };
      }
    },
    async chooseFolder() {
      try {
        const path = await invoke<string | null>('choose_backup_folder');
        return ok(path ?? null);
      } catch (e) {
        return { ok: false, error: normalizeNativeError(e) };
      }
    },
  };
}

const DEMO_KEY = 'traceteam.demo.backups';

/** The demo copies of the stand: they are not written to the disk. */
function demoCopies(today: string): BackupCopy[] {
  const day = (offset: number) => {
    const date = new Date(`${today}T00:00:00Z`);
    date.setUTCDate(date.getUTCDate() - offset);
    return date.toISOString().slice(0, 10);
  };
  const copies: BackupCopy[] = [];
  // The last seven days without a gap: the stand shows no missed copy.
  for (const offset of [0, 1, 2, 3, 4, 5, 6]) {
    const name = dailyCopyName(day(offset));
    copies.push({
      name,
      kind: 'daily',
      size: 512 * 1024,
      path: `/Демо/копии/${name}`,
      validity: 'valid',
    });
  }
  const manual = manualCopyName(`${day(0)}T09-15-00`);
  copies.push({
    name: manual,
    kind: 'manual',
    size: 512 * 1024,
    path: `/Демо/копии/${manual}`,
    validity: 'valid',
  });
  return copies;
}

/**
 * The port of the browser stand: the copies are kept in the local storage of
 * the browser and the restore does not touch any file.
 */
export function demoMaintenancePort(today: string): MaintenancePort {
  const read = (): BackupCopy[] => {
    try {
      const raw = localStorage.getItem(DEMO_KEY);
      if (!raw) return demoCopies(today);
      const parsed = JSON.parse(raw) as BackupCopy[];
      return Array.isArray(parsed) ? parsed : demoCopies(today);
    } catch {
      return demoCopies(today);
    }
  };
  const write = (copies: BackupCopy[]) => {
    try {
      localStorage.setItem(DEMO_KEY, JSON.stringify(copies));
    } catch {
      // The demo copies are not saved: the screen keeps working anyway.
    }
  };
  const result = (copies: BackupCopy[], message: string): Result<MaintenanceResult> =>
    ok({
      ok: true,
      message,
      copies,
      generationId: 'demo-generation',
    });
  return {
    real: false,
    async status(folder, keep) {
      const copies = read();
      const todayCopy = copies.find((copy) => copy.name === dailyCopyName(today));
      return ok({
        folder: folder ?? '/Демо/копии',
        keep,
        datasetId: 'demo-dataset',
        copies,
        missed: !todayCopy,
        encrypted: false,
      });
    },
    async run(folder, keep, day, manual, stamp) {
      const copies = read();
      const base = manual ? manualCopyName(stamp) : dailyCopyName(day);
      let name = base;
      if (manual) {
        let index = 2;
        while (copies.some((item) => item.name === name)) {
          name = `${base.slice(0, -3)}-${index}.db`;
          index += 1;
        }
      }
      const copy: BackupCopy = {
        name,
        kind: manual ? 'manual' : 'daily',
        size: 512 * 1024,
        path: `${folder ?? '/Демо/копии'}/${name}`,
      };
      const next = [copy, ...copies.filter((item) => item.name !== name)].sort((a, b) =>
        b.name.localeCompare(a.name),
      );
      const daily = next.filter((item) => item.kind === 'daily');
      if (!manual && daily.length > keep) {
        const outdated = new Set(
          daily
            .slice()
            .sort((a, b) => a.name.localeCompare(b.name))
            .slice(0, daily.length - keep)
            .map((item) => item.name),
        );
        const trimmed = next.filter((item) => !outdated.has(item.name));
        write(trimmed);
        return result(trimmed, `Копия создана: ${name}`);
      }
      write(next);
      return result(next, `Копия создана: ${name}`);
    },
    async verify(source) {
      const copies = read();
      const found = copies.find((copy) => copy.path === source || copy.name === source);
      if (!found) {
        return ok({ ok: false, message: 'Файл копии не найден' });
      }
      return ok({
        ok: true,
        message: 'Копия проверена: целостность и версия схемы в порядке',
        fingerprint: `demo:${found.path}:${found.size}`,
        path: found.path,
      });
    },
    async restore(folder, source, expectedFingerprint) {
      const copies = read();
      const found = copies.find((copy) => copy.path === source || copy.name === source);
      if (!found) {
        return err({
          code: 'RESTORE_FAILED',
          message: 'Файл копии не найден',
          retryable: false,
        });
      }
      // The checked version of the file is confirmed: a copy that was not
      // checked cannot be restored (F04).
      if (!expectedFingerprint) {
        return err({
          code: 'RESTORE_NOT_VERIFIED',
          message: 'Копия не была проверена: сначала проверьте копию и подтвердите восстановление',
          retryable: false,
        });
      }
      if (expectedFingerprint !== `demo:${found.path}:${found.size}`) {
        return err({
          code: 'SOURCE_CHANGED',
          message: 'Копия изменилась после проверки. Проверьте и подтвердите восстановление снова',
          retryable: false,
        });
      }
      return result(copies, `База восстановлена из копии ${found.name} (папка ${folder ?? '/Демо/копии'})`);
    },
    async chooseFolder() {
      return ok(null);
    },
  };
}

/** The port of the current runtime. */
export function maintenancePort(today: string): MaintenancePort {
  return isTauriRuntime() ? nativeMaintenancePort() : demoMaintenancePort(today);
}
