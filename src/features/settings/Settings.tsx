/** Settings screen: the twelve sections in the side menu (T33). */
import { useEffect, useMemo, useState } from 'react';
import type { Workspace } from '../../domain/model';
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
}

export function Settings({ ws, dispatch, now }: SettingsProps) {
  const [section, setSection] = useState<SettingsSection>('general');
  const [prefs, setPrefs] = useState<Preferences>(() => loadPreferences());
  const dispatchRef = dispatch;

  // The preferences of the device are read once and updated after a change.
  useEffect(() => {
    const reload = () => setPrefs(loadPreferences());
    window.addEventListener('traceteam.preferences', reload);
    return () => window.removeEventListener('traceteam.preferences', reload);
  }, []);

  const content = useMemo(() => {
    switch (section) {
      case 'general':
        return <General prefs={prefs} onChanged={setPrefs} />;
      case 'planner':
        return <PlannerSettings prefs={prefs} onChanged={setPrefs} />;
      case 'colors':
        return <Colors ws={ws} prefs={prefs} onChanged={setPrefs} />;
      case 'calendar':
        return <Calendar ws={ws} dispatch={dispatchRef} />;
      case 'directories':
        return <Directories ws={ws} dispatch={dispatchRef} />;
      case 'templates':
        return <Templates ws={ws} dispatch={dispatchRef} />;
      case 'jira':
        return <Jira ws={ws} dispatch={dispatchRef} />;
      case 'trash':
        return <Trash ws={ws} dispatch={dispatchRef} now={now} />;
      case 'extensions':
        return <Extensions />;
      case 'backup':
        return <Backup prefs={prefs} onChanged={setPrefs} today={now?.slice(0, 10)} />;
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
  }, [dispatchRef, now, prefs, section, ws]);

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
