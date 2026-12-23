import { useCallback, useEffect, useMemo, useState } from 'react';
import { makeDemo } from './demo';
import { makeEmptyWorkspace, EMPTY_PROFILE_DAY } from './empty';
import { makeAnalyticsDemo } from './analyticsDemo';
import { createFakeAdapter } from './fakeAdapter';
import { WorkspaceStore } from '../application/store';
import type { Command } from '../application/contracts';
import { Shell } from '../features/navigation/Shell';
import { Offline } from '../features/navigation/Offline';
import { Planner } from '../features/planner/Planner';
import { Register } from '../features/register/Register';
import { Settings } from '../features/settings/Settings';
import { Team } from '../features/team/Team';
import { Daily } from '../features/daily/Daily';
import { Dashboard } from '../features/analytics/Dashboard';
import { markPurged, shouldPurge } from '../application/purgeScheduler';
import { AutosaveDemo } from './AutosaveDemo';

/** Development-only stand with synthetic data. Stripped from production builds. */
/** Dev-only synthetic override for e2e/visual checks: `?holiday=YYYY-MM-DD&holidayLabel=...`. */
/**
 * Пустой тестовый профиль (T38): `?profile=empty` — справочники и календарь
 * свежей базы без сотрудников и задач. Дата профиля: `?today=YYYY-MM-DD`.
 */
function initialDemoWorkspace() {
  if (typeof window === 'undefined') return makeDemo(42, '2026-12-09');
  const params = new URLSearchParams(window.location.search);
  if (params.get('profile') === 'empty') {
    const day = params.get('today');
    return makeEmptyWorkspace(day && /^\d{4}-\d{2}-\d{2}$/.test(day) ? day : EMPTY_PROFILE_DAY);
  }
  const ws = makeDemo(42, '2026-12-09');
  const holiday = params.get('holiday');
  if (!holiday || !/^\d{4}-\d{2}-\d{2}$/.test(holiday)) return ws;
  const label = params.get('holidayLabel') ?? 'Праздник';
  return {
    ...ws,
    calendar: {
      ...ws.calendar,
      overrides: {
        ...ws.calendar.overrides,
        [holiday]: { day: holiday, kind: 'holiday' as const, minutes: 0, label },
      },
    },
  };
}

export function DevStand() {
  const initial = useMemo(() => initialDemoWorkspace(), []);
  const adapter = useMemo(() => createFakeAdapter(initial), [initial]);
  const store = useMemo(() => new WorkspaceStore(adapter, initial), [adapter, initial]);
  // The analytics screen has its own synthetic data with the numbers of the mockup.
  // The empty acceptance profile shows the real data of the scenario instead.
  const emptyProfile = useMemo(
    () => typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('profile') === 'empty',
    [],
  );
  const analyticsDemo = useMemo(() => makeAnalyticsDemo(), []);
  const [ws, setWs] = useState(() => store.getWorkspace());
  useEffect(() => store.subscribe((next) => setWs(next)), [store]);
  const dispatch = useCallback((command: Command) => store.dispatch(command), [store]);
  const getWorkspace = useCallback(() => store.getWorkspace(), [store]);
  // Daily purge of expired trash groups (T23).
  useEffect(() => {
    const run = () => {
      const now = new Date().toISOString();
      if (!shouldPurge(now)) return;
      void store.dispatch({ type: 'purgeDue', now }).then(() => markPurged(now));
    };
    run();
    const timer = setInterval(run, 60 * 60 * 1000);
    return () => clearInterval(timer);
  }, [store]);

  const active = ws.atomics.filter((a) => a.status !== 'closed').length;
  const [focusTaskId, setFocusTaskId] = useState<string | null>(null);
  return (
    <Shell
      renderSection={({ section, onNavigate }) => (
        <div className="stand-root" style={{ display: 'contents' }}>
          <div
            className="sr-only"
            data-testid="workspace-demo"
            data-people={ws.employees.length}
            data-active={active}
            data-ops={adapter.calls.length}
          >
            Синтетический стенд: {ws.employees.length} сотрудников · {active} активных работ
          </div>
          {section === 'planner' ? (
            <Planner
              ws={ws}
              today={ws.asOfDay}
              dispatch={dispatch}
              getWorkspace={getWorkspace}
              focusTaskId={focusTaskId}
              onFocusHandled={() => setFocusTaskId(null)}
            />
          ) : section === 'register' ? (
            <Register
              ws={ws}
              dispatch={dispatch}
              onGoToPlanner={(taskId) => {
                setFocusTaskId(taskId);
                onNavigate('planner');
              }}
            />
          ) : section === 'daily' ? (
            <Daily ws={ws} dispatch={dispatch} />
          ) : section === 'team' ? (
            <Team ws={ws} dispatch={dispatch} />
          ) : section === 'analytics' ? (
            <Dashboard ws={emptyProfile ? ws : analyticsDemo} />
          ) : section === 'settings' ? (
            <div className="stand-root" style={{ display: 'contents' }}>
              <Settings ws={ws} dispatch={dispatch} />
              <AutosaveDemo />
            </div>
          ) : (
            <Offline section={section} onNavigate={onNavigate} />
          )}
        </div>
      )}
    />
  );
}
