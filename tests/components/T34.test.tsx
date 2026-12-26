/**
 * T34 — the copies of the database: the rules of the screen and the screen
 * itself.
 */
import { describe, expect, it } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import {
  backupKindLabel,
  copyDate,
  dailyCopyName,
  formatSize,
  manualCopyName,
  missedDays,
  pendingBackup,
  restoreWarning,
  rotationCount,
  rotationPlan,
  type BackupCopy,
} from '../../src/application/maintenance';
import { Backup } from '../../src/features/settings/Backup';
import { err, ok } from '../../src/application/contracts';
import { defaultPreferences } from '../../src/platform/preferences';
import type { MaintenancePort } from '../../src/platform/maintenance';

const TODAY = '2026-12-09';

function copy(name: string, kind: BackupCopy['kind'] = 'daily'): BackupCopy {
  return { name, kind, size: 1024 * 1024, path: `/копии/${name}` };
}

describe('T34 the copy that is due', () => {
  it('T34 the copy of the day is made once a day', () => {
    const copies = [copy(dailyCopyName(TODAY))];
    expect(pendingBackup(copies, TODAY)).toBeNull();
  });

  it('T34 the copy of the day is due when it is missing', () => {
    const copies = [copy(dailyCopyName('2026-12-08'))];
    expect(pendingBackup(copies, TODAY)).toEqual({ day: TODAY, catchUp: false });
  });

  it('T34 a missed run is made up by one catch-up copy', () => {
    // The application was not opened on the previous day.
    const copies = [copy(dailyCopyName('2026-12-07'))];
    expect(pendingBackup(copies, TODAY)).toEqual({ day: '2026-12-08', catchUp: true });
  });

  it('T34 the manual copies do not close the gap of the daily ones', () => {
    const copies = [copy(manualCopyName('2026-12-09T10-00-00'), 'manual')];
    expect(pendingBackup(copies, TODAY)).toEqual({ day: '2026-12-08', catchUp: true });
  });

  it('T34 the missed days are counted', () => {
    const copies = [copy(dailyCopyName('2026-12-09')), copy(dailyCopyName('2026-12-08'))];
    const missed = missedDays(copies, TODAY, 3);
    expect(missed).toContain('2026-12-07');
    expect(missed).not.toContain('2026-12-08');
  });
});

describe('T34 the rotation of the daily copies', () => {
  it('T34 only the daily copies are counted', () => {
    const copies = [
      copy(dailyCopyName('2026-12-01')),
      copy(dailyCopyName('2026-12-02')),
      copy(dailyCopyName('2026-12-03')),
      copy(manualCopyName('2026-12-02T09-00-00'), 'manual'),
    ];
    expect(rotationCount(copies, 2)).toBe(1);
    expect(rotationPlan(copies, 2).map((item) => item.name)).toEqual([
      'traceteam-2026-12-01.db',
    ]);
  });

  it('T34 the manual copies are never removed by the rotation', () => {
    const copies = [
      copy(dailyCopyName('2026-12-01')),
      copy(dailyCopyName('2026-12-02')),
      copy(manualCopyName('2026-12-01T09-00-00'), 'manual'),
    ];
    expect(rotationPlan(copies, 1).map((item) => item.kind)).toEqual(['daily']);
  });
});

describe('T34 the texts of the screen', () => {
  it('T34 the size and the date of a copy are readable', () => {
    expect(formatSize(0)).toBe('0 КБ');
    expect(formatSize(2048)).toBe('2 КБ');
    expect(formatSize(3 * 1024 * 1024)).toBe('3.0 МБ');
    expect(copyDate('traceteam-2026-12-09.db')).toBe('2026-12-09');
    expect(copyDate('traceteam-manual-2026-12-09T10-30-00.db')).toBe('2026-12-09 10:30');
    expect(backupKindLabel('manual')).toBe('Ручная');
  });

  it('T34 the warning names the copy and the loss of the changes', () => {
    const warning = restoreWarning(copy(dailyCopyName('2026-12-09')));
    expect(warning).toContain('2026-12-09');
    expect(warning).toContain('страховочной копией');
    expect(warning).toContain('синхронизация');
  });
});

