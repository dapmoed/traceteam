import { useCallback, useEffect, useState } from 'react';
import type { Workspace } from '../domain/model';
import type { Command } from '../application/contracts';
import { WorkspaceStore } from '../application/store';
import { createTauriAdapter } from '../platform/tauri';
import { Shell } from '../features/navigation/Shell';
import { Offline } from '../features/navigation/Offline';
import { Planner } from '../features/planner/Planner';
import { Register } from '../features/register/Register';
import { Settings } from '../features/settings/Settings';
import { Team } from '../features/team/Team';
import { Daily } from '../features/daily/Daily';
import { Dashboard } from '../features/analytics/Dashboard';
import { markPurged, shouldPurge } from '../application/purgeScheduler';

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
      void store.dispatch({ type: 'purgeDue', now }).then(() => markPurged(now));
    };
    run();
    const timer = setInterval(run, 60 * 60 * 1000);
    return () => clearInterval(timer);
  }, [store]);

  const currentWs = state?.ws;
  const getWorkspace = useCallback((): Workspace => {
    if (store) return store.getWorkspace();
    if (currentWs) return currentWs;
    throw new Error('Рабочие данные не загружены');
  }, [store, currentWs]);

  const dispatch = useCallback(
    (command: Command) => {
      if (!store) {
        return Promise.resolve({
          ok: false as const,
          error: { code: 'NO_WORKSPACE', message: 'Рабочие данные не загружены', retryable: true },
        });
      }
      return store.dispatch(command);
    },
    [store],
  );

  return (
    <Shell
      renderSection={({ section, onNavigate }) =>
        section === 'planner' ? (
          state ? (
            <Planner
              ws={state.ws}
              today={state.ws.asOfDay}
              dispatch={dispatch}
              getWorkspace={getWorkspace}
              focusTaskId={focusTaskId}
              onFocusHandled={() => setFocusTaskId(null)}
            />
          ) : (
            <section className="placeholder-screen" data-testid="planner-loading">
              <h2>{loadError ? 'Планировщик недоступен' : 'Загрузка…'}</h2>
              {loadError && <p>{loadError}</p>}
            </section>
          )
        ) : section === 'daily' ? (
          state ? (
            <Daily ws={state.ws} dispatch={dispatch} />
          ) : (
            <section className="placeholder-screen" data-testid="daily-loading">
              <h2>Загрузка…</h2>
            </section>
          )
        ) : section === 'team' ? (
          state ? (
            <Team ws={state.ws} dispatch={dispatch} />
          ) : (
            <section className="placeholder-screen" data-testid="team-loading">
              <h2>Загрузка…</h2>
            </section>
          )
        ) : section === 'settings' ? (
          state ? (
            <Settings ws={state.ws} dispatch={dispatch} />
          ) : (
            <section className="placeholder-screen" data-testid="settings-loading">
              <h2>Загрузка…</h2>
            </section>
          )
        ) : section === 'register' ? (
          state ? (
            <Register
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
            <Dashboard ws={state.ws} />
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
