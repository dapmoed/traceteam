/** FS dependencies tab for the task card (T18, T21). */
import { useMemo, useState } from 'react';
import type { Workspace } from '../../domain/model';
import { scheduleWarnings } from '../../domain/dependencies';
import type { DispatchCommand } from '../team/EmployeeForm';

export interface DependenciesProps {
  ws: Workspace;
  taskId: string;
  dispatch: DispatchCommand;
  readOnly?: boolean;
  onOpenTask?: (taskId: string) => void;
}

export function Dependencies({ ws, taskId, dispatch, readOnly, onOpenTask }: DependenciesProps) {
  const [predecessorId, setPredecessorId] = useState('');
  const [successorId, setSuccessorId] = useState('');
  const [error, setError] = useState<string | null>(null);

  const task = ws.tasks.find((t) => t.id === taskId) ?? null;
  const taskLabel = (id: string): string => {
    const found = ws.tasks.find((t) => t.id === id);
    if (!found) return id;
    return found.jiraKey ? `${found.jiraKey} ${found.title}` : found.title;
  };

  const incoming = useMemo(() => ws.dependencies.filter((d) => d.successorId === taskId), [ws.dependencies, taskId]);
  const outgoing = useMemo(() => ws.dependencies.filter((d) => d.predecessorId === taskId), [ws.dependencies, taskId]);
  const candidates = useMemo(
    () => ws.tasks.filter((t) => t.kind === 'atomic' && !t.trashGroupId && t.id !== taskId),
    [ws.tasks, taskId],
  );
  const warnings = useMemo(() => scheduleWarnings(ws, taskId), [ws, taskId]);

  if (!task) {
    return (
      <p className="muted" data-testid="dependencies-empty">
        Задача не найдена
      </p>
    );
  }

  const addEdge = async (predecessor: string, successor: string) => {
    if (!predecessor || !successor) {
      setError('Выберите задачу');
      return;
    }
    const res = await dispatch({ type: 'addDependency', predecessorId: predecessor, successorId: successor });
    if (!res.ok) {
      setError(res.error.message);
      return;
    }
    setError(null);
    if (predecessor === task.id) setSuccessorId('');
    else setPredecessorId('');
  };

  const removeEdge = async (id: string) => {
    const res = await dispatch({ type: 'removeDependency', id });
    if (!res.ok) {
      setError(res.error.message);
      return;
    }
    setError(null);
  };

  return (
    <section className="dependencies-panel" data-testid="dependencies-panel">
      {warnings.length > 0 ? (
        <ul className="dependencies-warnings" data-testid="dependencies-warnings" role="status">
          {warnings.map((w, i) => (
            <li key={`${w.code}-${w.day ?? ''}-${i}`} className="form-error" data-testid={`dependency-warning-${w.code}`}>
              {w.message}
            </li>
          ))}
        </ul>
      ) : null}
      {error ? (
        <p className="form-error" role="alert" data-testid="dependencies-error">
          {error}
        </p>
      ) : null}

      <div className="dependencies-columns">
        <div data-testid="dependencies-incoming">
          <h4>Предшественники</h4>
          <ul>
            {incoming.map((dep) => (
              <li key={dep.id} data-testid={`dependency-in-${dep.predecessorId}`}>
                <button type="button" className="link-like" onClick={() => onOpenTask?.(dep.predecessorId)}>
                  {taskLabel(dep.predecessorId)}
                </button>
                {!readOnly ? (
                  <button
                    type="button"
                    data-testid={`dependency-remove-${dep.id}`}
                    onClick={() => void removeEdge(dep.id)}
                  >
                    Удалить
                  </button>
                ) : null}
              </li>
            ))}
            {incoming.length === 0 ? <li className="muted">Нет предшественников</li> : null}
          </ul>
          {!readOnly ? (
            <div className="add-row">
              <select
                data-testid="dependency-add-predecessor-select"
                aria-label="Предшественник"
                value={predecessorId}
                onChange={(e) => setPredecessorId(e.target.value)}
              >
                <option value="">Выберите предшественника</option>
                {candidates.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.jiraKey ? `${t.jiraKey} ${t.title}` : t.title}
                  </option>
                ))}
              </select>
              <button
                type="button"
                data-testid="dependency-add-predecessor"
                onClick={() => void addEdge(predecessorId, task.id)}
              >
                Добавить предшественника
              </button>
            </div>
          ) : null}
        </div>

        <div data-testid="dependencies-outgoing">
          <h4>Последующие</h4>
          <ul>
            {outgoing.map((dep) => (
              <li key={dep.id} data-testid={`dependency-out-${dep.successorId}`}>
                <button type="button" className="link-like" onClick={() => onOpenTask?.(dep.successorId)}>
                  {taskLabel(dep.successorId)}
                </button>
                {!readOnly ? (
                  <button
                    type="button"
                    data-testid={`dependency-remove-${dep.id}`}
                    onClick={() => void removeEdge(dep.id)}
                  >
                    Удалить
                  </button>
                ) : null}
              </li>
            ))}
            {outgoing.length === 0 ? <li className="muted">Нет последующих</li> : null}
          </ul>
          {!readOnly ? (
            <div className="add-row">
              <select
                data-testid="dependency-add-successor-select"
                aria-label="Преемник"
                value={successorId}
                onChange={(e) => setSuccessorId(e.target.value)}
              >
                <option value="">Выберите преемника</option>
                {candidates.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.jiraKey ? `${t.jiraKey} ${t.title}` : t.title}
                  </option>
                ))}
              </select>
              <button
                type="button"
                data-testid="dependency-add-successor"
                onClick={() => void addEdge(task.id, successorId)}
              >
                Добавить преемника
              </button>
            </div>
          ) : null}
        </div>
      </div>
    </section>
  );
}