describe('T34 the screen of the copies', () => {
  function portWith(copies: BackupCopy[]): MaintenancePort {
    return {
      real: false,
      async status() {
        return { ok: true, value: { folder: '/копии', keep: 30, copies, missed: false, encrypted: false } };
      },
      async run(_folder, _keep, day, manual, stamp) {
        const name = manual ? manualCopyName(stamp) : dailyCopyName(day);
        const next = [copy(name, manual ? 'manual' : 'daily'), ...copies];
        return { ok: true, value: { ok: true, message: `Копия создана: ${name}`, copies: next, generationId: 'g' } };
      },
      async verify(source) {
        return {
          ok: true,
          value: {
            ok: true,
            message: 'Копия проверена: целостность и версия схемы в порядке',
            fingerprint: `demo:${source}`,
            path: source,
          },
        };
      },
      async restore(_folder, _source, expectedFingerprint) {
        return {
          ok: true,
          value: {
            ok: true,
            message: 'База восстановлена',
            copies,
            generationId: 'g',
            ...(expectedFingerprint ? {} : {}),
          },
        };
      },
      async chooseFolder() {
        return { ok: true, value: null };
      },
    };
  }

  it('T34 the copies are shown and the restore needs a confirmation', async () => {
    const copies = [copy(dailyCopyName('2026-12-09'))];
    render(
      <Backup
        prefs={defaultPreferences()}
        onChanged={() => {}}
        today={TODAY}
        port={portWith(copies)}
      />,
    );
    await waitFor(() => expect(screen.getByTestId('backup-list')).toBeInTheDocument());
    expect(screen.getByTestId('backup-copy-traceteam-2026-12-09.db')).toBeInTheDocument();

    // The restore asks for the confirmation of the source.
    fireEvent.click(screen.getByTestId('backup-restore-traceteam-2026-12-09.db'));
    expect(screen.getByTestId('backup-confirm')).toBeInTheDocument();
    expect(screen.getByTestId('backup-confirm-text').textContent).toContain('2026-12-09');
    // The copy is checked before the consent: the restore is not possible
    // without the checked version of the file (F04).
    await waitFor(() =>
      expect(screen.getByTestId('backup-verified-traceteam-2026-12-09.db')).toBeInTheDocument(),
    );
    expect(screen.getByTestId('backup-restore-confirm')).toBeDisabled();

    fireEvent.click(screen.getByTestId('backup-confirm-check'));
    expect(screen.getByTestId('backup-restore-confirm')).not.toBeDisabled();
  });

  it('T34 the cancellation of the restore changes nothing', async () => {
    const copies = [copy(dailyCopyName('2026-12-09'))];
    render(
      <Backup
        prefs={defaultPreferences()}
        onChanged={() => {}}
        today={TODAY}
        port={portWith(copies)}
      />,
    );
    await waitFor(() => expect(screen.getByTestId('backup-list')).toBeInTheDocument());
    fireEvent.click(screen.getByTestId('backup-restore-traceteam-2026-12-09.db'));
    fireEvent.click(screen.getByTestId('backup-restore-cancel'));
    expect(screen.queryByTestId('backup-confirm')).not.toBeInTheDocument();
  });

  it('T34 the copies of the application are not encrypted', async () => {
    render(
      <Backup
        prefs={defaultPreferences()}
        onChanged={() => {}}
        today={TODAY}
        port={portWith([])}
      />,
    );
    await waitFor(() => expect(screen.getByTestId('backup-encryption')).toBeInTheDocument());
    expect(screen.getByTestId('backup-encryption').textContent).toContain('не зашифрованы');
  });

  it('T34 review restore runs the maintenance hooks around the restore', async () => {
    const copies = [copy(dailyCopyName(TODAY))];
    const events: string[] = [];
    const base = portWith(copies);
    const port: MaintenancePort = {
      ...base,
      async restore(folder, source, expectedFingerprint) {
        events.push('restore');
        return base.restore(folder, source, expectedFingerprint);
      },
    };
    render(
      <Backup
        prefs={defaultPreferences()}
        onChanged={() => {}}
        today={TODAY}
        port={port}
        onRestoreBegin={async () => {
          events.push('begin');
          return ok(undefined);
        }}
        onRestoreEnd={async () => {
          events.push('end');
          return ok(undefined);
        }}
      />,
    );
    await waitFor(() => expect(screen.getByTestId('backup-list')).toBeInTheDocument());
    fireEvent.click(screen.getByTestId(`backup-restore-${dailyCopyName(TODAY)}`));
    await waitFor(() =>
      expect(screen.getByTestId(`backup-verified-${dailyCopyName(TODAY)}`)).toBeInTheDocument(),
    );
    fireEvent.click(screen.getByTestId('backup-confirm-check'));
    fireEvent.click(screen.getByTestId('backup-restore-confirm'));
    await waitFor(() => expect(screen.getByTestId('backup-notice')).toHaveTextContent('восстановлена'));
    expect(events).toEqual(['begin', 'restore', 'end']);
    expect(screen.queryByTestId('backup-confirm')).not.toBeInTheDocument();
  });

  it('T34 review unsaved changes block the restore and the reason is shown', async () => {
    const copies = [copy(dailyCopyName(TODAY))];
    let restoreCalled = 0;
    const base = portWith(copies);
    const port: MaintenancePort = {
      ...base,
      async restore(folder, source, expectedFingerprint) {
        restoreCalled += 1;
        return base.restore(folder, source, expectedFingerprint);
      },
    };
    render(
      <Backup
        prefs={defaultPreferences()}
        onChanged={() => {}}
        today={TODAY}
        port={port}
        onRestoreBegin={async () => err({ code: 'DISK_FULL', message: 'Черновик не сохранён: нет места на диске', retryable: true })}
        onRestoreEnd={async () => ok(undefined)}
      />,
    );
    await waitFor(() => expect(screen.getByTestId('backup-list')).toBeInTheDocument());
    fireEvent.click(screen.getByTestId(`backup-restore-${dailyCopyName(TODAY)}`));
    await waitFor(() =>
      expect(screen.getByTestId(`backup-verified-${dailyCopyName(TODAY)}`)).toBeInTheDocument(),
    );
    fireEvent.click(screen.getByTestId('backup-confirm-check'));
    fireEvent.click(screen.getByTestId('backup-restore-confirm'));
    await waitFor(() => {
      expect(screen.getByTestId('backup-error')).toHaveTextContent('Черновик не сохранён');
    });
    expect(restoreCalled).toBe(0);
    // The confirmation stays open so the restore can be retried after the draft is saved.
    expect(screen.getByTestId('backup-confirm')).toBeInTheDocument();
  });
});

