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
  dailyCopyOf,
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
  // Retention affects the local preview, not which files the folder contains.
  const keepRef = useRef(keep);
  useEffect(() => { keepRef.current = keep; }, [keep]);
  const [selectedState, setSelectedState] = useState<{ folder: string | null; copy: BackupCopy } | null>(null);
  const [checking, setChecking] = useState(false);
  const [statusError, setStatusError] = useState<string | null>(null);
  const statusToken = useRef(0);
  const folderVersion = useRef(0);
  const [verifiedState, setVerifiedState] = useState<{
    folder: string | null;
    path: string;
    size: number;
    fingerprint?: string;
  } | null>(null);
  /** The phase of the restore: the wait, the preparation, the replace and the
   * reread are separate steps (F16). */
  const [phase, setPhase] = useState<'idle' | 'confirm' | 'preparing' | 'running' | 'reloading'>('idle');
  const [consent, setConsent] = useState<typeof verifiedState>(null);
  const verifyToken = useRef(0);
  const folderRef = useRef(folder);

  // The choice, the confirmation and the check mark belong to one folder and
  // one version of a file: changing the folder invalidates delayed answers
  // (R06, F03). The list, the confirmation, the check mark and the notices of
  // the previous folder are dropped at once.
  useEffect(() => {
    if (folderRef.current !== folder) {
      folderRef.current = folder;
      folderVersion.current++;
      setChecking(false);
      setStatusError(null);
      verifyToken.current += 1;
      setStatus(null);
      setSelectedState(null);
      setConsent(null);
      setVerifiedState(null);
      setNotice(null);
      setError(null);
      setPhase('idle');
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
  /** The checked version of the chosen copy: the restore confirms exactly it
   * (F04). */
  const verifiedForSelection =
    verified && selected && verified.path === selected.path && verified.fingerprint
      ? verified
      : null;
  /** The rows are not active until the current list has been read (F03). */
  const listReady = status !== null && !statusError;
  const confirmed = !!verifiedForSelection && consent === verifiedForSelection;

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
  // change of the folder. The daily copy and
  // the catch-up copy are made by the scheduler of the application lifecycle
  // (review #05); the screen only shows its state and follows its events.
  useEffect(() => {
    let alive = true;
    const refreshStatus = () => {
      // The answer of a previous folder or of a previous request is ignored
      // (F03).
      const token = ++statusToken.current;
      void activePort.status(folder, keepRef.current, current).then((result) => {
        if (!alive || token !== statusToken.current) return;
        if (result.ok) {
          setStatusError(null);
          setStatus(result.value);
          pruneSelection(result.value.copies);
        } else {
          setStatus(null);
          setStatusError(result.error.message);
          pruneSelection([]);
          setConsent(null);
          verifyToken.current++;
          setChecking(false);
        }
      });
    };
    const applySchedulerState = () => {
      const scheduler = loadBackupSchedulerState();
      if (folder && scheduler.lastFolder && scheduler.lastFolder !== folder) return;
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
  }, [activePort, current, folder, pruneSelection]);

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

  const handleCreate = useCallback(async (beforeUpdate = false) => {
    const version = folderVersion.current;
    setBusy(true);
    const stamp = beforeUpdate ? `${current}-pre-update` : backupStamp(current);
    const result = await activePort.run(folder, keep, current, true, stamp);
    setBusy(false);
    if (version !== folderVersion.current) return;
    if (result.ok) {
      statusToken.current++;
      setStatus((prev) => (prev ? { ...prev, copies: result.value.copies } : prev));
      pruneSelection(result.value.copies);
      setNotice(beforeUpdate ? `Копия перед обновлением создана: ${result.value.message}` : result.value.message);
      setError(null);
    } else {
      setError(result.error.message);
    }
  }, [activePort, current, folder, keep, pruneSelection]);

  const handleVerify = useCallback(
    async (copy: BackupCopy) => {
      const requestFolder = folder;
      const token = ++verifyToken.current;
      setConsent(null);
      setVerifiedState(null);
      setChecking(true);
      setNotice(null);
      setError(null);
      const result = await activePort.verify(copy.path).catch(() =>
        err<never>({ code: 'VERIFY_FAILED', message: 'Не удалось проверить копию', retryable: true }),
      );
      // A delayed answer of another folder or of a previous check is ignored.
      if (folderRef.current !== requestFolder || token !== verifyToken.current) return;
      setChecking(false);
      if (!result.ok) {
        setError(result.error.message);
        setVerifiedState(null);
        return;
      }
      if (result.value.path !== undefined && result.value.path !== copy.path) {
        setError('Ответ проверки относится к другому файлу. Повторите проверку');
        setVerifiedState(null);
        return;
      }
      if (!result.value.ok || !result.value.fingerprint) {
        // A copy that cannot be checked is never confirmed (F04).
        setVerifiedState(null);
        setError(result.value.message);
        setNotice(null);
        return;
      }
      setVerifiedState({
        folder: requestFolder,
        path: copy.path,
        size: copy.size,
        fingerprint: result.value.fingerprint,
      });
      setError(null);
      setNotice(`Копия ${copy.name} проверена`);
    },
    [activePort, folder],
  );

  /**
   * The choice of a copy for the restore. The copy is checked right away:
   * the consent is only possible for the version that was checked (F04).
   */
  const handleSelect = useCallback(
    async (copy: BackupCopy) => {
      const requestFolder = folder;
      setSelectedState({ folder: requestFolder, copy });
      setConsent(null);
      setPhase('confirm');
      setNotice(null);
      setError(null);
      setVerifiedState(null);
      await handleVerify(copy);
    },
    [folder, handleVerify],
  );

  const handleRestore = useCallback(async () => {
    // The restore starts only from the confirmed and checked copy (F04).
    if (!listReady || checking || !selected || !confirmed || !verifiedForSelection) return;
    if (phase !== 'confirm') return;
    const requestFolder = folder;
    setBusy(true);
    setNotice(null);
    setError(null);
    setPhase('preparing');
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
        setPhase('confirm');
        return;
      }
      // The replace of the file is running: the operation cannot be cancelled
      // any more (F16).
      setPhase('running');
      try {
        restoreResult = await activePort.restore(
          requestFolder,
          selected.path,
          verifiedForSelection.fingerprint as string,
        );
      } catch {
        restoreResult = err({
          code: 'RESTORE_FAILED',
          message: 'Не удалось восстановить базу из копии',
          retryable: true,
        });
      }
    } finally {
      if (restoreResult !== null) {
        setPhase('reloading');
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
    // The folder changed while the restore was running: the state of the
    // screen is not touched (F03).
    if (folderRef.current !== requestFolder) return;
    if (!restoreResult) return;
    const result = restoreResult;
    if (result.ok) {
      setStatus((prev) => (prev ? { ...prev, copies: result.value.copies } : prev));
      setNotice(result.value.message);
      setSelectedState(null);
      setConsent(null);
      setVerifiedState(null);
      setPhase('idle');
      if (reloadResult.ok) {
        setError(null);
      } else {
        setError(`База восстановлена, но экран не обновлён: ${reloadResult.error.message}`);
      }
    } else if (reloadResult.ok) {
      setError(result.error.message);
      if (result.error.code === 'SOURCE_CHANGED' || result.error.code === 'RESTORE_NOT_VERIFIED') {
        // The file changed after the check: a new confirmation is required.
        setConsent(null);
        setVerifiedState(null);
        setPhase('confirm');
      }
    } else {
      setError(`${result.error.message}. ${reloadResult.error.message}`);
    }
    if (!result.ok) setPhase('confirm');
  }, [activePort, checking, listReady, confirmed, folder, onRestoreBegin, onRestoreEnd, phase, selected, verifiedForSelection]);

  const hasToday = status && dailyCopyOf(status.copies, current);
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
          disabled={busy}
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
            disabled={busy}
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
        {!status ? (
          <p className="muted">{statusError ? 'Наличие копии не подтверждено' : 'Проверяем наличие копии…'}</p>
        ) : !hasToday ? (
          <p className="backup-warn" data-testid="backup-missed">
            Пригодной дневной копии за сегодня в этой папке нет.
          </p>
        ) : (
          <p className="muted" data-testid="backup-uptodate">
            Дневная копия за сегодня проверена.
          </p>
        )}
        <p className="muted" data-testid="backup-encryption">
          Копии сделаны средствами приложения и не зашифрованы: файл базы читается без пароля.
        </p>
        <button
          type="button"
          className="btn"
          data-testid="backup-create"
          disabled={busy || !listReady}
          onClick={() => void handleCreate()}
        >
          Создать копию сейчас
        </button>
        <button
          type="button"
          className="btn"
          data-testid="backup-create-update"
          disabled={busy || !listReady}
          onClick={() => void handleCreate(true)}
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
      {error || statusError ? (
        <div className="trash-error" role="alert" data-testid="backup-error">
          {error ?? statusError}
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
                  {copy.validity === 'invalid' ? (
                    <span
                      className="backup-item-invalid"
                      data-testid={`backup-invalid-${copy.name}`}
                    >
                      Непригодна для восстановления{copy.reason ? `: ${copy.reason}` : ''}
                    </span>
                  ) : null}
                  {copy.validity === 'unknown' ? (
                    <span
                      className="backup-item-invalid"
                      data-testid={`backup-unknown-${copy.name}`}
                    >
                      Не удалось проверить копию{copy.reason ? `: ${copy.reason}` : ''}
                    </span>
                  ) : null}
                </div>
                <div className="backup-item-actions">
                  <button
                    type="button"
                    className="btn"
                    data-testid={`backup-verify-${copy.name}`}
                    disabled={!listReady || busy}
                    onClick={() => void handleVerify(copy)}
                  >
                    Проверить
                  </button>
                  <button
                    type="button"
                    className="btn"
                    data-testid={`backup-restore-${copy.name}`}
                    disabled={!listReady || busy}
                    onClick={() => void handleSelect(copy)}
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
          <p className="muted" data-testid="backup-confirm-state">
            {phase === 'preparing'
              ? 'Готовим восстановление: незавершённые правки сохраняются'
              : phase === 'running'
                ? 'Идёт замена базы: операцию нельзя отменить'
                : phase === 'reloading'
                  ? 'База восстановлена, читаем её заново'
                  : verifiedForSelection
                    ? 'Копия проверена: подтвердите восстановление'
                    : checking ? 'Копия проверяется: подтверждение станет доступно после проверки'
                    : 'Нет действующей проверки. Проверьте копию снова.'}
          </p>
          {phase === 'confirm' && !checking && !verifiedForSelection ? (
            <button type="button" className="btn" onClick={() => void handleVerify(selected)}>Проверить снова</button>
          ) : null}
          <label className="backup-field">
            <input
              type="checkbox"
              data-testid="backup-confirm-check"
              checked={confirmed}
              disabled={phase !== 'confirm' || !verifiedForSelection || checking}
              onChange={(event) => setConsent(event.target.checked ? verifiedForSelection : null)}
            />
            <span>Я подтверждаю восстановление из копии {selected.name}</span>
          </label>
          <div className="backup-item-actions">
            <button
              type="button"
              className="btn"
              data-testid="backup-restore-confirm"
              disabled={!confirmed || busy || !verifiedForSelection || phase !== 'confirm'}
              onClick={() => void handleRestore()}
            >
              Восстановить
            </button>
            <button
              type="button"
              className="btn"
              data-testid="backup-restore-cancel"
              disabled={phase !== 'confirm'}
              onClick={() => {
                verifyToken.current++;
                setChecking(false);
                setSelectedState(null);
                setConsent(null);
                setVerifiedState(null);
                setPhase('idle');
                // The notice of the checked copy is not relevant any more: the
                // copy of the row is not chosen (F03, F04).
                setNotice(null);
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
