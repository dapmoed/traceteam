/** Filters of the analytics: employees, roles, work types and statuses (T31). */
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
}

function MultiSelect({ label, emptyLabel, testid, options, selected, onChange }: MultiSelectProps) {
  const toggle = (id: ID) => {
    onChange(selected.includes(id) ? selected.filter((x) => x !== id) : [...selected, id]);
  };
  const title = selected.length === 0 ? emptyLabel : selected.length === 1
    ? (options.find((o) => o.id === selected[0])?.name ?? label)
    : `${label}: ${selected.length}`;
  return (
    <details className="an-filter" data-testid={testid}>
      <summary className="btn" data-testid={`${testid}-summary`}>
        {title}
      </summary>
      <div className="an-filter-menu">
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
    </details>
  );
}

export function Filters({ ws, filter, onChange }: FiltersProps) {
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
    <div className="an-filters" data-testid="analytics-filters">
      <MultiSelect
        label="роли"
        emptyLabel="Все роли"
        testid="analytics-filter-roles"
        options={roles}
        selected={filter.roleIds}
        onChange={(roleIds) => onChange({ ...filter, roleIds })}
      />
      <MultiSelect
        label="сотрудники"
        emptyLabel="Все сотрудники"
        testid="analytics-filter-employees"
        options={employees}
        selected={filter.employeeIds}
        onChange={(employeeIds) => onChange({ ...filter, employeeIds })}
      />
      <MultiSelect
        label="типы работ"
        emptyLabel="Все типы работ"
        testid="analytics-filter-worktypes"
        options={workTypes}
        selected={filter.workTypeIds}
        onChange={(workTypeIds) => onChange({ ...filter, workTypeIds })}
      />
      <details className="an-filter" data-testid="analytics-filter-panel">
        <summary className="btn" data-testid="analytics-filter-toggle">
          Фильтры
        </summary>
        <div className="an-filter-menu">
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
      </details>
    </div>
  );
}
