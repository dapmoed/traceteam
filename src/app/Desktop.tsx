import { useCallback, useEffect, useState } from 'react';
import type { Workspace } from '../domain/model';
import type { Command, Result } from '../application/contracts';
import { ok } from '../application/contracts';
import { WorkspaceStore, type DispatchOptions } from '../application/store';
import { flushAutosaves } from '../application/autosave';
import { createTauriAdapter } from '../platform/tauri';
import { Shell } from '../features/navigation/Shell';
import { Offline } from '../features/navigation/Offline';
import { Planner } from '../features/planner/Planner';
import { Register } from '../features/register/Register';
import { Settings } from '../features/settings/Settings';
import { Team } from '../features/team/Team';
import { Daily } from '../features/daily/Daily';
import { Dashboard } from '../features/analytics/Dashboard';
import { shouldPurge } from '../application/purgeScheduler';
import { runPurgeIfDue } from '../application/purgeScheduler';
import { useBackupScheduler } from './useBackupScheduler';

interface DesktopState {
  ws: Workspace;
  store: WorkspaceStore;
}

export function Desktop() {
  const [state, setState] = useState<DesktopState | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [restoreError, setRestoreError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  // The number of the attempts of the first read: the retry repeats it (F17).
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let cancelled = false;
    const adapter = createTauriAdapter();
    void adapter.readWorkspace().then((res) => {
      if (cancelled) return;
      setLoading(false);
      if (!res.ok) {
        setLoadError(res.error.message);
        return;
      }
      setLoadError(null);
      setState({ ws: res.value, store: new WorkspaceStore(adapter, res.value) });
    });
    return () => {
      cancelled = true;
    };
  }, [attempt]);

  /** The repeated read of the workspace after a failure (F17). */
  const retry = useCallback(() => {
    if (loading) return;
    setLoadError(null);
    setLoading(true);
    setAttempt((value) => value + 1);
  }, [loading]);

  const store = state?.store ?? null;
  const [focusTaskId, setFocusTaskId] = useState<string | null>(null);
  const [focusEmployeeId, setFocusEmployeeId] = useState<string | null>(null);

  useEffect(() => {
    if (!store) return;
    return store.subscribe((next) => setState((prev) => (prev ? { ...prev, ws: next } : prev)));
  }, [store]);

  // Daily purge of expired trash groups (T23): at start-up and once a day.
  useEffect(() => {
    if (!store) return;
    const run = () => {
      const now = new Date().toISOString();
      if (!shouldPurge(now)) return;
      void runPurgeIfDue((command) => store.dispatch(command), now);
    };
    run();
    const timer = setInterval(run, 60 * 60 * 1000);
    return () => clearInterval(timer);
  }, [store]);

  // The local day of the main machine (review #03): at midnight and after a
  // sleep the workspace is re-read, so asOfDay and the revision are current
  // before the next command.
  useEffect(() => {
    if (!store) return;
    const checkDay = () => {
      void store.refreshIfDayChanged();
    };
    checkDay();
    const timer = setInterval(checkDay, 60 * 1000);
    window.addEventListener('focus', checkDay);
    document.addEventListener('visibilitychange', checkDay);
    return () => {
      clearInterval(timer);
      window.removeEventListener('focus', checkDay);
      document.removeEventListener('visibilitychange', checkDay);
    };
  }, [store]);

  // Daily copies of the database (review #05): the scheduler runs in the
  // lifecycle of the application, not in the settings screen.
  useBackupScheduler(store !== null);

  const currentWs = state?.ws;
  const getWorkspace = useCallback((): Workspace => {
    if (store) return store.getWorkspace();
    if (currentWs) return currentWs;
    throw new Error('Рабочие данные не загружены');
  }, [store, currentWs]);

  const dispatch = useCallback(
    (command: Command, options?: DispatchOptions) => {
      if (!store) {
        return Promise.resolve({
          ok: false as const,
          error: { code: 'NO_WORKSPACE', message: 'Рабочие данные не загружены', retryable: true },
        });
      }
      return store.dispatch(command, options);
    },
    [store],
  );

  // Restore coordination (T34, A2): finish pending drafts, block new commands
  // while the file is replaced, then re-read the database and let the screens
  // of the previous generation remount from fresh data.
  const beginRestore = useCallback(async (): Promise<Result<void>> => {
    if (!store) return ok(undefined);
    const flushed = await flushAutosaves();
    if (!flushed.ok) return flushed;
    await store.beginMaintenance();
    return ok(undefined);
  }, [store]);

  const endRestore = useCallback(async (): Promise<Result<void>> => {
    if (!store) return ok(undefined);
    setLoading(true);
    const reloaded = await store.reload();
    setLoading(false);
    if (!reloaded.ok) {
      setRestoreError(reloaded.error.message);
      return reloaded;
    }
    setRestoreError(null);
    store.endMaintenance();
    return ok(undefined);
  }, [store]);

  const generationKey = state?.ws.generationId;

  return (
    <Shell
      renderSection={({ section, onNavigate }) => {
        // The state of the load is above the choice of the section: every
        // section shows the reason and the retry after a failure of the first
        // read (F17).
        if (restoreError !== null) {
          return (
            <section className="placeholder-screen">
              <h2>Не удалось перечитать базу после восстановления</h2>
              <p role="alert">{restoreError}</p>
              <button type="button" className="btn" disabled={loading} onClick={() => void endRestore()}>
                Повторить чтение
              </button>
            </section>
          );
        }
        if (!state) {
          return (
            <section className="placeholder-screen" data-testid="workspace-loading">
              <h2>{loadError ? 'Не удалось открыть базу данных' : 'Загрузка…'}</h2>
              {loadError ? (
                <p data-testid="workspace-load-error" role="alert">
                  {loadError}
                </p>
              ) : null}
              {loadError ? (
                <button
                  type="button"
                  className="btn"
                  data-testid="workspace-retry"
                  disabled={loading}
                  onClick={retry}
                >
                  Повторить
                </button>
              ) : null}
            </section>
          );
        }
        return (
          section === 'planner' ? (
            <Planner
              key={generationKey}
              ws={state.ws}
              today={state.ws.asOfDay}
              dispatch={dispatch}
              getWorkspace={getWorkspace}
              focusTaskId={focusTaskId}
              focusEmployeeId={focusEmployeeId}
              onFocusHandled={() => {
                setFocusTaskId(null);
                setFocusEmployeeId(null);
              }}
            />
          )
          : section === 'daily' ? (
            <Daily key={generationKey} ws={state.ws} dispatch={dispatch} />
          )
          : section === 'team' ? (
            <Team
              key={generationKey}
              ws={state.ws}
              dispatch={dispatch}
              onGoToPlanner={(employeeId) => {
                setFocusEmployeeId(employeeId);
                onNavigate('planner');
              }}
            />
          )
          : section === 'settings' ? (
            <Settings
              ws={state.ws}
              dispatch={dispatch}
              onRestoreBegin={beginRestore}
              onRestoreEnd={endRestore}
            />
          )
          : section === 'register' ? (
            <Register
              key={generationKey}
              ws={state.ws}
              dispatch={dispatch}
              onGoToPlanner={(taskId) => {
                setFocusTaskId(taskId);
                onNavigate('planner');
              }}
            />
          )
          : section === 'analytics' ? (
            <Dashboard key={generationKey} ws={state.ws} />
          )
          : (
            <Offline section={section} onNavigate={onNavigate} />
          )
        );
      }}
    />
  );
}
