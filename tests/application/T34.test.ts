/**
 * T34 — the scheduler of the daily copies (review #05).
 *
 * The copies are made by the lifecycle of the application, not by the
 * settings screen: a fresh profile, a missed day and a failure are checked
 * here on an in-memory port. The real files are checked in R backup.
 */
import { describe, expect, it } from 'vitest';
import { err, ok } from '../../src/application/contracts';
import {
  BACKUP_SCHEDULER_KEY,
  backupStamp,
  copyDate,
  dailyCopyName,
  loadBackupSchedulerState,
  manualCopyName,
  nextScheduledBackup,
  pendingBackup,
  rotationCount,
  rotationPlan,
  runScheduledBackup,
  type BackupCopy,
  type BackupRunnerPort,
  type BackupSchedulerState,
} from '../../src/application/maintenance';

const TODAY = '2026-12-10';

function copy(name: string, kind: BackupCopy['kind'] = 'daily'): BackupCopy {
  return { name, kind, size: 1024 * 1024, path: `/копии/${name}` };
}

function memoryStorage(): Storage {
  const values = new Map<string, string>();
  return {
    getItem: (key) => (values.has(key) ? (values.get(key) as string) : null),
    setItem: (key, value) => {
      values.set(key, String(value));
    },
    removeItem: (key) => {
      values.delete(key);
    },
    clear: () => values.clear(),
    key: (index) => Array.from(values.keys())[index] ?? null,
    get length() {
      return values.size;
    },
  } as Storage;
}

const EMPTY_STATE: BackupSchedulerState = {
  lastRunDay: null,
  lastError: null,
  lastErrorDay: null,
  lastMessage: null,
};

function harness(initialCopies: BackupCopy[]) {
  let copies = initialCopies.slice();
  const hooks = { failStatus: false, failRun: false, statusCalls: 0, runCalls: 0 };
  const runs: Array<{ day: string; manual: boolean; stamp: string; keep: number }> = [];
  const port: BackupRunnerPort = {
    async status(_folder, keep, today) {
      hooks.statusCalls += 1;
      if (hooks.failStatus) {
        return err({ code: 'BACKUP_FOLDER_UNAVAILABLE', message: 'Папка резервных копий недоступна', retryable: false });
      }
      return ok({
        folder: '/копии',
        keep,
        copies: copies.slice(),
        missed: !copies.some((item) => item.name === dailyCopyName(today)),
        encrypted: false,
      });
    },
    async run(_folder, keep, day, manual, stamp) {
      hooks.runCalls += 1;
      runs.push({ day, manual, stamp, keep });
      if (hooks.failRun) {
        return err({ code: 'BACKUP_FAILED', message: 'Не удалось создать копию', retryable: false });
      }
      const name = manual ? manualCopyName(stamp) : dailyCopyName(day);
      copies = [copy(name, manual ? 'manual' : 'daily'), ...copies.filter((item) => item.name !== name)];
      return ok({ ok: true, message: `Копия создана: ${name}`, copies: copies.slice(), generationId: 'g' });
    },
  };
  return { port, copies: () => copies, hooks, runs };
}

describe('T34 review the scheduler rules', () => {
  it('T34 review the next copy is one catch-up copy then the daily copy on the next day', () => {
    const copies = [copy(dailyCopyName('2026-12-07')), copy(dailyCopyName('2026-12-06'))];
    // The application was closed for several days: one catch-up copy of the
    // previous day, not one copy for every missed day.
    expect(nextScheduledBackup(copies, TODAY, EMPTY_STATE)).toEqual({
      day: '2026-12-09',
      catchUp: true,
    });
    // The catch-up copy was made today: the next run on the same day is a no-op.
    const afterCatchUp: BackupSchedulerState = {
      lastRunDay: TODAY,
      lastError: null,
      lastErrorDay: null,
      lastMessage: 'Создана догоняющая копия',
    };
    const withCatchUp = [copy(dailyCopyName('2026-12-09')), ...copies];
    expect(nextScheduledBackup(withCatchUp, TODAY, afterCatchUp)).toBeNull();
    // The next day the daily copy goes by the schedule.
    expect(nextScheduledBackup(withCatchUp, '2026-12-11', afterCatchUp)).toEqual({
      day: '2026-12-11',
      catchUp: false,
    });
  });

  it('T34 review the copy of the day is not made twice and manual copies do not close the day', () => {
    const daily = [copy(dailyCopyName(TODAY)), copy(dailyCopyName('2026-12-09'))];
    expect(nextScheduledBackup(daily, TODAY, EMPTY_STATE)).toBeNull();
    const manualOnly = [copy(manualCopyName('2026-12-10T09-00-00'), 'manual')];
    expect(nextScheduledBackup(manualOnly, TODAY, EMPTY_STATE)).toEqual({
      day: '2026-12-09',
      catchUp: true,
    });
  });

  it('T34 review a missed day after a successful run makes one catch-up copy', () => {
    // The application ran on 2026-12-09, then was closed for three days.
    const state: BackupSchedulerState = {
      lastRunDay: '2026-12-09',
      lastError: null,
      lastErrorDay: null,
      lastMessage: 'Создана дневная копия за 2026-12-09',
    };
    const copies = [copy(dailyCopyName('2026-12-08')), copy(dailyCopyName('2026-12-09'))];
    expect(nextScheduledBackup(copies, '2026-12-12', state)).toEqual({
      day: '2026-12-11',
      catchUp: true,
    });
  });
});