describe('R06 source of the restore is bound to folder and content version', () => {
  function folderPort(options: { delayedVerify?: boolean } = {}) {
    let folder = '/A';
    let version = 1;
    let releaseVerify: ((value: unknown) => void) | null = null;
    const calls = {
      restore: [] as Array<{ folder: string | null; source: string; expected?: string }>,
      verify: 0,
    };
    const name = dailyCopyName(TODAY);
    const makeCopy = (dir: string): BackupCopy => ({
      name,
      kind: 'daily',
      size: 1024,
      path: `${dir}/${name}`,
    });
    const port: MaintenancePort = {
      real: true,
      async status(folderArg) {
        folder = folderArg ?? '/A';
        return {
          ok: true,
          value: {
            folder,
            keep: 30,
            copies: [makeCopy(folder)],
            missed: false,
            encrypted: false,
          },
        };
      },
      async run() {
        return ok({
          ok: true,
          message: 'Копия создана',
          copies: [makeCopy(folder)],
          generationId: 'g',
        });
      },
      async verify(source) {
        calls.verify += 1;
        const fingerprint = `fp-${folder}-${version}`;
        if (options.delayedVerify && releaseVerify === null) {
          const value = ok({ ok: true, message: 'Копия проверена', fingerprint, path: source });
          return new Promise((resolve) => {
            releaseVerify = () => resolve(value);
          });
        }
        return ok({ ok: true, message: 'Копия проверена', fingerprint, path: source });
      },
      async restore(folderArg, source, expectedFingerprint) {
        calls.restore.push({ folder: folderArg, source, expected: expectedFingerprint });
        const actual = `fp-${folderArg ?? folder}-${version}`;
        if (expectedFingerprint !== undefined && expectedFingerprint !== actual) {
          return err({
            code: 'SOURCE_CHANGED',
            message: 'Копия изменилась после проверки',
            retryable: false,
          });
        }
        return ok({
          ok: true,
          message: 'База восстановлена',
          copies: [makeCopy(folder)],
          generationId: 'g',
        });
      },
      async chooseFolder() {
        return ok(null);
      },
    };
    return {
      port,
      calls,
      bumpVersion: () => {
        version += 1;
      },
      releaseVerify: () => releaseVerify?.(undefined),
    };
  }

  it('R06 changing the folder resets the choice, the confirmation and the check mark', async () => {
    const { port } = folderPort();
    const base = defaultPreferences();
    const { rerender } = render(
      <Backup
        prefs={{ ...base, backup: { ...base.backup, folder: '/A' } }}
        onChanged={() => {}}
        today={TODAY}
        port={port}
      />,
    );
    await waitFor(() => expect(screen.getByTestId('backup-list')).toBeInTheDocument());
    const name = dailyCopyName(TODAY);
    fireEvent.click(screen.getByTestId(`backup-verify-${name}`));
    await waitFor(() => expect(screen.getByTestId(`backup-verified-${name}`)).toBeInTheDocument());
    fireEvent.click(screen.getByTestId(`backup-restore-${name}`));
    expect(screen.getByTestId('backup-confirm-path').textContent).toContain(`/A/${name}`);
    // The copy is checked again for the new choice: the consent is only
    // possible for the checked version of the file (F04).
    await waitFor(() => expect(screen.getByTestId(`backup-verified-${name}`)).toBeInTheDocument());
    fireEvent.click(screen.getByTestId('backup-confirm-check'));
    expect(screen.getByTestId('backup-restore-confirm')).not.toBeDisabled();

    // The same file name exists in B, but the choice from A must not survive.
    rerender(
      <Backup
        prefs={{ ...base, backup: { ...base.backup, folder: '/B' } }}
        onChanged={() => {}}
        today={TODAY}
        port={port}
      />,
    );
    await waitFor(() =>
      expect(screen.getByTestId('backup-list')).toBeInTheDocument(),
    );
    expect(screen.queryByTestId('backup-confirm')).not.toBeInTheDocument();
    expect(screen.queryByTestId(`backup-verified-${name}`)).not.toBeInTheDocument();
    expect(screen.queryByTestId('backup-confirm-check')).not.toBeInTheDocument();
  });

  it('R06 a delayed answer from the previous folder does not mark the copy', async () => {
    const { port, releaseVerify } = folderPort({ delayedVerify: true });
    const base = defaultPreferences();
    const { rerender } = render(
      <Backup
        prefs={{ ...base, backup: { ...base.backup, folder: '/A' } }}
        onChanged={() => {}}
        today={TODAY}
        port={port}
      />,
    );
    await waitFor(() => expect(screen.getByTestId('backup-list')).toBeInTheDocument());
    const name = dailyCopyName(TODAY);
    fireEvent.click(screen.getByTestId(`backup-verify-${name}`));
    rerender(
      <Backup
        prefs={{ ...base, backup: { ...base.backup, folder: '/B' } }}
        onChanged={() => {}}
        today={TODAY}
        port={port}
      />,
    );
    await waitFor(() => expect(screen.getByTestId('backup-list')).toBeInTheDocument());
    releaseVerify();
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(screen.queryByTestId(`backup-verified-${name}`)).not.toBeInTheDocument();
    expect(screen.queryByTestId('backup-notice')).not.toBeInTheDocument();
  });

  it('G04 rechecking the same path revokes consent before the new result', async () => {
    const { port, calls, bumpVersion } = folderPort();
    render(<Backup prefs={defaultPreferences()} onChanged={() => {}} today={TODAY} port={port} />);
    const name = dailyCopyName(TODAY);
    fireEvent.click(await screen.findByTestId(`backup-restore-${name}`));
    await screen.findByTestId(`backup-verified-${name}`);
    fireEvent.click(screen.getByTestId('backup-confirm-check'));
    bumpVersion();
    fireEvent.click(screen.getByTestId(`backup-verify-${name}`));
    expect(screen.getByTestId('backup-confirm-check')).toBeDisabled();
    await screen.findByTestId(`backup-verified-${name}`);
    expect(screen.getByTestId('backup-confirm-check')).not.toBeChecked();
    expect(screen.getByTestId('backup-restore-confirm')).toBeDisabled();
    expect(calls.restore).toHaveLength(0);
  });

  it.each(['backup-create', 'backup-create-update'])('G07 rejects a stale %s result', async (action) => {
    const { port } = folderPort();
    const base = defaultPreferences();
    let release!: () => void;
    const pending = new Promise<void>(resolve => { release = resolve; });
    const run = port.run;
    port.run = async (...args) => {
      const result = await run(...args);
      await pending;
      return result;
    };
    const ui = (folder: string) => (
      <Backup prefs={{ ...base, backup: { ...base.backup, folder } }} onChanged={() => {}} today={TODAY} port={port} />
    );
    const { rerender } = render(ui('/A'));
    const name = dailyCopyName(TODAY);
    await screen.findByTestId(`backup-restore-${name}`);
    fireEvent.click(screen.getByTestId(action));
    expect(screen.getByTestId('backup-choose-folder')).toBeDisabled();
    rerender(ui('/B'));
    await screen.findByTestId(`backup-restore-${name}`);
    release();
    await waitFor(() => expect(screen.getByTestId(action)).toBeEnabled());
    fireEvent.click(screen.getByTestId(`backup-restore-${name}`));
    await screen.findByTestId(`backup-verified-${name}`);
    expect(screen.getByTestId('backup-confirm-path')).toHaveTextContent('/B/');
  });

  it('G10 an unreadable folder never reports success', async () => {
    const { port } = folderPort();
    port.status = async () => err({code:'FAILED', message:'Нет доступа'});
    render(<Backup prefs={defaultPreferences()} onChanged={() => {}} today={TODAY} port={port} />);
    await screen.findByTestId('backup-error');
    expect(screen.queryByTestId('backup-uptodate')).toBeNull();
  });

  it('G11 verification failure shows a retry and blocks consent', async () => {
    const { port } = folderPort();
    port.verify = async () => err({code:'FAILED', message:'Нет доступа'});
    render(<Backup prefs={defaultPreferences()} onChanged={() => {}} today={TODAY} port={port} />);
    fireEvent.click(await screen.findByTestId(`backup-restore-${dailyCopyName(TODAY)}`));
    await screen.findByText('Проверить снова');
    expect(screen.getByTestId('backup-confirm-state')).not.toHaveTextContent('проверяется');
    expect(screen.getByTestId('backup-confirm-check')).toBeDisabled();
  });

  it('R06 a file replaced after the check requires a new confirmation', async () => {
    const { port, calls, bumpVersion } = folderPort();
    const base = defaultPreferences();
    render(
      <Backup
        prefs={{ ...base, backup: { ...base.backup, folder: '/A' } }}
        onChanged={() => {}}
        today={TODAY}
        port={port}
      />,
    );
    await waitFor(() => expect(screen.getByTestId('backup-list')).toBeInTheDocument());
    const name = dailyCopyName(TODAY);
    fireEvent.click(screen.getByTestId(`backup-verify-${name}`));
    await waitFor(() => expect(screen.getByTestId(`backup-verified-${name}`)).toBeInTheDocument());
    fireEvent.click(screen.getByTestId(`backup-restore-${name}`));
    expect(screen.getByTestId('backup-confirm-path').textContent).toContain(`/A/${name}`);
    await waitFor(() => expect(screen.getByTestId(`backup-verified-${name}`)).toBeInTheDocument());
    fireEvent.click(screen.getByTestId('backup-confirm-check'));
    // The file at the same path is replaced after the check.
    bumpVersion();
    fireEvent.click(screen.getByTestId('backup-restore-confirm'));
    await waitFor(() =>
      expect(screen.getByTestId('backup-error')).toHaveTextContent('изменилась'),
    );
    expect(calls.restore[0].expected).toBe('fp-/A-1');
    // The old consent and check mark are gone: the user confirms it again.
    expect(screen.getByTestId('backup-confirm-check')).not.toBeChecked();
    expect(screen.getByTestId('backup-restore-confirm')).toBeDisabled();
    expect(screen.queryByTestId(`backup-verified-${name}`)).not.toBeInTheDocument();

    // A repeated verification captures the new version and the restore succeeds.
    fireEvent.click(screen.getByTestId(`backup-verify-${name}`));
    await waitFor(() => expect(screen.getByTestId(`backup-verified-${name}`)).toBeInTheDocument());
    fireEvent.click(screen.getByTestId('backup-confirm-check'));
    fireEvent.click(screen.getByTestId('backup-restore-confirm'));
    await waitFor(() =>
      expect(screen.getByTestId('backup-notice')).toHaveTextContent('восстановлена'),
    );
    expect(calls.restore[1].expected).toBe('fp-/A-2');
    expect(calls.restore[1].source).toBe(`/A/${name}`);
  });
});

