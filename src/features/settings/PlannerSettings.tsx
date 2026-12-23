/** Planner settings: the scale, the position of the panel and the height of the rows (T33). */
import { useState } from 'react';
import type { BacklogPanelPosition, PlannerScale, Preferences } from '../../platform/preferences';
import { savePreferences } from '../../platform/preferences';

export interface PlannerSettingsProps {
  prefs: Preferences;
  onChanged: (prefs: Preferences) => void;
}

export function PlannerSettings({ prefs, onChanged }: PlannerSettingsProps) {
  const [error, setError] = useState<string | null>(null);

  const save = async (patch: Partial<Preferences['planner']>) => {
    const result = await savePreferences({ planner: { ...prefs.planner, ...patch } });
    if (!result.ok) {
      setError(result.error.message);
      return;
    }
    setError(null);
    onChanged(result.value);
  };

  return (
    <section className="settings-panel" data-testid="settings-planner">
      <h3>Планировщик</h3>
      <div className="settings-card settings-single-column">
      <h4>Отображение</h4>
      <label className="settings-field">
        Масштаб
        <select
          className="select"
          data-testid="settings-planner-scale"
          value={prefs.planner.scale}
          onChange={(e) => void save({ scale: e.target.value as PlannerScale })}
        >
          <option value="2">Два месяца</option>
          <option value="1">Один месяц</option>
        </select>
      </label>
      <label className="settings-field">
        Панель «Без плана»
        <select
          className="select"
          data-testid="settings-planner-panel"
          value={prefs.planner.backlogPanel}
          onChange={(e) => void save({ backlogPanel: e.target.value as BacklogPanelPosition })}
        >
          <option value="bottom">Снизу</option>
          <option value="side">Справа</option>
        </select>
      </label>
      <label className="settings-field">
        <span>Высота строк: <output>{prefs.planner.rowHeight}</output> пкс</span>
        <input
          type="range"
          className="settings-range"
          aria-label="Высота строк"
          data-testid="settings-planner-row-height"
          min={36}
          max={120}
          step={4}
          value={prefs.planner.rowHeight}
          onChange={(e) => void save({ rowHeight: Number(e.target.value) })}
        />
        <small>От 36 до 120 пкс</small>
      </label>
      {error ? <p className="form-error">{error}</p> : null}
      </div>
    </section>
  );
}
