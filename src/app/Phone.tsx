/**
 * The phone application: reading only (C6, T37, T06).
 *
 * The phone shows the last successfully received copy. The first run without
 * data leads to the pairing; the next run without the network opens the
 * reading. There is no command of a work mutation: the copy is replaced, never
 * edited.
 *
 * The real branch reads the copy, the configuration and the last receipt
 * moment through the phone bridge (native storage on the device, browser
 * storage on the stand), polls at open, on return, manually and every 60
 * seconds while the application is active, and never runs two transfers at
 * once (review #06, #39).
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { DateOnly, Workspace } from '../domain/model';
import { err, ok } from '../application/contracts';
import {
  readConfig,
  readWorkspace,
  writeConfig,
  currentPhoneBridge,
  type PhoneBridge,
  type PhoneConfig,
} from '../platform/phoneStore';
import type { DeviceSummary, SyncBridge } from '../platform/iosSync';
import { PhonePlanner } from '../features/phone/Planner';
import { PhoneTaskReader } from '../features/phone/TaskReader';
import { Pair } from '../features/phone/Pair';
import {
  PhoneAnalytics,
  PhoneMore,
  PhoneTasks,
  PhoneTeam,
  phoneAnalyticsDefault,
  type PhoneAnalyticsState,
} from '../features/phone/Sections';
import type { RegisterFilters } from '../domain/taskQuery';
import { formatLastSuccess } from '../features/phone/lastSuccess';
import { stepAnchor, type PhoneView } from '../features/phone/grid';
import { openJiraIssue } from '../platform/tauri';
import { applyTheme, resolveTheme } from './theme';
import './phone.css';

export type PhoneSection = 'plan' | 'tasks' | 'team' | 'analytics' | 'more';

export const PHONE_SECTIONS: Array<{ id: PhoneSection; label: string }> = [
  { id: 'plan', label: 'План' },
  { id: 'tasks', label: 'Задачи' },
  { id: 'team', label: 'Команда' },
  { id: 'analytics', label: 'Аналитика' },
  { id: 'more', label: 'Ещё' },
];

export interface PhoneProps {
  /** The set of the stand; the real phone reads the local copy. */
  ws?: Workspace | null;
  /** The moment of the last successful exchange in seconds since the epoch. */
  lastSuccessAt?: number | null;
  onRefresh?: () => Promise<void>;
  onPair?: () => void;
  /** The bridge of the real phone; the tests inject a controlled one. */
  bridge?: PhoneBridge;
}