/**
 * F03, F04, F16 — the copies of the review 60393c3: the folder of the copies,
 * the version of the file and the cancellation of the restore.
 */
describe('F03 the folder of the copies and the choice of the file', () => {
  function folderPort() {
    let folder = '/A';
    let statusError = false;
    const calls = { restore: [] as Array<{ folder: string | null; source: string; expected: string }> };
    const name = dailyCopyName(TODAY);
    const makeCopy = (dir: string): BackupCopy => ({
      name,
      kind: 'daily',
      size: 1024,
      path: `${dir}/${name}`,
    });
    const port: MaintenancePort = {
      real: true,
      async status(folderArg) {
        folder = folderArg ?? '/A';
        if (statusError) {
          return err({ code: 'BACKUP_FOLDER_UNAVAILABLE', message: 'Папка резервных копий недоступна', retryable: true });
        }
        return ok({
          folder,
          keep: 30,
          copies: [makeCopy(folder)],
          missed: false,
          encrypted: false,
        });
      },
      async run() {
        return ok({ ok: true, message: 'Копия создана', copies: [makeCopy(folder)], generationId: 'g' });
      },
      async verify(source) {
        return ok({ ok: true, message: 'Копия проверена', fingerprint: `fp:${source}`, path: source });
      },
      async restore(folderArg, source, expectedFingerprint) {
        calls.restore.push({ folder: folderArg, source, expected: expectedFingerprint });
        return ok({ ok: true, message: 'База восстановлена', copies: [makeCopy(folder)], generationId: 'g' });
      },
      async chooseFolder() {
        return ok(null);
      },
    };
    return {
      port,
      calls,
      failStatus: (value: boolean) => {
        statusError = value;
      },
    };
  }

  it('F03 the rows of the old folder are gone after the failure of the new one', async () => {
    const { port, failStatus } = folderPort();
    const base = defaultPreferences();
    const { rerender } = render(
      <Backup
        prefs={{ ...base, backup: { ...base.backup, folder: '/A' } }}
        onChanged={() => {}}
        today={TODAY}
        port={port}
      />,
    );
    await waitFor(() => expect(screen.getByTestId('backup-list')).toBeInTheDocument());
    expect(screen.getByTestId(`backup-copy-${dailyCopyName(TODAY)}`)).toBeInTheDocument();

    // The new folder is not available: the list of the old folder must not
    // stay on the screen (F03).
    failStatus(true);
    rerender(
      <Backup
        prefs={{ ...base, backup: { ...base.backup, folder: '/B' } }}
        onChanged={() => {}}
        today={TODAY}
        port={port}
      />,
    );
    await waitFor(() =>
      expect(screen.getByTestId('backup-error')).toHaveTextContent('Папка резервных копий недоступна'),
    );
    expect(screen.queryByTestId(`backup-copy-${dailyCopyName(TODAY)}`)).not.toBeInTheDocument();
    expect(screen.queryByTestId('backup-confirm')).not.toBeInTheDocument();
  });

  it('F03 the choice of the file of the old folder is not restored', async () => {
    const { port, calls } = folderPort();
    const base = defaultPreferences();
    const { rerender } = render(
      <Backup
        prefs={{ ...base, backup: { ...base.backup, folder: '/A' } }}
        onChanged={() => {}}
        today={TODAY}
        port={port}
      />,
    );
    await waitFor(() => expect(screen.getByTestId('backup-list')).toBeInTheDocument());
    const name = dailyCopyName(TODAY);
    fireEvent.click(screen.getByTestId(`backup-restore-${name}`));
    await waitFor(() => expect(screen.getByTestId(`backup-verified-${name}`)).toBeInTheDocument());

    rerender(
      <Backup
        prefs={{ ...base, backup: { ...base.backup, folder: '/B' } }}
        onChanged={() => {}}
        today={TODAY}
        port={port}
      />,
    );
    await waitFor(() => expect(screen.getByTestId('backup-list')).toBeInTheDocument());
    // The panel of the confirmation is gone and nothing was restored.
    expect(screen.queryByTestId('backup-confirm')).not.toBeInTheDocument();
    expect(calls.restore).toHaveLength(0);
  });
});

