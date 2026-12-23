import { useMemo, useState, type PointerEvent as ReactPointerEvent, type RefObject } from 'react';
import type { Workspace } from '../../domain/model';
import {
  filterBacklogItems,
  groupBacklogItems,
  selectBacklogItems,
  selectPlannerData,
  type BacklogItem,
} from '../../application/selectors';
import type { PlannerPanelPosition } from './prefs';

export type { BacklogItem };

export interface BacklogProps {
  ws: Workspace;
  /** External employee filter (null = all); when omitted the panel filter is used. */
  employeeId?: string | null;
  onSelectTask?: (id: string) => void;
  onOpenTask?: (id: string) => void;
  onCollapse?: () => void;
  collapsed?: boolean;
  readOnly?: boolean;
  onDragStart?: (taskId: string, e: ReactPointerEvent<HTMLButtonElement>) => void;
  panelPosition?: PlannerPanelPosition;
  onTogglePosition?: () => void;
  filtersOpen?: boolean;
  size?: number;
  dropActive?: boolean;
  rootRef?: RefObject<HTMLElement | null>;
  searchInputRef?: RefObject<HTMLInputElement | null>;
}

/** Unclosed atomic tasks whose current cycle has no periods (C2, §8.2, panel rules). */
export function backlogItems(ws: Workspace, employeeId?: string | null): BacklogItem[] {
  return selectBacklogItems(ws, employeeId);
}

