/** Backup screen: the copies of the database and the restore (T34). */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Preferences } from '../../platform/preferences';
import { savePreferences } from '../../platform/preferences';
import type { BackupCopy, MaintenanceResult, MaintenanceStatus } from '../../application/maintenance';
import { err, ok, type Result } from '../../application/contracts';
import {
  backupKindLabel,
  backupStamp,
  copyDate,
  formatSize,
  loadBackupSchedulerState,
  MAINTENANCE_EVENT,
  missedDays,
  restoreWarning,
  rotationPlan,
} from '../../application/maintenance';
import { maintenancePort, type MaintenancePort } from '../../platform/maintenance';
import { localDateString } from '../../platform/displayDate';
import './settings.css';

export interface BackupProps {
  prefs: Preferences;
  onChanged: (prefs: Preferences) => void;
  today?: string;
  /** The port is injected by the tests; the screen makes its own by default. */
  port?: MaintenancePort;
  /**
   * Restore coordination with the workspace (Desktop): flush unsaved drafts
   * and block new commands before the file is replaced, then re-read the
   * database and reset the forms of the previous generation.
   */
  onRestoreBegin?: () => Promise<Result<void>>;
  onRestoreEnd?: () => Promise<Result<void>>;
}

export function Backup({ prefs, onChanged, today, port, onRestoreBegin, onRestoreEnd }: BackupProps) {
  const current = today ?? localDateString();
  const activePort = useMemo(() => port ?? maintenancePort(current), [port, current]);
  const [status, setStatus] = useState<MaintenanceStatus | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const folder = prefs.backup.folder;
  const keep = prefs.backup.keep;
  const [selectedState, setSelectedState] = useState<{ folder: string | null; copy: BackupCopy } | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [verifiedState, setVerifiedState] = useState<{
    folder: string | null;
    path: string;
    size: number;
    fingerprint?: string;
  } | null>(null);
  const verifyToken = useRef(0);
  const folderRef = useRef(folder);

  // The choice, the confirmation and the check mark belong to one folder and
  // one version of a file: changing the folder invalidates delayed answers (R06).
  useEffect(() => {
    if (folderRef.current !== folder) {
      folderRef.current = folder;
      verifyToken.current += 1;
    }
  }, [folder]);

  // State of another folder or of a copy that disappeared/changed its size is
  // ignored until a fresh selection is made (R06).
  const listed = (copy: BackupCopy): boolean =>
    !status ||
    status.copies.some(
      (item) => item.path === copy.path && item.name === copy.name && item.size === copy.size,
    );
  const selected =
    selectedState && selectedState.folder === folder && listed(selectedState.copy)
      ? selectedState.copy
      : null;
  const verified =
    verifiedState &&
    verifiedState.folder === folder &&
    (!status ||
      status.copies.some(
        (item) => item.path === verifiedState.path && item.size === verifiedState.size,
      ))
      ? verifiedState
      : null;

  const pruneSelection = useCallback(
    (copies: BackupCopy[]) => {
      setSelectedState((prev) =>
        prev &&
        prev.folder === folder &&
        copies.some(
          (item) =>
            item.path === prev.copy.path &&
            item.name === prev.copy.name &&
            item.size === prev.copy.size,
        )
          ? prev
          : null,
      );
      setVerifiedState((prev) =>
        prev &&
        prev.folder === folder &&
        copies.some((item) => item.path === prev.path && item.size === prev.size)
          ? prev
          : null,
      );
    },
    [folder],
  );

  // The state of the copies is read when the screen opens and after every
  // change of the folder or of the depth of the storage. The daily copy and
  // the catch-up copy are made by the scheduler of the application lifecycle
  // (review #05); the screen only shows its state and follows its events.
  useEffect(() => {
    let alive = true;
    const refreshStatus = () => {
      void activePort.status(folder, keep, current).then((result) => {
        if (!alive) return;
        if (result.ok) {
          const next = result.value;
          setStatus(next);
          setSelectedState((prev) =>
            prev &&
            prev.folder === folder &&
            next.copies.some(
              (item) =>
                item.path === prev.copy.path &&
                item.name === prev.copy.name &&
                item.size === prev.copy.size,
            )
              ? prev
              : null,
          );
          setVerifiedState((prev) =>
            prev &&
            prev.folder === folder &&
            next.copies.some((item) => item.path === prev.path && item.size === prev.size)
              ? prev
              : null,
          );
        } else setError(result.error.message);
      });
    };
    const applySchedulerState = () => {
      const scheduler = loadBackupSchedulerState();
      if (scheduler.lastRunDay === current && scheduler.lastMessage) {
        setNotice(scheduler.lastMessage);
      }
      if (scheduler.lastError && scheduler.lastErrorDay === current) {
        setError(scheduler.lastError);
      }
    };
    refreshStatus();
    applySchedulerState();
    const onMaintenance = () => {
      applySchedulerState();
      refreshStatus();
    };
    window.addEventListener(MAINTENANCE_EVENT, onMaintenance);
    return () => {
      alive = false;
      window.removeEventListener(MAINTENANCE_EVENT, onMaintenance);
    };
  }, [activePort, current, folder, keep]);

  const handleKeep = useCallback(
    (value: number) => {
      const next = Math.max(1, Math.min(365, Math.round(value) || 1));
      void savePreferences({ backup: { ...prefs.backup, keep: next } }).then((result) => {
        if (result.ok) onChanged(result.value);
      });
    },
    [onChanged, prefs.backup],
  );

  const handleChooseFolder = useCallback(async () => {
    const result = await activePort.chooseFolder();
    if (!result.ok) {
      setError(result.error.message);
      return;
    }
    if (!result.value) {
      setNotice('Папка не выбрана: настройка не изменилась');
      return;
    }
    const saved = await savePreferences({ backup: { ...prefs.backup, folder: result.value } });
    if (saved.ok) {
      onChanged(saved.value);
      setNotice(`Папка копий: ${result.value}`);
    }
  }, [activePort, onChanged, prefs.backup]);

  const handleCreate = useCallback(async () => {
    setBusy(true);
    const result = await activePort.run(folder, keep, current, true, backupStamp(current));
    setBusy(false);
    if (result.ok) {
      setStatus((prev) => (prev ? { ...prev, copies: result.value.copies } : prev));
      pruneSelection(result.value.copies);
      setNotice(result.value.message);
      setError(null);
    } else {
      setError(result.error.message);
    }
  }, [activePort, current, folder, keep, pruneSelection]);

  const handleCreateBeforeUpdate = useCallback(async () => {
    setBusy(true);
    const result = await activePort.run(folder, keep, current, true, `${current}-pre-update`);
    setBusy(false);
    if (result.ok) {
      setStatus((prev) => (prev ? { ...prev, copies: result.value.copies } : prev));
      pruneSelection(result.value.copies);
      setNotice(`Копия перед обновлением создана: ${result.value.message}`);
      setError(null);
    } else {
      setError(result.error.message);
    }
  }, [activePort, current, folder, keep, pruneSelection]);

  const handleVerify = useCallback(
    async (copy: BackupCopy) => {
      const requestFolder = folder;
      const token = ++verifyToken.current;
      const result = await activePort.verify(copy.path);
      // A delayed answer of another folder or of a previous check is ignored.
      if (folderRef.current !== requestFolder || token !== verifyToken.current) return;
      if (!result.ok) {
        setError(result.error.message);
        return;
      }
      if (result.value.path !== undefined && result.value.path !== copy.path) {
        setError('Ответ проверки относится к другому файлу. Повторите проверку');
        return;
      }
      setVerifiedState(
        result.value.ok
          ? { folder: requestFolder, path: copy.path, size: copy.size, fingerprint: result.value.fingerprint }
          : null,
      );
      setError(result.value.ok ? null : result.value.message);
      setNotice(result.value.ok ? `Копия ${copy.name} проверена` : null);
    },
    [activePort, folder],
  );

  const handleRestore = useCallback(async () => {
    if (!selected || !confirmed) return;
    setBusy(true);
    setNotice(null);
    setError(null);
    let restoreResult: Result<MaintenanceResult> | null = null;
    let reloadResult: Result<void> = ok(undefined);
    try {
      let beginResult: Result<void>;
      try {
        beginResult = onRestoreBegin ? await onRestoreBegin() : ok(undefined);
      } catch {
        beginResult = err({
          code: 'RESTORE_PREPARE_FAILED',
          message: 'Не удалось подготовить восстановление базы',
          retryable: true,
        });
      }
      if (!beginResult.ok) {
        setError(beginResult.error.message);
        return;
      }
      const expectedFingerprint =
        verified && verified.path === selected.path ? verified.fingerprint : undefined;
      try {
        restoreResult = await activePort.restore(folder, selected.path, expectedFingerprint);
      } catch {
        restoreResult = err({
          code: 'RESTORE_FAILED',
          message: 'Не удалось восстановить базу из копии',
          retryable: true,
        });
      }
    } finally {
      if (restoreResult !== null) {
        try {
          reloadResult = onRestoreEnd ? await onRestoreEnd() : ok(undefined);
        } catch {
          reloadResult = err({
            code: 'RESTORE_RELOAD_FAILED',
            message: 'Не удалось перечитать базу после восстановления',
            retryable: true,
          });
        }
      }
      setBusy(false);
    }
    if (!restoreResult) return;
    const result = restoreResult;
    if (result.ok) {
      setStatus((prev) => (prev ? { ...prev, copies: result.value.copies } : prev));
      setNotice(result.value.message);
      setSelectedState(null);
      setConfirmed(false);
      setVerifiedState(null);
      if (reloadResult.ok) {
        setError(null);
      } else {
        setError(`База восстановлена, но экран не обновлён: ${reloadResult.error.message}`);
      }
    } else if (reloadResult.ok) {
      setError(result.error.message);
      if (result.error.code === 'SOURCE_CHANGED') {
        // The file changed after the check: a new confirmation is required.
        setConfirmed(false);
        setVerifiedState(null);
      }
    } else {
      setError(`${result.error.message}. ${reloadResult.error.message}`);
    }
  }, [activePort, confirmed, folder, onRestoreBegin, onRestoreEnd, selected, verified]);

  const missed = useMemo(() => (status ? missedDays(status.copies, current) : []), [current, status]);
  const rotation = useMemo(
    () => (status ? rotationPlan(status.copies, keep) : []),
    [keep, status],
  );

  return (
    <section className="backup-screen" data-testid="backup-screen">
      <h2 className="toolbar-title">Резервное копирование</h2>
      {activePort.real ? null : (
        <p className="muted" data-testid="backup-demo-note">
          Демонстрационный режим: копии показываются, но на диск не записываются. В настольном
          приложении копии создаются в выбранной папке.
        </p>
      )}

      <div className="backup-block">
        <h3>Папка копий</h3>
        <p className="muted" data-testid="backup-folder">
          {status?.folder ?? folder ?? 'Папка приложения по умолчанию'}
        </p>
        <p className="muted">
          Можно указать локальную папку или сетевую папку (диск, доступный по адресу UNC).
        </p>
        <button
          type="button"
          className="btn"
          data-testid="backup-choose-folder"
          onClick={() => void handleChooseFolder()}
        >
          Выбрать папку
        </button>
      </div>

      <div className="backup-block">
        <h3>Расписание</h3>
        <p className="muted">
          Копия делается ежедневно при первом запуске приложения. Хранятся{' '}
          <strong data-testid="backup-keep-value">{keep}</strong> последних успешных дневных копий;
          ручные копии не удаляются.
        </p>
        <label className="backup-field backup-range-field">
          <span>Глубина хранения дневных копий: <output>{keep}</output></span>
          <input
            type="range"
            className="settings-range"
            aria-label="Глубина хранения дневных копий"
            min={1}
            max={365}
            value={keep}
            data-testid="backup-keep"
            onChange={(event) => handleKeep(Number(event.target.value))}
          />
          <small>От 1 до 365 копий</small>
        </label>
        {rotation.length > 0 ? (
          <p className="muted" data-testid="backup-rotation">
            Будет удалено при следующей копии: {rotation.map((copy) => copy.name).join(', ')}
          </p>
        ) : null}
      </div>

      <div className="backup-block">
        <h3>Состояние</h3>
        {missed.length > 0 ? (
          <p className="backup-warn" data-testid="backup-missed">
            Пропущено дневных копий: {missed.length}. Будет создана одна догоняющая копия.
          </p>
        ) : (
          <p className="muted" data-testid="backup-uptodate">
            Дневная копия за текущий день есть, пропусков нет.
          </p>
        )}
        <p className="muted" data-testid="backup-encryption">
          Копии сделаны средствами приложения и не зашифрованы: файл базы читается без пароля.
        </p>
        <button
          type="button"
          className="btn"
          data-testid="backup-create"
          disabled={busy}
          onClick={() => void handleCreate()}
        >
          Создать копию сейчас
        </button>
        <button
          type="button"
          className="btn"
          data-testid="backup-create-update"
          disabled={busy}
          onClick={() => void handleCreateBeforeUpdate()}
        >
          Создать копию перед обновлением
        </button>
        <p className="muted">
          Копия перед обновлением делается приложением до запуска установщика: после неё
          обновление может проверить версию и сохранить прежнюю базу.
        </p>
      </div>

      {notice ? (
        <div className="register-notice" role="status" data-testid="backup-notice">
          {notice}
        </div>
      ) : null}
      {error ? (
        <div className="trash-error" role="alert" data-testid="backup-error">
          {error}
        </div>
      ) : null}

      <div className="backup-block">
        <h3>Копии ({status?.copies.length ?? 0})</h3>
        {status && status.copies.length === 0 ? (
          <p className="muted" data-testid="backup-empty">
            Копий пока нет
          </p>
        ) : (
          <ul className="backup-list" data-testid="backup-list">
            {(status?.copies ?? []).map((copy) => (
              <li key={copy.name} className="backup-item" data-testid={`backup-copy-${copy.name}`}>
                <div className="backup-item-main">
                  <span className="backup-item-title">{copy.name}</span>
                  <span className="backup-item-meta">
                    {backupKindLabel(copy.kind)} · {copyDate(copy.name)} · {formatSize(copy.size)}
                  </span>
                  {verified && verified.path === copy.path && verified.size === copy.size ? (
                    <span className="backup-item-verified" data-testid={`backup-verified-${copy.name}`}>
                      Копия проверена
                    </span>
                  ) : null}
                </div>
                <div className="backup-item-actions">
                  <button
                    type="button"
                    className="btn"
                    data-testid={`backup-verify-${copy.name}`}
                    onClick={() => void handleVerify(copy)}
                  >
                    Проверить
                  </button>
                  <button
                    type="button"
                    className="btn"
                    data-testid={`backup-restore-${copy.name}`}
                    onClick={() => {
                      setSelectedState({ folder, copy });
                      setConfirmed(false);
                      setVerifiedState((value) =>
                        value && value.folder === folder && value.path === copy.path && value.size === copy.size
                          ? value
                          : null,
                      );
                    }}
                  >
                    Восстановить
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>

      {selected ? (
        <div className="backup-confirm" data-testid="backup-confirm">
          <h3>Подтверждение восстановления</h3>
          <p data-testid="backup-confirm-text">{restoreWarning(selected)}</p>
          <p className="muted" data-testid="backup-confirm-path">
            Файл: {selected.path}
          </p>
          <label className="backup-field">
            <input
              type="checkbox"
              data-testid="backup-confirm-check"
              checked={confirmed}
              onChange={(event) => setConfirmed(event.target.checked)}
            />
            <span>Я подтверждаю восстановление из копии {selected.name}</span>
          </label>
          <div className="backup-item-actions">
            <button
              type="button"
              className="btn"
              data-testid="backup-restore-confirm"
              disabled={!confirmed || busy}
              onClick={() => void handleRestore()}
            >
              Восстановить
            </button>
            <button
              type="button"
              className="btn"
              data-testid="backup-restore-cancel"
              onClick={() => {
                setSelectedState(null);
                setConfirmed(false);
              }}
            >
              Отмена
            </button>
          </div>
        </div>
      ) : null}
    </section>
  );
}