describe('T34 review the scheduled run', () => {
  it('T34 review a fresh profile gets a copy without the settings screen and not twice', async () => {
    const storage = memoryStorage();
    const { port, copies, hooks } = harness([
      copy(dailyCopyName('2026-12-07')),
      copy(dailyCopyName('2026-12-06')),
    ]);
    const first = await runScheduledBackup(port, {
      folder: null,
      keep: 30,
      today: TODAY,
      schedule: 'daily',
      storage,
    });
    expect(first.status).toBe('created');
    expect(first.day).toBe('2026-12-09');
    expect(first.catchUp).toBe(true);
    expect(first.message).toContain('догоняющая копия');
    expect(hooks.runCalls).toBe(1);
    expect(copies()).toHaveLength(3);
    expect(first.state.lastRunDay).toBe(TODAY);
    expect(loadBackupSchedulerState(storage).lastRunDay).toBe(TODAY);

    // The same day, including a restart, makes no second copy.
    const second = await runScheduledBackup(port, {
      folder: null,
      keep: 30,
      today: TODAY,
      schedule: 'daily',
      storage,
    });
    expect(second.status).toBe('skipped');
    expect(hooks.runCalls).toBe(1);
    expect(copies()).toHaveLength(3);
  });

  it('T34 review the next day follows the schedule with one daily copy', async () => {
    const storage = memoryStorage();
    const { port, runs, copies } = harness([copy(dailyCopyName('2026-12-09'))]);
    storage.setItem(
      BACKUP_SCHEDULER_KEY,
      JSON.stringify({ lastRunDay: '2026-12-10', lastError: null, lastErrorDay: null, lastMessage: 'ok' }),
    );
    const result = await runScheduledBackup(port, {
      folder: null,
      keep: 30,
      today: '2026-12-11',
      schedule: 'daily',
      storage,
    });
    expect(result.status).toBe('created');
    expect(result.day).toBe('2026-12-11');
    expect(result.catchUp).toBe(false);
    expect(result.message).toContain('дневная копия');
    expect(runs).toHaveLength(1);
    expect(runs[0].manual).toBe(false);
    expect(runs[0].keep).toBe(30);
    expect(copies().some((item) => item.name === dailyCopyName('2026-12-11'))).toBe(true);
  });

  it('T34 review a failed copy is reported and retried after the access returns', async () => {
    const storage = memoryStorage();
    const { port, copies, hooks } = harness([
      copy(dailyCopyName('2026-12-07')),
      copy(dailyCopyName('2026-12-06')),
    ]);
    // The network folder is disconnected on the first attempt.
    hooks.failRun = true;
    const failed = await runScheduledBackup(port, {
      folder: '/сеть/копии',
      keep: 30,
      today: TODAY,
      schedule: 'daily',
      storage,
    });
    expect(failed.status).toBe('failed');
    expect(failed.error).toBe('Не удалось создать копию');
    // The failure is kept for the screen and is not remembered as a run.
    const stateAfterFailure = loadBackupSchedulerState(storage);
    expect(stateAfterFailure.lastRunDay).toBeNull();
    expect(stateAfterFailure.lastError).toBe('Не удалось создать копию');
    expect(stateAfterFailure.lastErrorDay).toBe(TODAY);
    expect(copies()).toHaveLength(2);

    // The same day after the access returns the copy is made without waiting
    // for the next day: the failed run did not set lastRunDay.
    hooks.failRun = false;
    const retry = await runScheduledBackup(port, {
      folder: '/сеть/копии',
      keep: 30,
      today: TODAY,
      schedule: 'daily',
      storage,
    });
    expect(retry.status).toBe('created');
    expect(hooks.runCalls).toBe(2);
    expect(copies()).toHaveLength(3);
    const stateAfterSuccess = loadBackupSchedulerState(storage);
    expect(stateAfterSuccess.lastRunDay).toBe(TODAY);
    expect(stateAfterSuccess.lastError).toBeNull();
    expect(stateAfterSuccess.lastErrorDay).toBeNull();
  });

  it('T34 review an unavailable folder is reported without rotation and retried', async () => {
    const storage = memoryStorage();
    const { port, copies, hooks } = harness([copy(dailyCopyName('2026-12-09'))]);
    hooks.failStatus = true;
    const failed = await runScheduledBackup(port, {
      folder: '/сеть/копии',
      keep: 30,
      today: TODAY,
      schedule: 'daily',
      storage,
    });
    expect(failed.status).toBe('failed');
    expect(failed.error).toContain('Папка резервных копий недоступна');
    expect(hooks.runCalls).toBe(0);
    expect(copies()).toHaveLength(1);
    expect(loadBackupSchedulerState(storage).lastErrorDay).toBe(TODAY);

    hooks.failStatus = false;
    const retry = await runScheduledBackup(port, {
      folder: '/сеть/копии',
      keep: 30,
      today: TODAY,
      schedule: 'daily',
      storage,
    });
    expect(retry.status).toBe('created');
    expect(hooks.runCalls).toBe(1);
  });

  it('T34 review a corrupted scheduler state is ignored safely', () => {
    const storage = memoryStorage();
    storage.setItem(BACKUP_SCHEDULER_KEY, 'not json');
    expect(loadBackupSchedulerState(storage)).toEqual(EMPTY_STATE);
  });

  it('T34 review the stamp of a copy uses the local day and local time', () => {
    const moment = new Date(2026, 11, 9, 9, 5, 7);
    expect(backupStamp('2026-12-09', moment)).toBe('2026-12-09T09-05-07');
  });
});

