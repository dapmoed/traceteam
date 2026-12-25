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

  useEffect(() => {
    let cancelled = false;
    const adapter = createTauriAdapter();
    void adapter.readWorkspace().then((res) => {
      if (cancelled) return;
      if (!res.ok) {
        setLoadError(res.error.message);
        return;
      }
      setState({ ws: res.value, store: new WorkspaceStore(adapter, res.value) });
    });
    return () => {
      cancelled = true;
    };
  }, []);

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
    try {
      const reloaded = await store.reload();
      return reloaded.ok ? ok(undefined) : reloaded;
    } finally {
      store.endMaintenance();
    }
  }, [store]);

  const generationKey = state?.ws.generationId;

  return (
    <Shell
      renderSection={({ section, onNavigate }) =>
        section === 'planner' ? (
          state ? (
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
          ) : (
            <section className="placeholder-screen" data-testid="planner-loading">
              <h2>{loadError ? 'Планировщик недоступен' : 'Загрузка…'}</h2>
              {loadError && <p>{loadError}</p>}
            </section>
          )
        ) : section === 'daily' ? (
          state ? (
            <Daily key={generationKey} ws={state.ws} dispatch={dispatch} />
          ) : (
            <section className="placeholder-screen" data-testid="daily-loading">
              <h2>Загрузка…</h2>
            </section>
          )
        ) : section === 'team' ? (
          state ? (
            <Team
              key={generationKey}
              ws={state.ws}
              dispatch={dispatch}
              onGoToPlanner={(employeeId) => {
                setFocusEmployeeId(employeeId);
                onNavigate('planner');
              }}
            />
          ) : (
            <section className="placeholder-screen" data-testid="team-loading">
              <h2>Загрузка…</h2>
            </section>
          )
        ) : section === 'settings' ? (
          state ? (
            <Settings
              ws={state.ws}
              dispatch={dispatch}
              onRestoreBegin={beginRestore}
              onRestoreEnd={endRestore}
            />
          ) : (
            <section className="placeholder-screen" data-testid="settings-loading">
              <h2>Загрузка…</h2>
            </section>
          )
        ) : section === 'register' ? (
          state ? (
            <Register
              key={generationKey}
              ws={state.ws}
              dispatch={dispatch}
              onGoToPlanner={(taskId) => {
                setFocusTaskId(taskId);
                onNavigate('planner');
              }}
            />
          ) : (
            <section className="placeholder-screen" data-testid="register-loading">
              <h2>Загрузка…</h2>
            </section>
          )
        ) : section === 'analytics' ? (
          state ? (
            <Dashboard key={generationKey} ws={state.ws} />
          ) : (
            <section className="placeholder-screen" data-testid="analytics-loading">
              <h2>Загрузка…</h2>
            </section>
          )
        ) : (
          <Offline section={section} onNavigate={onNavigate} />
        )
      }
    />
  );
}
