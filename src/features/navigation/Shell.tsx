import { useEffect, useState, type ReactNode } from 'react';
import { applyTheme, resolveTheme, type ThemeChoice } from '../../app/theme';
import { loadPreferences, savePreferences } from '../../platform/preferences';
import { Offline } from './Offline';

export type SectionId = 'planner' | 'register' | 'daily' | 'team' | 'analytics' | 'settings';

export const NAV_ITEMS: Array<{ id: SectionId; label: string }> = [
  { id: 'planner', label: 'Планировщик' },
  { id: 'register', label: 'Все задачи' },
  { id: 'daily', label: 'Дейли' },
  { id: 'team', label: 'Команда' },
  { id: 'analytics', label: 'Аналитика' },
];

interface Prefs {
  theme: ThemeChoice;
  section: SectionId;
}

const STORAGE_KEY = 'traceteam.prefs';

function loadPrefs(): Prefs {
  // The theme of the device comes from the settings, the section is a state of
  // the window and stays in its own key.
  const theme = loadPreferences().general.theme;
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<Prefs>;
      if (parsed.theme === 'system' || parsed.theme === 'light' || parsed.theme === 'dark') {
        return {
          theme: parsed.theme,
          section: parsed.section ?? 'planner',
        };
      }
    }
  } catch {
    /* ignore corrupted local preferences */
  }
  return { theme, section: 'planner' };
}

export interface ShellContentProps {
  section: SectionId;
  onNavigate: (section: SectionId) => void;
}

export function Shell({ renderSection }: { renderSection?: (props: ShellContentProps) => ReactNode }) {
  const [initial] = useState(loadPrefs);
  const [section, setSection] = useState<SectionId>(initial.section);
  const [themeChoice, setThemeChoice] = useState<ThemeChoice>(initial.theme);
  const [darkOS, setDarkOS] = useState<boolean>(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return false;
    return window.matchMedia('(prefers-color-scheme: dark)').matches;
  });

  const resolved = resolveTheme(themeChoice, darkOS);

  useEffect(() => {
    applyTheme(resolved);
  }, [resolved]);

  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return;
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = (e: MediaQueryListEvent) => setDarkOS(e.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({ theme: themeChoice, section }));
    } catch {
      /* preferences are optional */
    }
  }, [themeChoice, section]);

  // The theme of the device can be changed in the settings: the shell follows
  // the change without a restart.
  useEffect(() => {
    const reload = () => setThemeChoice(loadPreferences().general.theme);
    window.addEventListener('traceteam.preferences', reload);
    return () => window.removeEventListener('traceteam.preferences', reload);
  }, []);

  const cycleTheme = () => {
    const next: ThemeChoice = resolved === 'dark' ? 'light' : 'dark';
    setThemeChoice(next);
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