describe('R01 / R03 copies of the dataset', () => {
  it('R01 rotation ignores foreign and empty daily files and shows only own copies', () => {
    const copies: BackupCopy[] = [
      { ...copy(dailyCopyName('2026-12-01')), owned: false },
      { ...copy(dailyCopyName('2026-12-02')), size: 0 },
      copy(dailyCopyName('2026-12-03')),
      copy(dailyCopyName('2026-12-04')),
    ];
    expect(rotationCount(copies, 1)).toBe(1);
    expect(rotationPlan(copies, 1).map((item) => item.name)).toEqual([
      'traceteam-2026-12-03.db',
    ]);
    // A foreign or empty file with the name of the day is not a confirmed copy.
    expect(pendingBackup([{ ...copy(dailyCopyName(TODAY)), owned: false }], TODAY)).toEqual({
      day: '2026-12-09',
      catchUp: true,
    });
    expect(pendingBackup([{ ...copy(dailyCopyName(TODAY)), size: 0 }], TODAY)).toEqual({
      day: '2026-12-09',
      catchUp: true,
    });
  });

  it('R03 readable dates of old and new unique copy names are preserved', () => {
    expect(copyDate('traceteam-manual-2026-12-25-pre-update.db')).toBe('2026-12-25');
    expect(copyDate('traceteam-manual-2026-12-25-pre-update-2.db')).toBe('2026-12-25');
    expect(copyDate('traceteam-manual-2026-12-25T10-00-00.db')).toBe('2026-12-25 10:00');
    expect(copyDate('traceteam-manual-2026-12-25T10-00-00-2.db')).toBe('2026-12-25 10:00');
  });
});

