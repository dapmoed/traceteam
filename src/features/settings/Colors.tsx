/** Color scheme: the statuses, the work types, the weekends and the holidays (T33). */
import { useState } from 'react';
import type { Workspace } from '../../domain/model';
import type { Preferences } from '../../platform/preferences';
import { savePreferences } from '../../platform/preferences';

export interface ColorsProps {
  ws: Workspace;
  prefs: Preferences;
  onChanged: (prefs: Preferences) => void;
}

const STATUS_LABELS: Record<string, string> = {
  open: 'Открыто',
  analyst: 'Аналитика',
  dev: 'Разработка',
  test: 'Тестирование',
  review: 'Ревью',
  paused: 'На паузе',
  closed: 'Закрыто',
};

export function Colors({ ws, prefs, onChanged }: ColorsProps) {
  const [error, setError] = useState<string | null>(null);

  const save = async (colors: Partial<Preferences['colors']>) => {
    const result = await savePreferences({ colors: { ...prefs.colors, ...colors } });
    if (!result.ok) {
      setError(result.error.message);
      return;
    }
    setError(null);
    onChanged(result.value);
  };

  return (
    <section className="settings-panel" data-testid="settings-colors">
      <h3>Цветовая схема</h3>
      <div className="settings-card"><h4>Статусы</h4>
      <div className="settings-colors">
        {Object.entries(STATUS_LABELS).map(([id, label]) => (
          <label key={id} className="settings-color">
            <span>{label}</span>
            <input
              type="color"
              data-testid={`settings-color-status-${id}`}
              value={prefs.colors.status[id] ?? '#98A6B6'}
              onChange={(e) => void save({ status: { ...prefs.colors.status, [id]: e.target.value } })}
            />
          </label>
        ))}
      </div></div>
      <div className="settings-card"><h4>Типы работ</h4><div className="settings-colors">
        {ws.workTypes.map((workType) => (
          <label key={workType.id} className="settings-color">
            <span>{workType.name}</span>
            <input
              type="color"
              data-testid={`settings-color-worktype-${workType.name}`}
              value={prefs.colors.workTypes[workType.id] ?? workType.color}
              onChange={(e) =>
                void save({ workTypes: { ...prefs.colors.workTypes, [workType.id]: e.target.value } })
              }
            />
          </label>
        ))}
      </div></div>
      <div className="settings-card"><h4>Календарь</h4><div className="settings-colors">
        <label className="settings-color">
          <span>Выходные</span>
          <input
            type="color"
            data-testid="settings-color-weekend"
            value={prefs.colors.weekend}
            onChange={(e) => void save({ weekend: e.target.value })}
          />
        </label>
        <label className="settings-color">
          <span>Праздники</span>
          <input
            type="color"
            data-testid="settings-color-holiday"
            value={prefs.colors.holiday}
            onChange={(e) => void save({ holiday: e.target.value })}
          />
        </label>
      </div>
      </div>
      {error ? <p className="form-error">{error}</p> : null}
    </section>
  );
}
