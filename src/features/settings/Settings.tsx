/** Settings screen: the twelve sections in the side menu (T33). */
import { useEffect, useMemo, useState } from 'react';
import type { Workspace } from '../../domain/model';
import type { Result } from '../../application/contracts';
import { loadPreferences, type Preferences } from '../../platform/preferences';
import type { DispatchCommand } from '../team/EmployeeForm';
import { Calendar } from './Calendar';
import { Directories } from './Directories';
import { Templates } from './Templates';
import { Jira } from './Jira';
import { Trash } from './Trash';
import { General } from './General';
import { PlannerSettings } from './PlannerSettings';
import { Colors } from './Colors';
import { Extensions } from './Extensions';
import { About } from './About';
import { Backup } from './Backup';
import { Sync } from './Sync';
import './settings.css';

export type SettingsSection =
  | 'general'
  | 'planner'
  | 'colors'
  | 'calendar'
  | 'directories'
  | 'templates'
  | 'jira'
  | 'sync'
  | 'backup'
  | 'trash'
  | 'extensions'
  | 'about';

/** The approved order of the sections of the menu. */
export const SETTINGS_SECTIONS: Array<{ id: SettingsSection; label: string }> = [
  { id: 'general', label: 'Общие' },
  { id: 'planner', label: 'Планировщик' },
  { id: 'colors', label: 'Цветовая схема' },
  { id: 'calendar', label: 'Рабочий календарь' },
  { id: 'directories', label: 'Справочники' },
  { id: 'templates', label: 'Шаблоны' },
  { id: 'jira', label: 'Jira' },
  { id: 'sync', label: 'Синхронизация' },
  { id: 'backup', label: 'Резервное копирование' },
  { id: 'trash', label: 'Корзина' },
  { id: 'extensions', label: 'Расширения' },
  { id: 'about', label: 'О приложении' },
];

export interface SettingsProps {
  ws: Workspace;
  dispatch: DispatchCommand;
  now?: string;
  /** Hooks of the database restore (Desktop); absent in the demonstration stand. */
  onRestoreBegin?: () => Promise<Result<void>>;
  onRestoreEnd?: () => Promise<Result<void>>;
}

export function Settings({ ws, dispatch, now, onRestoreBegin, onRestoreEnd }: SettingsProps) {
  const [section, setSection] = useState<SettingsSection>('general');
  const [prefs, setPrefs] = useState<Preferences>(() => loadPreferences());
  const dispatchRef = dispatch;
  // Forms of the previous database generation are remounted from fresh data.
  const generationKey = ws.generationId;

  // The preferences of the device are read once and updated after a change.
  useEffect(() => {
    const reload = () => setPrefs(loadPreferences());
    window.addEventListener('traceteam.preferences', reload);
    return () => window.removeEventListener('traceteam.preferences', reload);
  }, []);

  const content = useMemo(() => {
    switch (section) {
      case 'general':
        return <General key={generationKey} prefs={prefs} onChanged={setPrefs} />;
      case 'planner':
        return <PlannerSettings key={generationKey} prefs={prefs} onChanged={setPrefs} />;
      case 'colors':
        return <Colors key={generationKey} ws={ws} prefs={prefs} onChanged={setPrefs} />;
      case 'calendar':
        return <Calendar key={generationKey} ws={ws} dispatch={dispatchRef} />;
      case 'directories':
        return <Directories key={generationKey} ws={ws} dispatch={dispatchRef} />;
      case 'templates':
        return <Templates key={generationKey} ws={ws} dispatch={dispatchRef} />;
      case 'jira':
        return <Jira key={generationKey} ws={ws} dispatch={dispatchRef} />;
      case 'trash':
        return <Trash key={generationKey} ws={ws} dispatch={dispatchRef} now={now} />;
      case 'extensions':
        return <Extensions key={generationKey} />;
      case 'backup':
        // The backup screen keeps its notice after a successful restore, so it
        // resets its own confirmation state instead of remounting.
        return (
          <Backup
            prefs={prefs}
            onChanged={setPrefs}
            today={now?.slice(0, 10)}
            onRestoreBegin={onRestoreBegin}
            onRestoreEnd={onRestoreEnd}
          />
        );
      case 'sync':
        return <Sync />;
      case 'about':
        return <About />;
      default:
        return (
          <section className="settings-panel" data-testid={`settings-${section}-pending`}>
            <h3>{section}</h3>
          </section>
        );
    }
  }, [dispatchRef, generationKey, now, onRestoreBegin, onRestoreEnd, prefs, section, ws]);

  return (
    <div className="settings-screen settings-layout" data-testid="settings-screen">
      <nav className="settings-menu" aria-label="Разделы настроек" data-testid="settings-menu">
        {SETTINGS_SECTIONS.map((item) => (
          <button
            key={item.id}
            type="button"
            className={`settings-menu-item${item.id === section ? ' is-active' : ''}`}
            aria-current={item.id === section ? 'page' : undefined}
            data-testid={`settings-section-${item.id}`}
            onClick={() => setSection(item.id)}
          >
            {item.label}
          </button>
        ))}
      </nav>
      <div className="settings-content" data-testid="settings-content">
        {content}
      </div>
    </div>
  );
}
