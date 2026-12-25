import { useEffect, useState, type ReactNode } from 'react';
import { resolveTheme, type ThemeChoice } from '../../app/theme';
import { applyPreferences, loadPreferences, savePreferences } from '../../platform/preferences';
import { usePreferences } from '../../platform/usePreferences';
import { Offline } from './Offline';

export type SectionId = 'planner' | 'register' | 'daily' | 'team' | 'analytics' | 'settings';

export const NAV_ITEMS: Array<{ id: SectionId; label: string }> = [
  { id: 'planner', label: 'Планировщик' },
  { id: 'register', label: 'Все задачи' },
  { id: 'daily', label: 'Дейли' },
  { id: 'team', label: 'Команда' },
  { id: 'analytics', label: 'Аналитика' },
];

interface ShellWindowState {
  section: SectionId;
}

const SECTION_KEY = 'traceteam.shell.prefs';
const LEGACY_SHELL_KEY = 'traceteam.prefs';
const SECTIONS: readonly SectionId[] = ['planner', 'register', 'daily', 'team', 'analytics', 'settings'];

function readSection(key: string): SectionId | null {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<ShellWindowState>;
    if (typeof parsed.section === 'string' && (SECTIONS as readonly string[]).includes(parsed.section)) {
      return parsed.section as SectionId;
    }
  } catch {
    /* ignore corrupted window state */
  }
  return null;
}

function loadSection(): SectionId {
  // The theme comes from the unified device settings; only the section is a
  // window state. The section of the older shell key is migrated once.
  return readSection(SECTION_KEY) ?? readSection(LEGACY_SHELL_KEY) ?? 'planner';
}

export interface ShellContentProps {
  section: SectionId;
  onNavigate: (section: SectionId) => void;
}

export function Shell({ renderSection }: { renderSection?: (props: ShellContentProps) => ReactNode }) {
  const prefs = usePreferences();
  const [section, setSection] = useState<SectionId>(loadSection);
  const [darkOS, setDarkOS] = useState<boolean>(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return false;
    return window.matchMedia('(prefers-color-scheme: dark)').matches;
  });

  const resolved = resolveTheme(prefs.general.theme, darkOS);

  useEffect(() => {
    applyPreferences(prefs, resolved);
  }, [prefs, resolved]);

  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return;
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = (e: MediaQueryListEvent) => setDarkOS(e.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem(SECTION_KEY, JSON.stringify({ section }));
    } catch {
      /* window state is optional */
    }
  }, [section]);

  const cycleTheme = () => {
    const next: ThemeChoice = resolved === 'dark' ? 'light' : 'dark';
    void savePreferences({ general: { ...loadPreferences().general, theme: next } });
  };

  const props: ShellContentProps = { section, onNavigate: setSection };

  return (
    <div className="shell" data-testid="shell" data-theme-active={resolved}>
      <a className="skip-link" href="#main-content">
        Перейти к содержимому
      </a>
      <header className="topbar">
        <div className="brand">
          <span className="brand-mark" aria-hidden="true" />
          TraceTeam
        </div>
        <nav className="nav" aria-label="Основные разделы">
          {NAV_ITEMS.map((item) => (
            <button
              key={item.id}
              type="button"
              className="nav-item"
              aria-current={section === item.id ? 'page' : undefined}
              onClick={() => setSection(item.id)}
              data-testid={`nav-${item.id}`}
            >
              {item.label}
            </button>
          ))}
        </nav>
        <div className="topbar-spacer" />
        <button
          type="button"
          className="topbar-action"
          aria-current={section === 'settings' ? 'page' : undefined}
          onClick={() => setSection('settings')}
          data-testid="nav-settings"
        >
          Настройки
        </button>
        <button
          type="button"
          className="theme-toggle"
          onClick={cycleTheme}
          aria-label={`Тема: ${resolved === 'dark' ? 'тёмная' : 'светлая'}. Переключить`}
          data-testid="theme-toggle"
        >
          {resolved === 'dark' ? 'Тёмная' : 'Светлая'}
        </button>
      </header>
      <main className="main" id="main-content">
        {renderSection ? renderSection(props) : <Offline {...props} />}
      </main>
    </div>
  );
}
