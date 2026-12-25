/** Registry table: compact 27 px rows, sortable and resizable columns, inline title/key editing (T22). */
import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react';
import { formatDisplayDate as formatRu } from '../../platform/displayDate';
import type { TreeRow } from '../../domain/taskQuery';
import type { RegisterColumnDef, RegisterColumnId } from './prefs';
import { effectiveColumnWidth, TITLE_MIN_WIDTH } from './prefs';

const COMPACT_BREAKPOINT = 760;
/** Registry rows have a fixed 27 px height (T22, D4); the window renders only the visible part (review #53). */
const ROW_HEIGHT = 27;
const OVERSCAN_ROWS = 4;
/** Secondary columns collapse when the table itself becomes too narrow (review #35). */
const COMPACT_COLUMNS: ReadonlySet<RegisterColumnId> = new Set<RegisterColumnId>([
  'no',
  'key',
  'title',
  'owner',
  'status',
  'actions',
]);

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
  /** Resolves true only after the change is confirmed by the store. */
  onEdit: (taskId: string, field: 'title' | 'jiraKey', value: string) => boolean | Promise<boolean>;
  onCopyKey?: (taskId: string) => void;
  onDelete?: (taskId: string) => void;
}

/** Date column format depends on the panel state: short inside the panel, full when it is closed. */
export function registerDate(day: string | null, panelOpen: boolean): string {
  if (!day) return '';
  return formatRu(day, panelOpen);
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
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const editingRef = useRef<{ taskId: string; field: 'title' | 'jiraKey' } | null>(null);
  const gridRef = useRef<HTMLDivElement | null>(null);
  const [containerWidth, setContainerWidth] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(0);
  const [rangeStart, setRangeStart] = useState(0);
  const scrollTopRef = useRef(0);

  // The header and the rows live in one scroll container: measure its width to
  // pick compact columns, its height to render only the visible rows (review
  // #53) and the common scrollable table width.
  useEffect(() => {
    const el = gridRef.current;
    if (!el) return;
    const measure = () => {
      setContainerWidth(el.clientWidth);
      setViewportHeight(el.clientHeight);
    };
    measure();
    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(measure);
      observer.observe(el);
    }
    window.addEventListener('resize', measure);
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, []);

  const startEdit = useCallback((row: TreeRow, field: 'title' | 'jiraKey') => {
    if (savingRef.current) return;
    const next = { taskId: row.taskId, field };
    editingRef.current = next;
    setEditing(next);
    setDraft(field === 'title' ? row.title : (row.jiraKey ?? ''));
  }, []);

  /** Close the editor only after the store confirmed the change; keep the text on failure. */
  const commit = useCallback(async () => {
    const target = editingRef.current;
    if (!target || savingRef.current) return;
    savingRef.current = true;
    setSaving(true);
    try {
      const ok = await onEdit(target.taskId, target.field, draft.trim());
      if (ok) {
        editingRef.current = null;
        setEditing(null);
        setDraft('');
      }
    } catch {
      // The editor stays open with the entered text.
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }, [draft, onEdit]);

  const cancelEdit = useCallback(() => {
    if (savingRef.current) return;
    editingRef.current = null;
    setEditing(null);
    setDraft('');
  }, []);

  const onKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLDivElement>) => {
      if (event.key === 'Escape' && editingRef.current) {
        cancelEdit();
        return;
      }
      if (editingRef.current) return;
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
    [cancelEdit, onCopyKey, rows, selectedTaskId, startEdit],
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

  // A zero height (jsdom, hidden screen) keeps every row; a measured viewport
  // renders the visible window plus an overscan. The spacers keep the native
  // scroll height and the scroll position of the table unchanged.
  const virtualized = viewportHeight > 0 && rows.length > 0;
  const windowSize = virtualized
    ? Math.ceil(viewportHeight / ROW_HEIGHT) + OVERSCAN_ROWS * 2
    : rows.length;
  const maxStart = Math.max(0, rows.length - windowSize);
  const start = virtualized ? Math.max(0, Math.min(rangeStart, maxStart)) : 0;
  const end = virtualized ? Math.min(rows.length, start + windowSize) : rows.length;
  const visibleRows = rows.slice(start, end);

  const applyWindow = useCallback(
    (scrollTop: number, height: number) => {
      if (height <= 0) return;
      const size = Math.ceil(height / ROW_HEIGHT) + OVERSCAN_ROWS * 2;
      const limit = Math.max(0, rows.length - size);
      const next = Math.max(0, Math.min(limit, Math.floor(scrollTop / ROW_HEIGHT) - OVERSCAN_ROWS));
      setRangeStart((prev) => (prev === next ? prev : next));
    },
    [rows.length],
  );

  const handleScroll = useCallback(() => {
    const el = gridRef.current;
    if (!el) return;
    scrollTopRef.current = el.scrollTop;
    applyWindow(el.scrollTop, viewportHeight > 0 ? viewportHeight : el.clientHeight);
  }, [applyWindow, viewportHeight]);

  // After the rows change the browser may clamp the scroll position; wait for
  // the frame instead of forcing a synchronous layout inside the input event.
  useEffect(() => {
    const id = requestAnimationFrame(() => {
      const el = gridRef.current;
      if (!el) return;
      scrollTopRef.current = el.scrollTop;
      applyWindow(el.scrollTop, viewportHeight > 0 ? viewportHeight : el.clientHeight);
    });
    return () => cancelAnimationFrame(id);
  }, [applyWindow, viewportHeight]);

  const compact = containerWidth > 0 && containerWidth < COMPACT_BREAKPOINT;
  const displayColumns = compact ? columns.filter((column) => COMPACT_COLUMNS.has(column.id)) : columns;
  const fixedWidth = displayColumns.reduce(
    (sum, column) => sum + (column.id === 'title' ? 0 : effectiveColumnWidth(column.id, widths, panelOpen) ?? 0),
    0,
  );
  const customTitleWidth = effectiveColumnWidth('title', widths, panelOpen);
  const titleWidth = customTitleWidth ?? Math.max(TITLE_MIN_WIDTH, Math.max(0, containerWidth - fixedWidth));
  const contentWidth = fixedWidth + titleWidth;

  const columnStyle = (id: RegisterColumnId, width: number | null): CSSProperties => {
    if (id === 'title') {
      if (width) return { width: `${width}px`, minWidth: `${width}px`, flex: '0 0 auto' };
      return { flex: '1 1 0', minWidth: `${TITLE_MIN_WIDTH}px` };
    }
    if (width) return { width: `${width}px`, minWidth: `${width}px`, flex: '0 0 auto' };
    return { flex: '1 1 auto' };
  };

  return (
    <div
      className={`register-grid${compact ? ' is-compact' : ''}`}
      data-testid="register-grid"
      data-compact={compact ? 'true' : 'false'}
      ref={gridRef}
      role="grid"
      aria-label="Все задачи"
      tabIndex={0}
      onKeyDown={onKeyDown}
      onScroll={handleScroll}
    >
      <div className="register-grid-inner" data-testid="register-grid-inner" style={{ width: `${contentWidth}px` }}>
      <div className="register-row register-head" role="row">
        {displayColumns.map((column) => {
          const width = effectiveColumnWidth(column.id, widths, panelOpen);
          const active = column.sortable && column.id === sortKey;
          return (
            <div
              key={column.id}
              role="columnheader"
              className={`register-cell register-head-cell${active ? ' is-sorted' : ''}`}
              style={columnStyle(column.id, width)}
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
        {start > 0 ? (
          <div
            className="register-row-spacer"
            aria-hidden="true"
            data-testid="register-spacer-top"
            style={{ height: `${start * ROW_HEIGHT}px` }}
          />
        ) : null}
        {visibleRows.map((row) => {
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
              {displayColumns.map((column) => {
                const width = effectiveColumnWidth(column.id, widths, panelOpen);
                const style = columnStyle(column.id, width);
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
                          aria-busy={saving}
                          onChange={(e) => setDraft(e.target.value)}
                          onClick={(e) => e.stopPropagation()}
                          onDoubleClick={(e) => e.stopPropagation()}
                          onBlur={() => void commit()}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              e.preventDefault();
                              void commit();
                            } else if (e.key === 'Escape') {
                              e.preventDefault();
                              cancelEdit();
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
                          aria-busy={saving}
                          onChange={(e) => setDraft(e.target.value)}
                          onClick={(e) => e.stopPropagation()}
                          onDoubleClick={(e) => e.stopPropagation()}
                          onBlur={() => void commit()}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              e.preventDefault();
                              void commit();
                            } else if (e.key === 'Escape') {
                              e.preventDefault();
                              cancelEdit();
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
        {end < rows.length ? (
          <div
            className="register-row-spacer"
            aria-hidden="true"
            data-testid="register-spacer-bottom"
            style={{ height: `${(rows.length - end) * ROW_HEIGHT}px` }}
          />
        ) : null}
      </div>
      </div>
    </div>
  );
}
