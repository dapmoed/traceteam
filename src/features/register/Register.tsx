/** Registry screen «Все задачи» (T22): filters, search, sorting, column widths, details panel and export. */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Workspace } from '../../domain/model';
import type { Command } from '../../application/contracts';
import type { Result } from '../../application/contracts';
import {
  buildRegisterCsv,
  hasActiveFilters,
  normalizeFilters,
  queryTree,
  taskFacts,
  type RegisterSortKey,
} from '../../domain/taskQuery';
import { TaskModal } from '../task/TaskModal';
import { QuickCreateDialog } from '../task/QuickCreateDialog';
import './register.css';
import { Details } from './Details';
import { TreeGrid } from './TreeGrid';
import {
  DEFAULT_REGISTER_PREFS,
  REGISTER_COLUMNS,
  TITLE_MIN_WIDTH,
  clampColumnWidth,
  effectiveColumnWidth,
  loadRegisterPrefs,
  saveRegisterPrefs,
  type RegisterColumnId,
  type RegisterPrefs,
} from './prefs';

const SORT_OPTIONS: Array<{ value: RegisterSortKey; label: string }> = [
  { value: 'order', label: 'По порядку' },
  { value: 'key', label: 'По ключу Jira' },
  { value: 'title', label: 'По названию' },
  { value: 'type', label: 'По типу работы' },
  { value: 'owner', label: 'По исполнителю' },
  { value: 'status', label: 'По статусу' },
  { value: 'estimate', label: 'По оценке' },
  { value: 'start', label: 'По началу' },
  { value: 'end', label: 'По окончанию' },
  { value: 'progress', label: 'По прогрессу' },
];

const STATUS_OPTIONS: Array<{ value: string; label: string }> = [
  { value: '', label: 'Любой статус' },
  { value: 'open', label: 'Открыта' },
  { value: 'active', label: 'В работе' },
  { value: 'paused', label: 'На паузе' },
  { value: 'closed', label: 'Закрыта' },
];

export interface RegisterProps {
  ws: Workspace;
  dispatch?: (command: Command) => Promise<Result<{ rev: number }>>;
  /** Switch to the planner and focus the task (assigned work) or open the backlog (unplanned work). */
  onGoToPlanner?: (taskId: string) => void;
}