describe('R04 scheduler bound to folder, dataset and actual file', () => {
  function folderHarness() {
    const folders: Record<string, BackupCopy[]> = { '/A': [], '/B': [] };
    const hooks = { statusCalls: 0, runCalls: 0, corruptResult: false, wrongPath: false };
    const dataset = { id: 'dataset-1', folder: '/A' };
    const port: BackupRunnerPort = {
      async status(folder) {
        hooks.statusCalls += 1;
        const key = folder ?? dataset.folder;
        return ok({
          folder: key,
          keep: 30,
          datasetId: dataset.id,
          copies: (folders[key] ?? []).slice(),
          missed: false,
          encrypted: false,
        });
      },
      async run(folder, _keep, day) {
        hooks.runCalls += 1;
        const key = folder ?? dataset.folder;
        const name = dailyCopyName(day);
        const path = hooks.wrongPath ? `/other/${name}` : `${key}/${name}`;
        const created: BackupCopy = { name, kind: 'daily', size: 2048, path, owned: true };
        if (!hooks.corruptResult) {
          folders[key] = [created, ...(folders[key] ?? []).filter((item) => item.name !== name)];
        }
        return ok({
          ok: true,
          message: `Копия создана: ${name}`,
          copies: hooks.corruptResult ? [] : (folders[key] ?? []).slice(),
          generationId: 'g',
        });
      },
    };
    return { port, folders, hooks, dataset };
  }

  it('R04 a new folder gets its copy on the same day and keeps the old folder unchanged', async () => {
    const storage = memoryStorage();
    const { port, folders, hooks } = folderHarness();
    const first = await runScheduledBackup(port, {
      folder: '/A',
      keep: 30,
      today: TODAY,
      schedule: 'daily',
      storage,
    });
    expect(first.status).toBe('created');
    expect(folders['/A']).toHaveLength(1);
    const second = await runScheduledBackup(port, {
      folder: '/B',
      keep: 30,
      today: TODAY,
      schedule: 'daily',
      storage,
    });
    expect(second.status).toBe('created');
    expect(second.day).toBe('2026-12-09');
    expect(second.catchUp).toBe(true);
    expect(folders['/B']).toHaveLength(1);
    expect(hooks.runCalls).toBe(2);
    const state = loadBackupSchedulerState(storage);
    expect(state.lastFolder).toBe('/B');
    expect(state.lastCopyName).toBe(dailyCopyName('2026-12-09'));
    expect(state.lastCopyDay).toBe('2026-12-09');
    expect(state.lastCatchUp).toBe(true);
    // A repeated event in B does not make a second copy and the deleted file is restored.
    const third = await runScheduledBackup(port, {
      folder: '/B',
      keep: 30,
      today: TODAY,
      schedule: 'daily',
      storage,
    });
    expect(third.status).toBe('skipped');
    expect(hooks.runCalls).toBe(2);
    folders['/B'] = [];
    const restored = await runScheduledBackup(port, {
      folder: '/B',
      keep: 30,
      today: TODAY,
      schedule: 'daily',
      storage,
    });
    expect(restored.status).toBe('created');
    expect(hooks.runCalls).toBe(3);
    expect(folders['/B']).toHaveLength(1);
  });

  it('R04 a changed dataset is a new set and a missing native result is not success', async () => {
    const storage = memoryStorage();
    const { port, folders, hooks, dataset } = folderHarness();
    const first = await runScheduledBackup(port, {
      folder: '/A',
      keep: 30,
      today: TODAY,
      schedule: 'daily',
      storage,
    });
    expect(first.status).toBe('created');
    expect(loadBackupSchedulerState(storage).lastDatasetId).toBe('dataset-1');
    dataset.id = 'dataset-2';
    folders['/A'] = [];
    const second = await runScheduledBackup(port, {
      folder: '/A',
      keep: 30,
      today: TODAY,
      schedule: 'daily',
      storage,
    });
    expect(second.status).toBe('created');
    expect(loadBackupSchedulerState(storage).lastDatasetId).toBe('dataset-2');

    // The native write reports success but the copy is not in the returned list.
    folders['/A'] = [];
    hooks.corruptResult = true;
    const storage2 = memoryStorage();
    const failed = await runScheduledBackup(port, {
      folder: '/B',
      keep: 30,
      today: TODAY,
      schedule: 'daily',
      storage: storage2,
    });
    expect(failed.status).toBe('failed');
    expect(failed.error).toContain('не подтверждена');
    expect(loadBackupSchedulerState(storage2).lastRunDay).toBeNull();
    // A copy reported outside the resolved folder is not confirmed either.
    hooks.corruptResult = false;
    hooks.wrongPath = true;
    const wrong = await runScheduledBackup(port, {
      folder: '/B',
      keep: 30,
      today: TODAY,
      schedule: 'daily',
      storage: storage2,
    });
    expect(wrong.status).toBe('failed');
    expect(loadBackupSchedulerState(storage2).lastRunDay).toBeNull();
    // After the native side works again the same day is retried.
    hooks.wrongPath = false;
    folders['/B'] = [];
    const retry = await runScheduledBackup(port, {
      folder: '/B',
      keep: 30,
      today: TODAY,
      schedule: 'daily',
      storage: storage2,
    });
    expect(retry.status).toBe('created');
    expect(loadBackupSchedulerState(storage2).lastRunDay).toBe(TODAY);
  });

  it('R04 parallel focus and timer events make one copy only', async () => {
    const storage = memoryStorage();
    const { port, folders, hooks } = folderHarness();
    const slow: BackupRunnerPort = {
      ...port,
      async status(folder, keep, today) {
        await new Promise((resolve) => setTimeout(resolve, 5));
        return port.status(folder, keep, today);
      },
    };
    const results = await Promise.all([
      runScheduledBackup(slow, { folder: '/A', keep: 30, today: TODAY, schedule: 'daily', storage }),
      runScheduledBackup(slow, { folder: '/A', keep: 30, today: TODAY, schedule: 'daily', storage }),
    ]);
    expect(hooks.runCalls).toBe(1);
    expect(results.filter((item) => item.status === 'created')).toHaveLength(1);
    expect(results.filter((item) => item.status === 'skipped')).toHaveLength(1);
    expect(folders['/A']).toHaveLength(1);
  });
});