describe('F16 the cancellation of the restore', () => {
  function delayedPort() {
    const calls = { restore: 0 };
    let release: ((value: unknown) => void) | null = null;
    const name = dailyCopyName(TODAY);
    const copy: BackupCopy = { name, kind: 'daily', size: 1024, path: `/копии/${name}` };
    const port: MaintenancePort = {
      real: false,
      async status() {
        return ok({ folder: '/копии', keep: 30, copies: [copy], missed: false, encrypted: false });
      },
      async run() {
        return ok({ ok: true, message: 'Копия создана', copies: [copy], generationId: 'g' });
      },
      async verify(source) {
        return ok({ ok: true, message: 'Копия проверена', fingerprint: `fp:${source}`, path: source });
      },
      async restore() {
        calls.restore += 1;
        return new Promise((resolve) => {
          release = () =>
            resolve(ok({ ok: true, message: 'База восстановлена', copies: [copy], generationId: 'g' }));
        });
      },
      async chooseFolder() {
        return ok(null);
      },
    };
    return { port, calls, release: () => release?.(undefined) };
  }

  it('F16 the cancellation before the start does not touch the database', async () => {
    const { port, calls } = delayedPort();
    render(<Backup prefs={defaultPreferences()} onChanged={() => {}} today={TODAY} port={port} />);
    await waitFor(() => expect(screen.getByTestId('backup-list')).toBeInTheDocument());
    const name = dailyCopyName(TODAY);
    fireEvent.click(screen.getByTestId(`backup-restore-${name}`));
    await waitFor(() => expect(screen.getByTestId(`backup-verified-${name}`)).toBeInTheDocument());
    fireEvent.click(screen.getByTestId('backup-restore-cancel'));
    expect(screen.queryByTestId('backup-confirm')).not.toBeInTheDocument();
    expect(calls.restore).toBe(0);
  });

  it('F16 the started restore is not cancelled and is run once', async () => {
    const { port, calls, release } = delayedPort();
    render(<Backup prefs={defaultPreferences()} onChanged={() => {}} today={TODAY} port={port} />);
    await waitFor(() => expect(screen.getByTestId('backup-list')).toBeInTheDocument());
    const name = dailyCopyName(TODAY);
    fireEvent.click(screen.getByTestId(`backup-restore-${name}`));
    await waitFor(() => expect(screen.getByTestId(`backup-verified-${name}`)).toBeInTheDocument());
    fireEvent.click(screen.getByTestId('backup-confirm-check'));
    fireEvent.click(screen.getByTestId('backup-restore-confirm'));

    // The operation is running: the cancellation is not possible any more and
    // the progress is shown (F16).
    await waitFor(() =>
      expect(screen.getByTestId('backup-confirm-state')).toHaveTextContent('Идёт замена базы'),
    );
    expect(screen.getByTestId('backup-restore-cancel')).toBeDisabled();
    expect(screen.getByTestId('backup-restore-confirm')).toBeDisabled();
    expect(calls.restore).toBe(1);

    // A repeated click does not start a second restore.
    fireEvent.click(screen.getByTestId('backup-restore-confirm'));
    expect(calls.restore).toBe(1);

    release();
    await waitFor(() => expect(screen.getByTestId('backup-notice')).toHaveTextContent('восстановлена'));
    expect(calls.restore).toBe(1);
  });
});
