/** Registry table: compact 27 px rows, sortable and resizable columns, inline title/key editing (T22). */
import { useCallback, useRef, useState } from 'react';
import { formatRu } from '../../domain/model';
import type { TreeRow } from '../../domain/taskQuery';
import type { RegisterColumnDef, RegisterColumnId } from './prefs';
import { effectiveColumnWidth } from './prefs';

export const STATUS_LABEL: Record<string, string> = {
  open: 'Открыта',
  active: 'В работе',
  paused: 'На паузе',
  closed: 'Закрыта',
};

export interface TreeGridProps {
  rows: TreeRow[];
  columns: RegisterColumnDef[];
  widths: Partial<Record<RegisterColumnId, number>>;
  panelOpen: boolean;
  sortKey: string;
  sortDir: 'asc' | 'desc';
  selectedTaskId: string | null;
  onSelect: (taskId: string) => void;
  onOpenTask: (taskId: string) => void;
  onToggleCollapse: (taskId: string) => void;
  onSort: (key: string) => void;
  onResize: (id: RegisterColumnId, width: number) => void;
  onEdit: (taskId: string, field: 'title' | 'jiraKey', value: string) => void;
  onCopyKey?: (taskId: string) => void;
  onDelete?: (taskId: string) => void;
}

/** Date column format depends on the panel state: short inside the panel, full when it is closed. */
export function registerDate(day: string | null, panelOpen: boolean): string {
  if (!day) return '';
  return panelOpen ? formatRu(day).replace(/\s*\d{4}$/, '') : formatRu(day);
}

function hours(minutes: number | null): string {
  if (minutes === null) return '';
  const h = minutes / 60;
  return Number.isInteger(h) ? String(h) : h.toFixed(1);
}