export function Phone({ ws: injected, lastSuccessAt = null, onRefresh, onPair, bridge }: PhoneProps) {
  const isInjected = injected !== undefined;
  const phoneBridge = useMemo(() => bridge ?? currentPhoneBridge(), [bridge]);
  const stored = useMemo(() => (isInjected ? null : readWorkspace()), [isInjected]);
  const mounted = useRef(true);
  const inFlight = useRef<Promise<void> | null>(null);
  const acceptPending = useRef(false);
  const openPolled = useRef(false);

  const [config, setConfig] = useState<PhoneConfig>(() => readConfig());
  const [copyWs, setCopyWs] = useState<Workspace | null>(stored);
  const [copyAsOfDay, setCopyAsOfDay] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(isInjected);
  const [paired, setPaired] = useState(false);
  const [realLastSuccess, setRealLastSuccess] = useState<number | null>(lastSuccessAt);
  const [screen, setScreen] = useState<'main' | 'pair'>('main');
  const [section, setSection] = useState<PhoneSection>('plan');
  const [openTaskId, setOpenTaskId] = useState<string | null>(null);
  // The query of the registry lives above the section: it survives the return
  // from the card and the switch of the sections (R21).
  const [tasksSearch, setTasksSearch] = useState('');
  const [registerFilters, setRegisterFilters] = useState<RegisterFilters>({
    employeeId: null,
    roleId: null,
    workTypeId: null,
    status: null,
  });
  // The analytics state lives above the section and survives the switch (R23).
  const [analyticsState, setAnalyticsState] = useState<PhoneAnalyticsState | null>(null);
  const [jiraError, setJiraError] = useState<string | null>(null);
  const sectionScroll = useRef<Record<string, number>>({});
  const [busy, setBusy] = useState(false);
  const [syncError, setSyncError] = useState<string | null>(null);
  const [syncNotice, setSyncNotice] = useState<string | null>(null);
  const [needGenerationConfirm, setNeedGenerationConfirm] = useState(false);

  const ws = isInjected ? injected : copyWs;
  // The day comes from the snapshot until the user chooses it explicitly; an
  // explicit choice is kept across the next snapshots (review #39).
  const snapshotDay: DateOnly =
    (isInjected ? ws?.asOfDay : copyAsOfDay ?? ws?.asOfDay) ?? '';
  const day: DateOnly = config.day ?? snapshotDay;
  // The visible interval has its own anchor: moving the period does not change
  // the chosen day and choosing a day inside the interval keeps the period (R16).
  const anchor: DateOnly = config.anchor ?? day;

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  // The system theme is followed until the user chooses another one; the
  // choice of "system" follows the dark mode of the device (review #39).
  useEffect(() => {
    const media =
      typeof window !== 'undefined' && typeof window.matchMedia === 'function'
        ? window.matchMedia('(prefers-color-scheme: dark)')
        : null;
    const apply = () => applyTheme(resolveTheme(config.theme, media?.matches ?? false));
    apply();
    if (config.theme !== 'system' || !media) return;
    media.addEventListener?.('change', apply);
    return () => media.removeEventListener?.('change', apply);
  }, [config.theme]);

  // The first load of the real phone: the stored copy, the configuration and
  // the moment of the last successful receipt.
  useEffect(() => {
    if (isInjected) return;
    let alive = true;
    void phoneBridge
      .load()
      .then((state) => {
        if (!alive) return;
        setCopyWs(state.copy?.payload && typeof state.copy.payload === 'object' ? (state.copy.payload as Workspace) : null);
        setCopyAsOfDay(state.copy?.asOfDay ?? null);
        setConfig(state.config);
        setRealLastSuccess(state.lastSuccessAt);
        setPaired(state.paired);
        setLoaded(true);
      })
      .catch((e) => {
        if (!alive) return;
        setSyncError(e instanceof Error ? e.message : 'Не удалось прочитать локальную копию');
        setLoaded(true);
      });
    return () => {
      alive = false;
    };
  }, [isInjected, phoneBridge]);

  const refreshCopy = useCallback(
    (acceptGeneration = false): Promise<void> => {
      if (isInjected) return Promise.resolve();
      // A confirmation requested while a transfer is running must not be lost:
      // the accepting transfer starts right after the current one.
      if (acceptGeneration) acceptPending.current = true;
      // No concurrent transfers: the repeated request joins the running one.
      if (inFlight.current) return inFlight.current;
      const run = (async () => {
        if (!mounted.current) return;
        setBusy(true);
        // The shown message stays until the result arrives: clearing it at the
        // start of a background refresh moves the layout under the finger and
        // the first tap on the phone after an error is lost.
        try {
          for (;;) {
            const accept = acceptPending.current;
            acceptPending.current = false;
            const result = await phoneBridge.refresh(accept);
            if (!mounted.current) return;
            if (result.ok) {
              const next = result.value.copy;
              if (result.value.changed && next) {
                setCopyWs(next.payload && typeof next.payload === 'object' ? (next.payload as Workspace) : null);
                setCopyAsOfDay(next.asOfDay ?? null);
                setSyncNotice(`Копия обновлена, ревизия ${result.value.rev}`);
              } else {
                // The version did not change: the shown copy stays and no
                // body of the snapshot was transferred (R25).
                setSyncNotice(`Изменений нет, ревизия ${result.value.rev}`);
              }
              setRealLastSuccess(result.value.lastSuccessAt);
              setPaired(true);
              setNeedGenerationConfirm(false);
              setSyncError(null);
            } else {
              setSyncNotice(null);
              if (result.error.code === 'SNAPSHOT_GENERATION_CHANGED') {
                setNeedGenerationConfirm(true);
              } else {
                setNeedGenerationConfirm(false);
              }
              setSyncError(result.error.message);
            }
            if (!acceptPending.current) break;
          }
        } catch (e) {
          if (!mounted.current) return;
          setSyncNotice(null);
          setNeedGenerationConfirm(false);
          setSyncError(e instanceof Error ? e.message : 'Не удалось получить копию');
        } finally {
          acceptPending.current = false;
          if (mounted.current) setBusy(false);
          inFlight.current = null;
        }
      })();
      inFlight.current = run;
      return run;
    },
    [isInjected, phoneBridge],
  );

  // Poll at open: the first load of the paired phone requests the fresh copy.
  useEffect(() => {
    if (isInjected || !loaded || !phoneBridge.available || openPolled.current) return;
    openPolled.current = true;
    if (paired) void refreshCopy(false);
  }, [isInjected, loaded, paired, phoneBridge.available, refreshCopy]);

  // Poll on return to the active application.
  useEffect(() => {
    if (isInjected || !loaded || !phoneBridge.available || !paired) return;
    const onReturn = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      void refreshCopy(false);
    };
    document.addEventListener('visibilitychange', onReturn);
    window.addEventListener('focus', onReturn);
    window.addEventListener('pageshow', onReturn);
    return () => {
      document.removeEventListener('visibilitychange', onReturn);
      window.removeEventListener('focus', onReturn);
      window.removeEventListener('pageshow', onReturn);
    };
  }, [isInjected, loaded, phoneBridge.available, paired, refreshCopy]);

  // Poll every 60 seconds while the application is active.
  useEffect(() => {
    if (isInjected || !loaded || !phoneBridge.available || !paired) return;
    const id = window.setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      void refreshCopy(false);
    }, 60_000);
    return () => window.clearInterval(id);
  }, [isInjected, loaded, phoneBridge.available, paired, refreshCopy]);

  // The changes of the configuration are applied to the last known state and
  // are numbered: an old answer does not overwrite a newer choice (F07).
  const configVersion = useRef(0);
  const optimisticConfig = useRef<PhoneConfig | null>(null);

  const persistConfig = useCallback(
    (patch: Partial<PhoneConfig>): PhoneConfig => {
      if (isInjected) {
        const next = writeConfig(patch);
        setConfig(next);
        return next;
      }
      const base = optimisticConfig.current ?? config;
      const next = { ...base, ...patch };
      optimisticConfig.current = next;
      const version = ++configVersion.current;
      setConfig(next);
      void phoneBridge
        .saveConfig(patch)
        .then((saved) => {
          if (!mounted.current) return;
          if (configVersion.current !== version) return;
          optimisticConfig.current = saved;
          setConfig(saved);
        })
        .catch((e) => {
          if (mounted.current) {
            setSyncError(e instanceof Error ? e.message : 'Настройки телефона не сохранены');
          }
        });
      return next;
    },
    [config, isInjected, phoneBridge],
  );

  const setView = useCallback(
    (view: PhoneView) => {
      // The week and the calendar of a person are opened on the selected day:
      // the view and the anchor are sent as one change (F09).
      if (view !== config.view && (view === 'week' || view === 'employee') && config.day) {
        persistConfig({ view, anchor: config.day });
        return;
      }
      persistConfig({ view });
    },
    [config.day, config.view, persistConfig],
  );

  const setDay = useCallback(
    (next: DateOnly) => {
      persistConfig({ day: next, anchor });
    },
    [anchor, persistConfig],
  );

  const pickEmployeeDay = useCallback(
    (employeeId: string, next: DateOnly) => {
      persistConfig({ employeeId, day: next, anchor });
    },
    [anchor, persistConfig],
  );

  const shiftPeriod = useCallback(
    (direction: -1 | 1) => {
      persistConfig({ anchor: stepAnchor(config.view, anchor, direction) });
    },
    [anchor, config.view, persistConfig],
  );

  const goSnapshotDay = useCallback(() => {
    persistConfig({ day: snapshotDay, anchor: snapshotDay });
  }, [persistConfig, snapshotDay]);

  const setEmployee = useCallback(
    (employeeId: string) => {
      // The saved person is not in the current snapshot any more: the choice
      // is dropped and the user is asked to choose another one (F10).
      persistConfig({ employeeId: employeeId || null });
    },
    [persistConfig],
  );

  // The saved person disappeared from the snapshot: the choice is reset, the
  // day and the period stay (F10).
  useEffect(() => {
    if (!config.employeeId || !ws) return;
    if (ws.employees.some((employee) => employee.id === config.employeeId)) return;
    // The reset is scheduled outside the body of the effect: the state of the
    // screen is not changed synchronously while the effect runs (F10).
    const timer = setTimeout(() => persistConfig({ employeeId: null }), 0);
    return () => clearTimeout(timer);
  }, [config.employeeId, persistConfig, ws]);

  const setTheme = useCallback(
    (theme: PhoneConfig['theme']) => {
      persistConfig({ theme });
    },
    [persistConfig],
  );

  const openTask = useCallback(
    (taskId: string) => {
      if (typeof window !== 'undefined') sectionScroll.current[section] = window.scrollY;
      setJiraError(null);
      setOpenTaskId(taskId);
    },
    [section],
  );

  const closeTask = useCallback(() => {
    setJiraError(null);
    setOpenTaskId(null);
  }, []);

  const goSection = useCallback(
    (next: PhoneSection) => {
      if (!openTaskId && typeof window !== 'undefined') {
        sectionScroll.current[section] = window.scrollY;
      }
      setJiraError(null);
      setOpenTaskId(null);
      setSection(next);
    },
    [openTaskId, section],
  );

  // The new section is shown at its saved position; an opened card starts at
  // the top of the screen (R21).
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.scrollTo !== 'function') return;
    const target = openTaskId ? 0 : sectionScroll.current[section] ?? 0;
    if (target === window.scrollY) return;
    try {
      window.scrollTo(0, target);
    } catch {
      // The scroll is not available in the environment of the test.
    }
  }, [openTaskId, section]);

  const openJira = useCallback(
    (key: string) => {
      setJiraError(null);
      const run = isInjected
        ? openJiraIssue(ws?.settings?.jiraBaseUrl ?? '', key)
        : phoneBridge.openJiraIssue(key);
      void run
        .then((result) => {
          if (!mounted.current) return;
          if (!result.ok) setJiraError(result.error.message);
        })
        .catch((e) => {
          if (!mounted.current) return;
          setJiraError(
            e instanceof Error ? e.message : 'Не удалось открыть ссылку в браузере',
          );
        });
    },
    [isInjected, phoneBridge, ws],
  );

  const refreshInjected = useCallback(async () => {
    if (!onRefresh) return;
    setBusy(true);
    try {
      await onRefresh();
    } finally {
      if (mounted.current) setBusy(false);
    }
  }, [onRefresh]);

  const refreshMain = useCallback(async () => {
    if (isInjected) {
      await refreshInjected();
      return;
    }
    await refreshCopy(false);
  }, [isInjected, refreshCopy, refreshInjected]);

  const phoneSync = useMemo<SyncBridge>(
    () => ({
      startPairing: async () =>
        err({ code: 'NOT_PHONE', message: 'QR-код создаётся на компьютере', retryable: false }),
      listDevices: async () => ok([]),
      revokeDevice: async () => ok(false),
      stop: async () => ok(undefined),
      pair: (qr: string, expectedServerId?: string | null) => phoneBridge.pair(qr, expectedServerId),
    }),
    [phoneBridge],
  );

  const handlePaired = useCallback(
    async (_device: DeviceSummary) => {
      setPaired(true);
      setScreen('main');
      await refreshCopy(false);
    },
    [refreshCopy],
  );

  const effectiveLastSuccess = isInjected ? lastSuccessAt : realLastSuccess;

  if (!isInjected && !loaded) {
    return (
      <main className="phone-root" data-testid="phone-root">
        <header className="phone-header">
          <h1>TraceTeam</h1>
          <span className="badge-readonly">Просмотр</span>
        </header>
        <p className="phone-empty" data-testid="phone-loading">
          Загрузка локальной копии…
        </p>
      </main>
    );
  }

  // The pairing screen is reachable both from the empty phone and from the
  // stored copy: a lost pairing session (for example after an app update) is
  // restored without deleting the copy.
  if (!isInjected && screen === 'pair') {
    return (
      <main className="phone-root" data-testid="phone-root">
        <header className="phone-header">
          <h1>TraceTeam</h1>
          <span className="badge-readonly">Просмотр</span>
        </header>
        <Pair
          sync={phoneSync}
          scanQr={() => phoneBridge.scanQr()}
          phone
          onPaired={handlePaired}
          onCancel={() => setScreen('main')}
        />
      </main>
    );
  }

  if (!ws) {
    return (
      <main className="phone-root" data-testid="phone-root">
        <header className="phone-header">
          <h1>TraceTeam</h1>
          <span className="badge-readonly">Просмотр</span>
        </header>
        <section className="phone-empty-block" data-testid="phone-empty">
          <p className="phone-empty">
            Локальной копии пока нет. Сопрягите телефон с компьютером, чтобы получить данные.
          </p>
          <button
            type="button"
            className="btn"
            data-testid="phone-sync-pair"
            disabled={busy}
            onClick={() => {
              if (isInjected) onPair?.();
              else setScreen('pair');
            }}
          >
            Сопрячь с компьютером
          </button>
          {syncNotice ? <p data-testid="phone-sync-notice">{syncNotice}</p> : null}
          {syncError ? (
            <p className="form-error" role="alert" data-testid="phone-sync-error">
              {syncError}
            </p>
          ) : null}
        </section>
      </main>
    );
  }

  const effectiveAnalytics = analyticsState ?? phoneAnalyticsDefault(day);

  return (
    <main className="phone-root" data-testid="phone-root">
      <header className="phone-header">
        <h1>TraceTeam</h1>
        <span className="badge-readonly">Просмотр</span>
      </header>

      <p className="muted phone-last-success" data-testid="phone-last-success">
        Последний успешный обмен: {formatLastSuccess(effectiveLastSuccess)}
      </p>

      {!isInjected && (syncError || syncNotice || needGenerationConfirm || !paired) ? (
        <section className="phone-sync-messages" data-testid="phone-sync-messages">
          {!paired ? (
            <>
              <p className="form-error" role="alert" data-testid="phone-sync-unpaired">
                Сопряжение с компьютером потеряно. Сопрягите телефон заново, чтобы получать свежие данные.
              </p>
              <button
                type="button"
                className="btn"
                data-testid="phone-pair-again"
                disabled={busy}
                onClick={() => setScreen('pair')}
              >
                Сопрячь с компьютером
              </button>
            </>
          ) : null}
          {syncNotice ? <p data-testid="phone-sync-notice">{syncNotice}</p> : null}
          {syncError ? (
            <p className="form-error" role="alert" data-testid="phone-sync-error">
              {syncError}
            </p>
          ) : null}
          {needGenerationConfirm ? (
            <button
              type="button"
              className="btn"
              data-testid="phone-confirm-generation"
              onClick={() => void refreshCopy(true)}
            >
              Подтвердить новое поколение
            </button>
          ) : null}
        </section>
      ) : null}

      {openTaskId ? (
        <PhoneTaskReader
          ws={ws}
          taskId={openTaskId}
          onClose={closeTask}
          onOpenJira={openJira}
          jiraError={jiraError}
        />
      ) : (
        <>
          {section === 'plan' ? (
            <PhonePlanner
              ws={ws}
              view={config.view}
              day={day}
              anchor={anchor}
              snapshotDay={snapshotDay}
              employeeId={config.employeeId}
              onViewChange={setView}
              onDayChange={setDay}
              onPickDay={pickEmployeeDay}
              onShiftPeriod={shiftPeriod}
              onToday={goSnapshotDay}
              onEmployeeChange={setEmployee}
              onOpenTask={openTask}
            />
          ) : null}
          {section === 'tasks' ? (
            <PhoneTasks
              ws={ws}
              search={tasksSearch}
              onSearchChange={setTasksSearch}
              filters={registerFilters}
              onFiltersChange={setRegisterFilters}
              onOpenTask={openTask}
            />
          ) : null}
          {section === 'team' ? <PhoneTeam ws={ws} day={day} onToday={goSnapshotDay} /> : null}
          {section === 'analytics' ? (
            <PhoneAnalytics
              ws={ws}
              state={effectiveAnalytics}
              onChange={setAnalyticsState}
            />
          ) : null}
          {section === 'more' ? (
            <PhoneMore
              ws={ws}
              lastSuccessAt={effectiveLastSuccess}
              theme={config.theme}
              onThemeChange={setTheme}
              onRefresh={() => void refreshMain()}
              onPairAgain={!isInjected && paired ? () => setScreen('pair') : undefined}
              busy={busy}
            />
          ) : null}
        </>
      )}

      <nav className="phone-nav" aria-label="Разделы телефона" data-testid="phone-nav">
        {PHONE_SECTIONS.map((item) => (
          <button
            key={item.id}
            type="button"
            className={`phone-nav-item${item.id === section ? ' is-active' : ''}`}
            aria-current={item.id === section ? 'page' : undefined}
            data-testid={`phone-nav-${item.id}`}
            onClick={() => goSection(item.id)}
          >
            {item.label}
          </button>
        ))}
      </nav>
    </main>
  );
}
