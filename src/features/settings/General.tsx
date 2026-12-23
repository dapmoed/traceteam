/** General settings: language, theme, date format and the first day of the week (T33). */
import { useState } from 'react';
import type { DateFormat, Preferences, ThemeChoice } from '../../platform/preferences';
import { savePreferences } from '../../platform/preferences';

export interface GeneralProps {
  prefs: Preferences;
  onChanged: (prefs: Preferences) => void;
}

const THEMES: Array<{ id: ThemeChoice; label: string }> = [
  { id: 'system', label: 'Системная тема' },
  { id: 'light', label: 'Светлая' },
  { id: 'dark', label: 'Тёмная' },
];

export function General({ prefs, onChanged }: GeneralProps) {
  const [error, setError] = useState<string | null>(null);

  const changeTheme = async (theme: ThemeChoice) => {
    const result = await savePreferences({ general: { ...prefs.general, theme } });
    if (!result.ok) {
      setError(result.error.message);
      return;
    }
    setError(null);
    onChanged(result.value);
  };

  const changeDateFormat = async (dateFormat: DateFormat) => {
    const result = await savePreferences({ general: { dateFormat } });
    if (!result.ok) { setError(result.error.message); return; }
    setError(null);
    onChanged(result.value);
  };

  return (
    <section className="settings-panel" data-testid="settings-general">
      <h3>Общие</h3>
      <div className="settings-card settings-single-column">
      <h4>Основные настройки</h4>
      <label className="settings-field">
        Язык
        <select className="select" data-testid="settings-language" value="ru" disabled>
          <option value="ru">Русский</option>
        </select>
      </label>
      <p className="muted" data-testid="settings-language-note">
        Другие языки в этой версии недоступны.
      </p>
      <label className="settings-field">
        Тема
        <select
          className="select"
          data-testid="settings-theme"
          value={prefs.general.theme}
          onChange={(e) => void changeTheme(e.target.value as ThemeChoice)}
        >
          {THEMES.map((theme) => (
            <option key={theme.id} value={theme.id}>
              {theme.label}
            </option>
          ))}
        </select>
      </label>
      <label className="settings-field">
        Формат даты
        <select className="select" data-testid="settings-date-format" value={prefs.general.dateFormat}
          onChange={(e) => void changeDateFormat(e.target.value as DateFormat)}>
          <option value="dd.MM.yyyy">ДД.ММ.ГГГГ</option>
          <option value="dd/MM/yyyy">ДД/ММ/ГГГГ</option>
          <option value="yyyy-MM-dd">ГГГГ-ММ-ДД</option>
        </select>
      </label>
      {error ? <p className="form-error">{error}</p> : null}
      </div>
    </section>
  );
}
