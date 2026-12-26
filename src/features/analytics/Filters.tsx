/** Filters of the analytics: employees, roles, work types and statuses (T31). */
import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import type { AtomicStatus, ID, Workspace } from '../../domain/model';
import type { ReportFilter } from '../../domain/reportFilter';

const STATUS_LABELS: Record<AtomicStatus, string> = {
  open: 'Открыто',
  active: 'В работе',
  paused: 'На паузе',
  closed: 'Закрыто',
};

export interface FiltersProps {
  ws: Workspace;
  filter: ReportFilter;
  onChange: (filter: ReportFilter) => void;
}

interface Option {
  id: ID;
  name: string;
}

interface MultiSelectProps {
  label: string;
  emptyLabel: string;
  testid: string;
  options: Option[];
  selected: ID[];
  onChange: (ids: ID[]) => void;
  /** Only one list of the filters is open at a time (F15). */
  open: boolean;
  /** The state of the list and the button that opened it (F15). */
  onToggle: (open: boolean, initiator: HTMLElement) => void;
  onKeyDown: (event: KeyboardEvent<HTMLElement>) => void;
  /** Keeps the reference to the button, to return the focus to it (F15). */
}

function MultiSelect({
  label,
  emptyLabel,
  testid,
  options,
  selected,
  onChange,
  open,
  onToggle,
  onKeyDown,
}: MultiSelectProps) {
  const toggle = (id: ID) => {
    onChange(selected.includes(id) ? selected.filter((x) => x !== id) : [...selected, id]);
  };
  const title = selected.length === 0 ? emptyLabel : selected.length === 1
    ? (options.find((o) => o.id === selected[0])?.name ?? label)
    : `${label}: ${selected.length}`;
  return (
    <div className="an-filter" data-testid={testid} onKeyDown={onKeyDown}>
      <button
        type="button"
        className="btn an-filter-summary"
        data-testid={`${testid}-summary`}
        aria-expanded={open}
        aria-haspopup="true"
        onClick={(event) => onToggle(!open, event.currentTarget)}
      >
        {title}
      </button>
      <div className="an-filter-menu" hidden={!open}>
        {options.map((option) => (
          <label key={option.id} className="an-filter-option">
            <input
              type="checkbox"
              checked={selected.includes(option.id)}
              data-testid={`${testid}-${option.name}`}
              onChange={() => toggle(option.id)}
            />
            {option.name}
          </label>
        ))}
        {selected.length > 0 ? (
          <button type="button" className="btn" data-testid={`${testid}-reset`} onClick={() => onChange([])}>
            Сбросить
          </button>
        ) : null}
      </div>
    </div>
  );
}

export function Filters({ ws, filter, onChange }: FiltersProps) {
  // Only one list of the filters is open at a time: the menus do not cover
  // each other (F15).
  const [openMenu, setOpenMenu] = useState<string | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  // The button that opened the list: it gets the focus back on Escape (F15).
  const initiatorRef = useRef<HTMLElement | null>(null);

  // A click outside closes the open list and does not take the focus away
  // from the place of the click (F15).
  useEffect(() => {
    if (!openMenu) return;
    const onPointerDown = (event: MouseEvent) => {
      const root = rootRef.current;
      if (root && event.target instanceof Node && root.contains(event.target)) return;
      setOpenMenu(null);
    };
    document.addEventListener('mousedown', onPointerDown);
    return () => document.removeEventListener('mousedown', onPointerDown);
  }, [openMenu]);

  // The list of one filter opens and the other one closes (F15).
  const toggleMenu = (key: string, open: boolean, initiator: HTMLElement) => {
    if (open) {
      initiatorRef.current = initiator;
      setOpenMenu(key);
      return;
    }
    setOpenMenu((current) => (current === key ? null : current));
  };

  // Escape closes the list and returns the focus to the initiator (F15).
  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key !== 'Escape' || !openMenu) return;
    event.stopPropagation();
    const initiator = initiatorRef.current;
    setOpenMenu(null);
    initiator?.focus();
  };

  const employees: Option[] = ws.employees
    .filter((e) => !e.archivedAt)
    .map((e) => ({ id: e.id, name: e.fullName }));
  const roles: Option[] = ws.roles.filter((r) => !r.archivedAt).map((r) => ({ id: r.id, name: r.name }));
  const workTypes: Option[] = ws.workTypes.map((w) => ({ id: w.id, name: w.name }));
  const statuses: AtomicStatus[] = ['open', 'active', 'paused', 'closed'];

  const toggleStatus = (status: AtomicStatus) => {
    const next = filter.statuses.includes(status)
      ? filter.statuses.filter((s) => s !== status)
      : [...filter.statuses, status];
    onChange({ ...filter, statuses: next });
  };

  const isEmpty =
    filter.employeeIds.length === 0 &&
    filter.roleIds.length === 0 &&
    filter.workTypeIds.length === 0 &&
    filter.statuses.length === 0;

  return (
    <div className="an-filters" data-testid="analytics-filters" ref={rootRef}>
      <MultiSelect
        label="роли"
        emptyLabel="Все роли"
        testid="analytics-filter-roles"
        options={roles}
        selected={filter.roleIds}
        onChange={(roleIds) => onChange({ ...filter, roleIds })}
        open={openMenu === 'analytics-filter-roles'}
        onToggle={(open, initiator) => toggleMenu('analytics-filter-roles', open, initiator)}
        onKeyDown={onKeyDown}

      />
      <MultiSelect
        label="сотрудники"
        emptyLabel="Все сотрудники"
        testid="analytics-filter-employees"
        options={employees}
        selected={filter.employeeIds}
        onChange={(employeeIds) => onChange({ ...filter, employeeIds })}
        open={openMenu === 'analytics-filter-employees'}
        onToggle={(open, initiator) => toggleMenu('analytics-filter-employees', open, initiator)}
        onKeyDown={onKeyDown}

      />
      <MultiSelect
        label="типы работ"
        emptyLabel="Все типы работ"
        testid="analytics-filter-worktypes"
        options={workTypes}
        selected={filter.workTypeIds}
        onChange={(workTypeIds) => onChange({ ...filter, workTypeIds })}
        open={openMenu === 'analytics-filter-worktypes'}
        onToggle={(open, initiator) => toggleMenu('analytics-filter-worktypes', open, initiator)}
        onKeyDown={onKeyDown}

      />
      <div
        className="an-filter"
        data-testid="analytics-filter-panel"
        onKeyDown={onKeyDown}
      >
        <button
          type="button"
          className="btn an-filter-summary"
          data-testid="analytics-filter-toggle"
          aria-expanded={openMenu === 'analytics-filter-panel'}
          aria-haspopup="true"
          onClick={(event) =>
            toggleMenu(
              'analytics-filter-panel',
              openMenu !== 'analytics-filter-panel',
              event.currentTarget,
            )
          }
        >
          Фильтры
        </button>
        <div className="an-filter-menu" hidden={openMenu !== 'analytics-filter-panel'}>
          {statuses.map((status) => (
            <label key={status} className="an-filter-option">
              <input
                type="checkbox"
                checked={filter.statuses.includes(status)}
                data-testid={`analytics-filter-status-${status}`}
                onChange={() => toggleStatus(status)}
              />
              {STATUS_LABELS[status]}
            </label>
          ))}
          <button
            type="button"
            className="btn"
            data-testid="analytics-filter-reset"
            disabled={isEmpty}
            onClick={() =>
              onChange({ ...filter, employeeIds: [], roleIds: [], workTypeIds: [], statuses: [] })
            }
          >
            Сбросить фильтры
          </button>
        </div>
      </div>
    </div>
  );
}
