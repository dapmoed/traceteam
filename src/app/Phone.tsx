/**
 * The phone application: reading only (C6, T37).
 *
 * The phone shows the last successfully received copy. The first run without
 * data leads to the pairing; the next run without the network opens the
 * reading. There is no command of a work mutation: the copy is replaced, never
 * edited.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import type { DateOnly, Workspace } from '../domain/model';
import {
  readConfig,
  readWorkspace,
  writeConfig,
  type PhoneConfig,
} from '../platform/phoneStore';
import { PhonePlanner } from '../features/phone/Planner';
import { PhoneTaskReader } from '../features/phone/TaskReader';
import { PhoneAnalytics, PhoneMore, PhoneTasks, PhoneTeam } from '../features/phone/Sections';
import { PhoneSyncStatus } from '../features/phone/SyncStatus';
import { mondayOf, type PhoneView } from '../features/phone/grid';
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
}

export function Phone({ ws: injected, lastSuccessAt = null, onRefresh, onPair }: PhoneProps) {
  const stored = useMemo(() => readWorkspace(), []);
  const ws = injected ?? stored;
  const [config, setConfig] = useState<PhoneConfig>(() => readConfig());
  const [section, setSection] = useState<PhoneSection>('plan');
  const [openTaskId, setOpenTaskId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const day: DateOnly = config.day ?? ws?.asOfDay ?? '2026-12-09';

  // The choice of the employee and of the day survives the rotation and the
  // change of the view.
  useEffect(() => {
    if (!config.day) writeConfig({ day });
  }, [config.day, day]);

  const setView = useCallback((view: PhoneView) => {
    setConfig(writeConfig({ view }));
  }, []);

  const setDay = useCallback((next: DateOnly) => {
    setConfig(writeConfig({ day: next }));
  }, []);

  const setEmployee = useCallback((employeeId: string) => {
    setConfig(writeConfig({ employeeId }));
  }, []);

  const setTheme = useCallback((theme: PhoneConfig['theme']) => {
    setConfig(writeConfig({ theme }));
    if (typeof document !== 'undefined') {
      document.documentElement.dataset.theme = theme === 'system' ? 'light' : theme;
    }
  }, []);

  const refresh = useCallback(async () => {
    if (!onRefresh) return;
    setBusy(true);
    try {
      await onRefresh();
    } finally {
      setBusy(false);
    }
  }, [onRefresh]);

  if (!ws) {
    return (
      <main className="phone-root" data-testid="phone-root">
        <header className="phone-header">
          <h1>TraceTeam</h1>
          <span className="badge-readonly">Просмотр</span>
        </header>
        <PhoneSyncStatus
          lastSuccessAt={lastSuccessAt}
          hasCopy={false}
          onRefresh={refresh}
          onPair={onPair}
          busy={busy}
        />
        <p className="phone-empty">
          Локальной копии пока нет. Сопрягите телефон с компьютером, чтобы получить данные.
        </p>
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
              lastSuccessAt={lastSuccessAt}
              theme={config.theme}
              onThemeChange={setTheme}
              onRefresh={refresh}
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