export function Backlog({
  ws,
  employeeId,
  onSelectTask,
  onOpenTask,
  collapsed,
  onCollapse,
  readOnly,
  onDragStart,
  panelPosition = 'bottom',
  onTogglePosition,
  filtersOpen,
  size,
  dropActive,
  rootRef,
  searchInputRef,
}: BacklogProps) {
  const [query, setQuery] = useState('');
  const [employeeFilter, setEmployeeFilter] = useState<string>('');
  const [workTypeFilter, setWorkTypeFilter] = useState<string>('');
  const data = useMemo(() => selectPlannerData(ws), [ws]);
  const baseItems = useMemo(() => selectBacklogItems(ws, employeeId ?? null), [ws, employeeId]);
  const effectiveEmployee = employeeId !== undefined ? employeeId : employeeFilter || null;
  const filtered = useMemo(
    () =>
      filterBacklogItems(baseItems, {
        query,
        employeeId: effectiveEmployee,
        workTypeId: workTypeFilter || null,
      }),
    [baseItems, query, effectiveEmployee, workTypeFilter],
  );
  const groups = useMemo(() => groupBacklogItems(ws, filtered), [ws, filtered]);
  const workTypes = useMemo(() => ws.workTypes.filter((w) => !w.archivedAt), [ws.workTypes]);
  const dimension =
    panelPosition === 'side'
      ? { width: collapsed ? 40 : size ?? 320 }
      : { height: collapsed ? 40 : size ?? 200 };

  return (
    <section
      ref={rootRef as RefObject<HTMLElement>}
      className={`backlog${collapsed ? ' backlog-collapsed' : ''}${dropActive ? ' backlog-drop-active' : ''}`}
      data-testid="backlog"
      data-panel-position={panelPosition}
      data-drop-active={dropActive ? 'true' : 'false'}
      style={{ flex: '0 0 auto', ...dimension }}
      aria-label="Без плана"
    >
      <div className="backlog-head">
        <h2>
          Без плана <span className="backlog-count">{filtered.length}</span>
        </h2>
        <input
          ref={searchInputRef}
          className="backlog-search"
          type="search"
          placeholder="Поиск по задачам"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          aria-label="Поиск в панели Без плана"
          data-testid="backlog-search"
        />
        <div className="backlog-head-spacer" />
        {onTogglePosition && !collapsed && (
          <button
            type="button"
            className="btn btn-ghost btn-icon"
            onClick={onTogglePosition}
            aria-label={panelPosition === 'side' ? 'Показать панель снизу' : 'Показать панель справа'}
            title={panelPosition === 'side' ? 'Показать панель снизу' : 'Показать панель справа'}
            data-testid="backlog-position-toggle"
          >
            ⇄
          </button>
        )}
        {onCollapse && (
          <button
            type="button"
            className="btn btn-ghost btn-icon"
            onClick={onCollapse}
            aria-label={collapsed ? 'Развернуть панель' : 'Свернуть панель'}
            title={collapsed ? 'Развернуть панель' : 'Свернуть панель'}
            data-testid="backlog-collapse"
          >
            {collapsed ? '▴' : '▾'}
          </button>
        )}
      </div>
      {filtersOpen && !collapsed && (
        <div className="backlog-filters" data-testid="backlog-filters">
          <label className="sr-only" htmlFor="backlog-filter-employee">
            Сотрудник
          </label>
          <select
            id="backlog-filter-employee"
            className="select backlog-filter"
            data-testid="backlog-filter-employee"
            value={effectiveEmployee ?? ''}
            onChange={(e) => setEmployeeFilter(e.target.value)}
          >
            <option value="">Все сотрудники</option>
            {data.employees.map((emp) => (
              <option key={emp.id} value={emp.id}>
                {emp.fullName}
              </option>
            ))}
          </select>
          <label className="sr-only" htmlFor="backlog-filter-worktype">
            Тип работы
          </label>
          <select
            id="backlog-filter-worktype"
            className="select backlog-filter"
            data-testid="backlog-filter-worktype"
            value={workTypeFilter}
            onChange={(e) => setWorkTypeFilter(e.target.value)}
          >
            <option value="">Все типы</option>
            {workTypes.map((wt) => (
              <option key={wt.id} value={wt.id}>
                {wt.name}
              </option>
            ))}
          </select>
        </div>
      )}
      {!collapsed && (
        <div className="backlog-scroll" data-testid="backlog-scroll">
          <div className="backlog-groups">
            {groups.map((group) => (
              <section
                key={group.key}
                className="backlog-group"
                data-testid={`backlog-group-${group.key}`}
                data-parent-id={group.parentId ?? ''}
              >
                <div className="backlog-group-head" title={group.label}>
                  <span className="backlog-group-chevron" aria-hidden="true">
                    ▾
                  </span>
                  <span className="backlog-group-label">{group.label}</span>
                  <span className="backlog-group-count">{group.items.length}</span>
                </div>
                {group.items.map((item) => (
                  <button
                    key={item.taskId}
                    type="button"
                    className="backlog-item"
                    data-testid={`backlog-item-${item.taskId}`}
                    data-task-id={item.taskId}
                    title={[item.jiraKey, item.title, item.parentTitle, item.employeeName].filter(Boolean).join(' · ')}
                    onPointerDown={(e) => {
                      if (!readOnly) onDragStart?.(item.taskId, e);
                    }}
                    onClick={() => onSelectTask?.(item.taskId)}
                    onDoubleClick={() => {
                      if (!readOnly) onOpenTask?.(item.taskId);
                    }}
                  >
                    <span className="backlog-item-title">
                      <span className="drag-dots" aria-hidden="true">
                        ⋮⋮
                      </span>
                      {item.jiraKey ? `${item.jiraKey} ` : ''}
                      {item.title}
                    </span>
                    <span className="backlog-item-meta">
                      {item.workTypeName && <span>{item.workTypeName}</span>}
                      <span>{formatEstimate(item.estimateMin, item.durationDays)}</span>
                    </span>
                  </button>
                ))}
              </section>
            ))}
            {filtered.length === 0 && <p className="backlog-empty">Все работы запланированы</p>}
          </div>
        </div>
      )}
    </section>
  );
}

export function formatEstimate(estimateMin: number | null, durationDays: number | null): string {
  if (durationDays !== null) return `${durationDays} дн.`;
  if (estimateMin === null) return '—';
  const hours = estimateMin / 60;
  return `${Number.isInteger(hours) ? hours : hours.toFixed(1)} ч`;
}
