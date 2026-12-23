/** Jira base URL settings and extension state (T12). No Jira API requests. */
import { useState } from 'react';
import type { Workspace } from '../../domain/model';
import type { DispatchCommand } from '../team/EmployeeForm';
import { formatIssue, normalizeJiraBase, parseIssue } from '../../integrations/jiraLink';
import { deferredExtensions, listExtensions } from '../../integrations/registry';

export interface JiraProps {
  ws: Workspace;
  dispatch: DispatchCommand;
}

export function Jira({ ws, dispatch }: JiraProps) {
  const [value, setValue] = useState(ws.settings.jiraBaseUrl);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);

  const save = async (raw: string) => {
    const check = normalizeJiraBase(raw);
    if (!check.ok) {
      setError(check.error.message);
      return;
    }
    const res = await dispatch({ type: 'setField', entity: 'setting', id: 'workspace-settings', field: 'jiraBaseUrl', value: check.value });
    if (!res.ok) {
      setError(res.error.message);
      return;
    }
    setError(null);
    setValue(check.value);
    setSaved(check.value);
  };

  const base = ws.settings.jiraBaseUrl;
  const previewKey = parseIssue('ABC-125', base) ?? 'ABC-125';
  let preview = '';
  if (base) {
    try {
      preview = formatIssue(previewKey, base);
    } catch {
      preview = '';
    }
  }

  return (
    <section className="panel jira-settings" data-testid="jira-settings">
      <h2>Jira</h2>
      <p className="muted">Указывается базовый адрес одного сервера. Приложение не выполняет API-запросы к Jira.</p>
      <div className="settings-card jira-address"><h3>Базовый адрес Jira</h3>
      <label className="settings-field">
        Базовый адрес Jira
        <input
          data-testid="jira-base-url"
          value={value}
          onChange={(e) => setValue(e.target.value)}
          onBlur={(e) => void save(e.target.value)}
          placeholder="https://jira.example.org"
        />
      </label>
      <button type="button" className="btn btn-primary" data-testid="jira-save" onClick={() => void save(value)}>
        Сохранить адрес
      </button>
      {error ? (
        <p className="form-error" role="alert" data-testid="jira-error">
          {error}
        </p>
      ) : null}
      {saved !== null && !error ? (
        <p data-testid="jira-saved" className="muted">
          {saved === '' ? 'Адрес Jira очищен' : `Сохранено: ${saved}`}
        </p>
      ) : null}
      {base ? (
        <p data-testid="jira-preview">
          Пример ссылки: <code>{preview}</code>
        </p>
      ) : (
        <p data-testid="jira-empty" className="muted">
          Jira не настроена — ссылки не формируются.
        </p>
      )}
      <p data-testid="jira-no-api" className="muted">
        API-запросы к Jira не выполняются, синхронизация задач отключена.
      </p>
      </div>

      <div className="settings-card jira-extensions"><h3>Расширения</h3>
      <ul data-testid="jira-extensions">
        {listExtensions().map((ext) => (
          <li key={ext.id} data-testid={`extension-${ext.id}`}>
            {ext.name} — встроенный адаптер
          </li>
        ))}
        {deferredExtensions().map((ext) => (
          <li key={ext.id} data-testid={`extension-${ext.id}`} className="muted">
            {ext.name} — {ext.description}
          </li>
        ))}
      </ul>
      </div>
    </section>
  );
}