export function TreeGrid({
  rows,
  columns,
  widths,
  panelOpen,
  sortKey,
  sortDir,
  selectedTaskId,
  onSelect,
  onOpenTask,
  onToggleCollapse,
  onSort,
  onResize,
  onEdit,
  onCopyKey,
  onDelete,
}: TreeGridProps) {
  const [editing, setEditing] = useState<{ taskId: string; field: 'title' | 'jiraKey' } | null>(null);
  const [draft, setDraft] = useState('');
  const gridRef = useRef<HTMLDivElement | null>(null);

  const startEdit = useCallback((row: TreeRow, field: 'title' | 'jiraKey') => {
    setEditing({ taskId: row.taskId, field });
    setDraft(field === 'title' ? row.title : (row.jiraKey ?? ''));
  }, []);

  const commit = useCallback(() => {
    if (!editing) return;
    const value = draft.trim();
    if (value.length > 0) onEdit(editing.taskId, editing.field, value);
    setEditing(null);
  }, [editing, draft, onEdit]);

  const onKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLDivElement>) => {
      if (event.key === 'Escape' && editing) {
        setEditing(null);
        return;
      }
      if (editing) return;
      if (!selectedTaskId) return;
      const row = rows.find((r) => r.taskId === selectedTaskId);
      if (!row) return;
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'c' && row.jiraKey) {
        event.preventDefault();
        onCopyKey?.(row.taskId);
        return;
      }
      if (event.key === 'F2') {
        event.preventDefault();
        startEdit(row, 'title');
      }
    },
    [editing, onCopyKey, rows, selectedTaskId, startEdit],
  );

  const startResize = useCallback(
    (event: React.PointerEvent<HTMLElement>, id: RegisterColumnId) => {
      event.preventDefault();
      event.stopPropagation();
      const startX = event.clientX;
      const handle = event.currentTarget;
      const cell = handle.parentElement;
      const measured = cell ? cell.getBoundingClientRect().width : 0;
      const current = measured > 0 ? measured : (effectiveColumnWidth(id, widths, panelOpen) ?? 200);
      try {
        handle.setPointerCapture(event.pointerId);
      } catch {
        /* capture is optional: window listeners cover the drag */
      }
      const move = (ev: PointerEvent) => {
        onResize(id, current + (ev.clientX - startX));
      };
      const up = () => {
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', up);
        try {
          handle.releasePointerCapture(event.pointerId);
        } catch {
          /* the pointer may already be released */
        }
      };
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', up);
    },
    [onResize, panelOpen, widths],
  );

  return (
    <div
      className="register-grid"
      data-testid="register-grid"
      ref={gridRef}
      role="grid"
      aria-label="Все задачи"
      tabIndex={0}
      onKeyDown={onKeyDown}
    >
      <div className="register-row register-head" role="row">
        {columns.map((column) => {
          const width = effectiveColumnWidth(column.id, widths, panelOpen);
          const active = column.sortable && column.id === sortKey;
          return (
            <div
              key={column.id}
              role="columnheader"
              className={`register-cell register-head-cell${active ? ' is-sorted' : ''}`}
              style={width ? { width: `${width}px`, minWidth: `${width}px` } : { flex: '1 1 auto' }}
              aria-sort={active ? (sortDir === 'asc' ? 'ascending' : 'descending') : undefined}
              onClick={() => {
                if (column.sortable) onSort(column.id);
              }}
              data-testid={`register-head-${column.id}`}
            >
              <span className="register-head-label">
                {column.label}
                {active ? <span className="register-sort-mark">{sortDir === 'asc' ? ' ▲' : ' ▼'}</span> : null}
              </span>
              {column.id !== 'actions' ? (
                <span
                  className="register-resize"
                  role="separator"
                  aria-label={`Ширина столбца ${column.label}`}
                  data-testid={`register-resize-${column.id}`}
                  onPointerDown={(e) => startResize(e, column.id)}
                />
              ) : null}
            </div>
          );
        })}
      </div>
      <div className="register-body" data-testid="register-body">
        {rows.length === 0 ? (
          <div className="register-empty" data-testid="register-empty">
            Ничего не найдено
          </div>
        ) : null}
        {rows.map((row) => {
          const selected = row.taskId === selectedTaskId;
          const editingThis = editing && editing.taskId === row.taskId ? editing : null;
          return (
            <div
              key={row.taskId}
              role="row"
              className={`register-row register-data-row${selected ? ' is-selected' : ''}${
                row.context ? ' is-context' : ''
              }`}
              data-testid={`register-row-${row.jiraKey ?? row.taskId}`}
              data-depth={row.depth}
              data-status={row.status}
              tabIndex={-1}
              onClick={() => onSelect(row.taskId)}
              onDoubleClick={() => onOpenTask(row.taskId)}
            >
              {columns.map((column) => {
                const width = effectiveColumnWidth(column.id, widths, panelOpen);
                const style = width ? { width: `${width}px`, minWidth: `${width}px` } : { flex: '1 1 auto' };
                if (column.id === 'no') {
                  return (
                    <div key={column.id} className="register-cell" style={style} role="gridcell">
                      <span className="register-no">{row.row}</span>
                    </div>
                  );
                }
                if (column.id === 'title') {
                  return (
                    <div
                      key={column.id}
                      className="register-cell register-title-cell"
                      style={style}
                      role="gridcell"
                      data-testid={`register-title-${row.jiraKey ?? row.taskId}`}
                    >
                      <span className="register-indent" style={{ width: `${row.depth * 16}px` }} />
                      {row.hasChildren ? (
                        <button
                          type="button"
                          className="register-expand"
                          aria-label={row.expanded ? 'Свернуть ветку' : 'Развернуть ветку'}
                          aria-expanded={row.expanded}
                          data-testid={`register-expand-${row.jiraKey ?? row.taskId}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            onToggleCollapse(row.taskId);
                          }}
                        >
                          {row.expanded ? '▾' : '▸'}
                        </button>
                      ) : (
                        <span className="register-indent" />
                      )}
                      {editingThis?.field === 'title' ? (
                        <input
                          className="register-cell-input"
                          data-testid="register-title-input"
                          value={draft}
                          autoFocus
                          onChange={(e) => setDraft(e.target.value)}
                          onClick={(e) => e.stopPropagation()}
                          onDoubleClick={(e) => e.stopPropagation()}
                          onBlur={commit}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              e.preventDefault();
                              commit();
                            } else if (e.key === 'Escape') {
                              e.preventDefault();
                              setEditing(null);
                            }
                          }}
                        />
                      ) : (
                        <span
                          className="register-title-text"
                          title={row.description ?? undefined}
                          onDoubleClick={(e) => {
                            e.stopPropagation();
                            startEdit(row, 'title');
                          }}
                        >
                          {row.title}
                        </span>
                      )}
                    </div>
                  );
                }
                if (column.id === 'key') {
                  return (
                    <div key={column.id} className="register-cell" style={style} role="gridcell">
                      {editingThis?.field === 'jiraKey' ? (
                        <input
                          className="register-cell-input"
                          data-testid="register-key-input"
                          value={draft}
                          autoFocus
                          onChange={(e) => setDraft(e.target.value)}
                          onClick={(e) => e.stopPropagation()}
                          onDoubleClick={(e) => e.stopPropagation()}
                          onBlur={commit}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              e.preventDefault();
                              commit();
                            } else if (e.key === 'Escape') {
                              e.preventDefault();
                              setEditing(null);
                            }
                          }}
                        />
                      ) : (
                        <span
                          className="register-key"
                          onDoubleClick={(e) => {
                            e.stopPropagation();
                            startEdit(row, 'jiraKey');
                          }}
                        >
                          {row.jiraKey ?? ''}
                        </span>
                      )}
                    </div>
                  );
                }
                if (column.id === 'status') {
                  return (
                    <div key={column.id} className="register-cell" style={style} role="gridcell">
                      <span
                        className="register-status"
                        data-status={row.status}
                        data-testid={`register-status-${row.jiraKey ?? row.taskId}`}
                      >
                        {STATUS_LABEL[row.status] ?? row.status}
                      </span>
                    </div>
                  );
                }
                if (column.id === 'progress') {
                  return (
                    <div key={column.id} className="register-cell" style={style} role="gridcell">
                      <span className="register-progress" aria-hidden="true">
                        <span className="register-progress-fill" style={{ width: `${row.percent}%` }} />
                      </span>
                      <span className="register-progress-value">{row.percent}%</span>
                    </div>
                  );
                }
                if (column.id === 'actions') {
                  return (
                    <div key={column.id} className="register-cell" style={style} role="gridcell">
                      <button
                        type="button"
                        className="btn btn-ghost btn-icon"
                        aria-label={`Изменить название: ${row.title}`}
                        data-testid={`register-edit-${row.jiraKey ?? row.taskId}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          startEdit(row, 'title');
                        }}
                      >
                        ✎
                      </button>
                      {onDelete ? (
                        <button
                          type="button"
                          className="btn btn-ghost btn-icon register-delete"
                          aria-label={`Удалить в корзину: ${row.title}`}
                          data-testid={`register-delete-${row.jiraKey ?? row.taskId}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            onDelete(row.taskId);
                          }}
                        >
                          🗑
                        </button>
                      ) : null}
                    </div>
                  );
                }
                const text =
                  column.id === 'type'
                    ? (row.workTypeName ?? '')
                    : column.id === 'owner'
                      ? (row.employeeName ?? '—')
                      : column.id === 'estimate'
                        ? hours(row.estimateMin)
                        : column.id === 'start'
                          ? registerDate(row.start, panelOpen)
                          : column.id === 'end'
                            ? registerDate(row.end, panelOpen)
                            : '';
                return (
                  <div key={column.id} className="register-cell" style={style} role="gridcell">
                    <span className={`register-text register-text-${column.id}`}>{text}</span>
                  </div>
                );
              })}
            </div>
          );
        })}
      </div>
    </div>
  );
}