export function Register({ ws, dispatch, onGoToPlanner }: RegisterProps) {
  const [prefs, setPrefs] = useState<RegisterPrefs>(() => loadRegisterPrefs());
  const [openTaskId, setOpenTaskId] = useState<string | null>(null);
  const [columnsOpen, setColumnsOpen] = useState(false);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);
  const createButtonRef = useRef<HTMLButtonElement>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [saveState, setSaveState] = useState<{ state: 'idle' | 'saving' | 'saved' | 'error'; message?: string }>({
    state: 'idle',
  });

  useEffect(() => {
    saveRegisterPrefs(prefs);
  }, [prefs]);

  const rows = useMemo(
    () =>
      queryTree(ws, {
        search: prefs.search,
        filters: prefs.filters,
        sort: prefs.sort,
        collapsed: prefs.collapsed,
      }),
    [prefs.collapsed, prefs.filters, prefs.search, prefs.sort, ws],
  );

  const visibleColumns = useMemo(() => {
    const hidden = new Set(prefs.hiddenColumns);
    return REGISTER_COLUMNS.filter((column) => {
      if (hidden.has(column.id)) return false;
      // The work type moves into the details panel while the panel is open.
      if (column.id === 'type' && prefs.panelOpen) return false;
      return true;
    });
  }, [prefs.hiddenColumns, prefs.panelOpen]);

  const selectedFacts = useMemo(() => {
    if (!prefs.selectedTaskId) return null;
    const task = ws.tasks.find((t) => t.id === prefs.selectedTaskId);
    if (!task) return null;
    return taskFacts(ws, task);
  }, [prefs.selectedTaskId, ws]);

  const patch = useCallback((next: Partial<RegisterPrefs>) => {
    setPrefs((prev) => ({ ...prev, ...next }));
  }, []);

  const handleSort = useCallback(
    (columnId: string) => {
      const key = columnId as RegisterSortKey;
      if (!SORT_OPTIONS.some((o) => o.value === key)) return;
      setPrefs((prev) => ({
        ...prev,
        sort:
          prev.sort.key === key
            ? { key, dir: prev.sort.dir === 'asc' ? 'desc' : 'asc' }
            : { key, dir: 'asc' },
      }));
    },
    [],
  );

  const handleResize = useCallback((id: RegisterColumnId, width: number) => {
    const clamped = clampColumnWidth(width);
    setPrefs((prev) => ({
      ...prev,
      widths: { ...prev.widths, [id]: id === 'title' ? Math.max(TITLE_MIN_WIDTH, clamped) : clamped },
    }));
  }, []);

  const handleToggleCollapse = useCallback((taskId: string) => {
    setPrefs((prev) => {
      const collapsed = new Set(prev.collapsed);
      if (collapsed.has(taskId)) collapsed.delete(taskId);
      else collapsed.add(taskId);
      return { ...prev, collapsed: [...collapsed] };
    });
  }, []);

  const handleEdit = useCallback(
    async (taskId: string, field: 'title' | 'jiraKey', value: string): Promise<boolean> => {
      if (!dispatch) return false;
      setSaveState({ state: 'saving' });
      // An empty optional Jira key clears the field; an empty title is sent to
      // the command layer and rejected with a validation error.
      const payload = field === 'jiraKey' && value.trim() === '' ? null : value;
      let res: Result<{ rev: number }>;
      try {
        res = await dispatch({ type: 'setField', entity: 'task', id: taskId, field, value: payload });
      } catch {
        res = { ok: false, error: { code: 'DISPATCH_FAILED', message: 'Не удалось выполнить сохранение', retryable: true } };
      }
      if (res.ok) {
        setSaveState({ state: 'saved' });
        setNotice(null);
        return true;
      }
      setSaveState({ state: 'error', message: res.error.message });
      setNotice(res.error.message);
      return false;
    },
    [dispatch],
  );

  const handleDelete = useCallback(
    (taskId: string) => {
      if (!dispatch) return;
      setSaveState({ state: 'saving' });
      void dispatch({ type: 'deleteTask', taskId }).then(
        (res) => {
          if (res.ok) {
            setSaveState({ state: 'saved' });
            setNotice('Задача перемещена в корзину');
            setPrefs((prev) => ({ ...prev, selectedTaskId: null }));
          } else {
            setSaveState({ state: 'error', message: res.error.message });
            setNotice(res.error.message);
          }
        },
        () => {
          const message = 'Не удалось выполнить сохранение';
          setSaveState({ state: 'error', message });
          setNotice(message);
        },
      );
    },
    [dispatch],
  );

  const handleCopyKey = useCallback((taskId: string) => {
    const task = ws.tasks.find((t) => t.id === taskId);
    const key = task?.jiraKey ?? null;
    if (!key) return;
    setCopiedKey(key);
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(key).catch(() => undefined);
    }
  }, [ws.tasks]);

  const handleExport = useCallback(() => {
    const csv = buildRegisterCsv(ws, {
      search: prefs.search,
      filters: prefs.filters,
      sort: prefs.sort,
    });
    if (typeof document === 'undefined') return;
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'traceteam-reestr.csv';
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
    setNotice('Экспорт CSV готов');
  }, [prefs.filters, prefs.search, prefs.sort, ws]);

  const employees = useMemo(() => ws.employees.filter((e) => !e.archivedAt), [ws.employees]);
  const roles = useMemo(() => ws.roles.filter((r) => !r.archivedAt), [ws.roles]);
  const workTypes = useMemo(() => ws.workTypes.filter((w) => !w.archivedAt), [ws.workTypes]);

  const toggleColumn = (id: RegisterColumnId) => {
    setPrefs((prev) => {
      const hidden = new Set(prev.hiddenColumns);
      if (hidden.has(id)) hidden.delete(id);
      else hidden.add(id);
      return { ...prev, hiddenColumns: [...hidden] };
    });
  };

  return (
    <div className="register-screen" data-testid="register-screen">
      <div className="register-header">
        <h2 className="register-header-title">
          Все задачи
          <span className="register-header-count" data-testid="register-count">
            {rows.length}
          </span>
        </h2>
        <div className="register-header-actions">
          <button type="button" className="btn" data-testid="register-export" onClick={handleExport}>
            Экспорт
          </button>
          <button
            type="button"
            className="btn btn-primary"
            data-testid="register-create"
            ref={createButtonRef}
            onClick={() => setCreateOpen(true)}
          >
            Создать задачу
          </button>
        </div>
      </div>

      <div className="toolbar register-toolbar">
        <input
          className="register-search"
          type="search"
          placeholder="Поиск по ключу, названию или описанию"
          aria-label="Поиск задач"
          data-testid="register-search"
          value={prefs.search}
          onChange={(e) => patch({ search: e.target.value })}
        />
        <button
          type="button"
          className="btn"
          data-testid="register-filters"
          aria-expanded={filtersOpen}
          onClick={() => setFiltersOpen((v) => !v)}
        >
          Фильтры
        </button>
        <button
          type="button"
          className="btn"
          data-testid="register-collapse-all"
          onClick={() => {
            const parents = ws.tasks.filter((t) => t.kind === 'composite' && !t.trashGroupId).map((t) => t.id);
            setPrefs((prev) => ({
              ...prev,
              collapsed: prev.collapsed.length === parents.length ? [] : parents,
            }));
          }}
        >
          {prefs.collapsed.length > 0 ? 'Развернуть все' : 'Свернуть все'}
        </button>
        <div className="register-toolbar-spacer" />
        <button
          type="button"
          className="btn"
          data-testid="register-to-planner"
          disabled={!prefs.selectedTaskId}
          onClick={() => prefs.selectedTaskId && onGoToPlanner?.(prefs.selectedTaskId)}
        >
          В планировщик
        </button>
        <button
          type="button"
          className="btn"
          data-testid="register-columns"
          aria-expanded={columnsOpen}
          onClick={() => setColumnsOpen((v) => !v)}
        >
          Столбцы
        </button>
        <button
          type="button"
          className="btn"
          data-testid="register-panel-toggle"
          aria-pressed={prefs.panelOpen}
          onClick={() => patch({ panelOpen: !prefs.panelOpen })}
        >
          Подробности
        </button>
      </div>

      {filtersOpen ? (
        <div className="register-filters" data-testid="register-filters-panel">
          <select
            className="select"
            aria-label="Исполнитель"
            data-testid="register-filter-employee"
            value={prefs.filters.employeeId ?? ''}
            onChange={(e) => patch({ filters: { ...prefs.filters, employeeId: e.target.value || null } })}
          >
            <option value="">Все исполнители</option>
            {employees.map((e) => (
              <option key={e.id} value={e.id}>
                {e.fullName}
              </option>
            ))}
          </select>
          <select
            className="select"
            aria-label="Роль"
            data-testid="register-filter-role"
            value={prefs.filters.roleId ?? ''}
            onChange={(e) => patch({ filters: { ...prefs.filters, roleId: e.target.value || null } })}
          >
            <option value="">Все роли</option>
            {roles.map((r) => (
              <option key={r.id} value={r.id}>
                {r.name}
              </option>
            ))}
          </select>
          <select
            className="select"
            aria-label="Тип работы"
            data-testid="register-filter-worktype"
            value={prefs.filters.workTypeId ?? ''}
            onChange={(e) => patch({ filters: { ...prefs.filters, workTypeId: e.target.value || null } })}
          >
            <option value="">Все типы работ</option>
            {workTypes.map((w) => (
              <option key={w.id} value={w.id}>
                {w.name}
              </option>
            ))}
          </select>
          <select
            className="select"
            aria-label="Статус"
            data-testid="register-filter-status"
            value={prefs.filters.status ?? ''}
            onChange={(e) =>
              patch({
                filters: normalizeFilters({
                  ...prefs.filters,
                  status: (e.target.value || null) as RegisterPrefs['filters']['status'],
                }),
              })
            }
          >
            {STATUS_OPTIONS.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
          <select
            className="select"
            aria-label="Сортировка"
            data-testid="register-sort"
            value={prefs.sort.key}
            onChange={(e) => handleSort(e.target.value)}
          >
            {SORT_OPTIONS.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
          <button
            type="button"
            className="btn"
            data-testid="register-sort-dir"
            aria-label="Направление сортировки"
            onClick={() => patch({ sort: { ...prefs.sort, dir: prefs.sort.dir === 'asc' ? 'desc' : 'asc' } })}
          >
            {prefs.sort.dir === 'asc' ? 'По возрастанию' : 'По убыванию'}
          </button>
          {hasActiveFilters(prefs.filters) || prefs.search ? (
            <button
              type="button"
              className="btn btn-ghost"
              data-testid="register-reset-filters"
              onClick={() => patch({ search: '', filters: { ...DEFAULT_REGISTER_PREFS.filters } })}
            >
              Сбросить фильтры
            </button>
          ) : null}
        </div>
      ) : null}

      {columnsOpen ? (
        <div className="register-columns-panel" data-testid="register-columns-panel">
          {REGISTER_COLUMNS.filter((c) => c.hideable).map((c) => (
            <label key={c.id} className="register-columns-item">
              <input
                type="checkbox"
                checked={!prefs.hiddenColumns.includes(c.id)}
                data-testid={`register-column-toggle-${c.id}`}
                onChange={() => toggleColumn(c.id)}
              />
              {c.label || 'Действия'}
            </label>
          ))}
        </div>
      ) : null}

      {notice ? (
        <div className="register-notice" role="status" data-testid="register-notice">
          {notice}
        </div>
      ) : null}
      {copiedKey ? (
        <div className="register-notice" role="status" data-testid="register-copied">
          Ключ {copiedKey} скопирован
        </div>
      ) : null}

      <div className="register-body-layout">
        <TreeGrid
          rows={rows}
          columns={visibleColumns}
          widths={prefs.widths}
          panelOpen={prefs.panelOpen}
          sortKey={prefs.sort.key}
          sortDir={prefs.sort.dir}
          selectedTaskId={prefs.selectedTaskId}
          onSelect={(taskId) => patch({ selectedTaskId: taskId })}
          onOpenTask={(taskId) => setOpenTaskId(taskId)}
          onToggleCollapse={handleToggleCollapse}
          onSort={handleSort}
          onResize={handleResize}
          onEdit={handleEdit}
          onCopyKey={handleCopyKey}
          onDelete={handleDelete}
        />
        {prefs.panelOpen ? (
          <Details
            ws={ws}
            facts={selectedFacts}
            onOpenTask={(taskId) => setOpenTaskId(taskId)}
            onGoToPlanner={onGoToPlanner}
          />
        ) : null}
      </div>

      <div className="register-footer">
        <span data-testid="register-footer-rows">
          Строки 1–{rows.length} из {rows.length}
        </span>
        <span data-testid="register-footer-selected">
          {prefs.selectedTaskId ? `Выбрана ${selectedFacts?.jiraKey ?? ''}` : 'Ничего не выбрано'}
        </span>
        <span>Двойной щелчок открывает карточку</span>
        <span className="register-footer-spacer" />
        <span
          className={`register-footer-saved${saveState.state === 'error' ? ' is-error' : ''}`}
          data-testid="register-footer-saved"
          data-state={saveState.state}
          role={saveState.state === 'error' ? 'alert' : 'status'}
        >
          {saveState.state === 'saving'
            ? 'Сохранение…'
            : saveState.state === 'error'
              ? (saveState.message ?? 'Ошибка сохранения')
              : saveState.state === 'saved'
                ? 'Изменения сохранены'
                : 'Нет несохранённых изменений'}
        </span>
      </div>

      {createOpen ? (
        <QuickCreateDialog ws={ws} dispatch={dispatch} testId="register-create-dialog"
          onClose={() => { setCreateOpen(false); createButtonRef.current?.focus(); }} />
      ) : null}

      {openTaskId ? (
        <TaskModal
          key={openTaskId}
          ws={ws}
          taskId={openTaskId}
          dispatch={dispatch}
          onClose={() => setOpenTaskId(null)}
        />
      ) : null}
    </div>
  );
}

export { effectiveColumnWidth };
