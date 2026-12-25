import { useCallback, useEffect, useMemo, useState } from 'react';
import { makeDemo } from './demo';
import { makeEmptyWorkspace, EMPTY_PROFILE_DAY } from './empty';
import { makeAnalyticsDemo } from './analyticsDemo';
import { createFakeAdapter } from './fakeAdapter';
import { WorkspaceStore, type DispatchOptions } from '../application/store';
import type { Command } from '../application/contracts';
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
import { useBackupScheduler } from '../app/useBackupScheduler';
import { AutosaveDemo } from './AutosaveDemo';
import { withSyntheticHistory } from './history';
import { localDateString } from '../platform/displayDate';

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
  const day = params.get('today');
  const ws = makeDemo(42, day && /^\d{4}-\d{2}-\d{2}$/.test(day) ? day : '2026-12-09');
  const holiday = params.get('holiday');
  let current = ws;
  if (holiday && /^\d{4}-\d{2}-\d{2}$/.test(holiday)) {
    const label = params.get('holidayLabel') ?? 'Праздник';
    current = {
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
  // Synthetic history for the performance stand (review #50, #53).
  if (params.get('history') === '3y') return withSyntheticHistory(current, 3);
  return current;
}

export function DevStand() {
  const initial = useMemo(() => initialDemoWorkspace(), []);
  const daySync = useMemo(
    () =>
      typeof window !== 'undefined' &&
      new URLSearchParams(window.location.search).get('daySync') === '1',
    [],
  );
  const adapter = useMemo(
    () =>
      createFakeAdapter(
        initial,
        daySync ? { syncDay: () => localDateString() } : undefined,
      ),
    [daySync, initial],
  );
  const store = useMemo(() => new WorkspaceStore(adapter, initial), [adapter, initial]);
  // Отдельный набор аналитики с числами макета включается только явным выбором теста
  // (`?analytics=demo`), а не для всего демонстрационного стенда.
  const analyticsDemoEnabled = useMemo(
    () =>
      typeof window !== 'undefined' &&
      new URLSearchParams(window.location.search).get('analytics') === 'demo' &&
      new URLSearchParams(window.location.search).get('profile') !== 'empty',
    [],
  );
  const analyticsDemo = useMemo(() => (analyticsDemoEnabled ? makeAnalyticsDemo() : null), [analyticsDemoEnabled]);
  const [ws, setWs] = useState(() => store.getWorkspace());
  useEffect(() => store.subscribe((next) => setWs(next)), [store]);
  const dispatch = useCallback(
    (command: Command, options?: DispatchOptions) => store.dispatch(command, options),
    [store],
  );
  const getWorkspace = useCallback(() => store.getWorkspace(), [store]);
  // Daily purge of expired trash groups (T23).
  useEffect(() => {
    const run = () => {
      const now = new Date().toISOString();
      if (!shouldPurge(now)) return;
      void runPurgeIfDue((command) => store.dispatch(command), now);
    };
    run();
    const timer = setInterval(run, 60 * 60 * 1000);
    return () => clearInterval(timer);
  }, [store]);
  // Daily copies of the database (review #05): the same lifecycle scheduler
  // as in the desktop application, working on the demo copies.
  useBackupScheduler(true);
  // The local day of the main machine (review #03): the same focused/periodic
  // check as the desktop application, so the e2e stand can cross local midnight (R10).
  useEffect(() => {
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

  const active = ws.atomics.filter((a) => a.status !== 'closed').length;
  const [focusTaskId, setFocusTaskId] = useState<string | null>(null);
  const [focusEmployeeId, setFocusEmployeeId] = useState<string | null>(null);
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
            data-day={ws.asOfDay}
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
              focusEmployeeId={focusEmployeeId}
              onFocusHandled={() => {
                setFocusTaskId(null);
                setFocusEmployeeId(null);
              }}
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
            <Team
              ws={ws}
              dispatch={dispatch}
              onGoToPlanner={(employeeId) => {
                setFocusEmployeeId(employeeId);
                onNavigate('planner');
              }}
            />
          ) : section === 'analytics' ? (
            <Dashboard ws={analyticsDemo ?? ws} />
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
