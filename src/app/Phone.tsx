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
import { PhoneAnalytics, PhoneMore, PhoneTasks, PhoneTeam } from '../features/phone/Sections';
import { formatLastSuccess } from '../features/phone/lastSuccess';
import { mondayOf, type PhoneView } from '../features/phone/grid';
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
  const [busy, setBusy] = useState(false);
  const [syncError, setSyncError] = useState<string | null>(null);
  const [syncNotice, setSyncNotice] = useState<string | null>(null);
  const [needGenerationConfirm, setNeedGenerationConfirm] = useState(false);

  const ws = isInjected ? injected : copyWs;
  // The day comes from the snapshot until the user chooses it explicitly; an
  // explicit choice is kept across the next snapshots (review #39).
  const day: DateOnly = config.day ?? (isInjected ? ws?.asOfDay : copyAsOfDay ?? ws?.asOfDay) ?? '';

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
              setCopyWs(next.payload && typeof next.payload === 'object' ? (next.payload as Workspace) : null);
              setCopyAsOfDay(next.asOfDay ?? null);
              setRealLastSuccess(result.value.lastSuccessAt);
              setPaired(true);
              setNeedGenerationConfirm(false);
              setSyncNotice(`Копия обновлена, ревизия ${result.value.rev}`);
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

  const persistConfig = useCallback(
    (patch: Partial<PhoneConfig>): PhoneConfig => {
      if (isInjected) {
        const next = writeConfig(patch);
        setConfig(next);
        return next;
      }
      const next = { ...config, ...patch };
      setConfig(next);
      void phoneBridge
        .saveConfig(patch)
        .then((saved) => {
          if (mounted.current) setConfig(saved);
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
      persistConfig({ view });
    },
    [persistConfig],
  );

  const setDay = useCallback(
    (next: DateOnly) => {
      persistConfig({ day: next });
    },
    [persistConfig],
  );

  const setEmployee = useCallback(
    (employeeId: string) => {
      persistConfig({ employeeId });
    },
    [persistConfig],
  );

  const setTheme = useCallback(
    (theme: PhoneConfig['theme']) => {
      persistConfig({ theme });
    },
    [persistConfig],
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

  const from = mondayOf(day);
  const to = addDays(from, 6);
  const baseFrom = addDays(from, -7);
  const baseTo = addDays(to, -7);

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
        <PhoneTaskReader ws={ws} taskId={openTaskId} onClose={() => setOpenTaskId(null)} />
      ) : (
        <>
          {section === 'plan' ? (
            <PhonePlanner
              ws={ws}
              view={config.view}
              day={day}
              employeeId={config.employeeId}
              onViewChange={setView}
              onDayChange={setDay}
              onEmployeeChange={setEmployee}
              onOpenTask={setOpenTaskId}
            />
          ) : null}
          {section === 'tasks' ? <PhoneTasks ws={ws} onOpenTask={setOpenTaskId} /> : null}
          {section === 'team' ? <PhoneTeam ws={ws} day={day} /> : null}
          {section === 'analytics' ? (
            <PhoneAnalytics ws={ws} from={from} to={to} baseFrom={baseFrom} baseTo={baseTo} />
          ) : null}
          {section === 'more' ? (
            <PhoneMore
              ws={ws}
              lastSuccessAt={effectiveLastSuccess}
              theme={config.theme}
              onThemeChange={setTheme}
              onRefresh={() => void refreshMain()}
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
            onClick={() => setSection(item.id)}
          >
            {item.label}
          </button>
        ))}
      </nav>
    </main>
  );
}

function addDays(day: DateOnly, offset: number): DateOnly {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + offset);
  return date.toISOString().slice(0, 10);
}
