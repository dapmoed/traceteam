/** Trash screen: removed groups, restore and retention purge (T23). */
import { useCallback, useMemo, useState } from 'react';
import { formatLocalDate } from '../../platform/displayDate';
import type { Workspace } from '../../domain/model';
import type { Command, Result } from '../../application/contracts';
import { daysLeft, groupTaskIds, restoreGroup, trashRetentionDays } from '../../application/trash';

export interface TrashProps {
  ws: Workspace;
  dispatch?: (command: Command) => Promise<Result<{ rev: number }>>;
  now?: string;
}

function formatInstant(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return formatLocalDate(date);
}

export function Trash({ ws, dispatch, now }: TrashProps) {
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const current = now ?? new Date().toISOString();

  const groups = useMemo(
    () => [...ws.trashGroups].sort((a, b) => (a.removedAt < b.removedAt ? 1 : -1)),
    [ws.trashGroups],
  );

  const handleRestore = useCallback(
    (groupId: string) => {
      const plan = restoreGroup(ws, groupId);
      if (plan.blocked) {
        setError(`Восстановление невозможно: ${plan.blocked}`);
        setNotice(null);
        return;
      }
      if (!dispatch) return;
      void dispatch({ type: 'restoreTrashGroup', groupId }).then((res) => {
        setError(res.ok ? null : res.error.message);
        setNotice(res.ok ? 'Группа восстановлена' : null);
      });
    },
    [dispatch, ws],
  );

  const handlePurge = useCallback(() => {
    if (!dispatch) return;
    void dispatch({ type: 'purgeDue', now: current }).then((res) => {
      setError(res.ok ? null : res.error.message);
      setNotice(res.ok ? 'Истёкшие записи удалены' : null);
    });
  }, [current, dispatch]);

  const retention = trashRetentionDays(ws);
  const dueCount = groups.filter((g) => daysLeft(ws, g, current) === 0).length;

  return (
    <section className="trash-screen" data-testid="trash-screen">
      <h2 className="toolbar-title">Корзина</h2>
      <p className="muted">
        Удалённые задачи хранятся {retention} суток. Восстановление возвращает группу целиком
        вместе с заметками и сроками.
      </p>
      {notice ? (
        <div className="register-notice" role="status" data-testid="trash-notice">
          {notice}
        </div>
      ) : null}
      {error ? (
        <div className="trash-error" role="alert" data-testid="trash-error">
          {error}
        </div>
      ) : null}
      <div className="trash-toolbar">
        <button
          type="button"
          className="btn"
          data-testid="trash-purge"
          disabled={dueCount === 0}
          onClick={handlePurge}
        >
          Удалить истёкшие ({dueCount})
        </button>
      </div>
      {groups.length === 0 ? (
        <p className="muted settings-empty" data-testid="trash-empty">
          Корзина пуста
        </p>
      ) : (
        <ul className="trash-list" data-testid="trash-list">
          {groups.map((group) => {
            const ids = groupTaskIds(ws, group.id);
            const root = ws.tasks.find((t) => t.id === group.rootId);
            const left = daysLeft(ws, group, current);
            return (
              <li key={group.id} className="trash-item" data-testid={`trash-group-${group.id}`}>
                <div className="trash-item-main">
                  <span className="trash-item-title">
                    {root ? `${root.jiraKey ? `${root.jiraKey} · ` : ''}${root.title}` : 'Удалённая группа'}
                  </span>
                  <span className="trash-item-meta">
                    Удалено {formatInstant(group.removedAt)} · задач в группе: {ids.length} · осталось{' '}
                    {left > 0 ? `${left} сут.` : 'срок истёк'}
                  </span>
                </div>
                <button
                  type="button"
                  className="btn"
                  data-testid={`trash-restore-${group.id}`}
                  onClick={() => handleRestore(group.id)}
                >
                  Восстановить
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
