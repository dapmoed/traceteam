/** Team screen: employee list on the left, profile on the right (T26, variant 3). */
import { useEffect, useMemo, useRef, useState } from 'react';
import type { DateOnly, Range, Workspace } from '../../domain/model';
import { addDays } from '../../domain/model';
import { formatDisplayDate as formatRu } from '../../platform/displayDate';
import type { Command, Result } from '../../application/contracts';
import { teamRoster } from '../../application/personView';
import { AbsenceImport } from './AbsenceImport';
import { EmployeeForm } from './EmployeeForm';
import { Profile } from './Profile';

export interface TeamProps {
  ws: Workspace;
  dispatch?: (command: Command) => Promise<Result<{ rev: number }>>;
  onGoToPlanner?: (employeeId: string) => void;
}

function AddEmployeeDialog({ ws, dispatch, onClose }: { ws: Workspace; dispatch: NonNullable<TeamProps['dispatch']>; onClose: () => void }) {
  const dialogRef = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);

  const close = () => {
    dialogRef.current?.close();
    onClose();
  };

  return (
    <dialog
      ref={dialogRef}
      className="team-employee-dialog"
      aria-label="Новый сотрудник"
      onCancel={(event) => { event.preventDefault(); close(); }}
    >
      <EmployeeForm ws={ws} dispatch={dispatch} onDone={close} onCancel={close} />
    </dialog>
  );
}

function startOfWeek(day: DateOnly): DateOnly {
  const weekday = (new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7;
  return addDays(day, -weekday);
}

export function Team({ ws, dispatch, onGoToPlanner }: TeamProps) {
  const [anchor, setAnchor] = useState<DateOnly>(() => startOfWeek(ws.asOfDay));
  const [search, setSearch] = useState('');
  const [roleId, setRoleId] = useState<string>('');
  const [includeArchived, setIncludeArchived] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const [addOpen, setAddOpen] = useState(false);
  const addButtonRef = useRef<HTMLButtonElement>(null);

  const range: Range = useMemo(() => ({ start: anchor, end: addDays(anchor, 6) }), [anchor]);
  const roster = useMemo(
    () => teamRoster(ws, range, { search, roleId: roleId || null, includeArchived }),
    [includeArchived, range, roleId, search, ws],
  );
  const roles = useMemo(() => ws.roles.filter((r) => !r.archivedAt), [ws.roles]);
  const active =
    selected && roster.some((r) => r.employeeId === selected) ? selected : (roster[0]?.employeeId ?? null);

  return (
    <div className="team-screen" data-testid="team-screen">
      <div className="team-header">
        <h2 className="toolbar-title">
          Команда{' '}
          <span className="register-header-count" data-testid="team-count">
            {roster.length}
          </span>
        </h2>
        <div className="team-header-actions">
          <button
            type="button"
            className="btn"
            data-testid="team-period-prev"
            onClick={() => setAnchor((a) => addDays(a, -7))}
          >
            ‹
          </button>
          <span className="team-period" data-testid="team-period">
            {formatRu(range.start)} — {formatRu(range.end)}
          </span>
          <button
            type="button"
            className="btn"
            data-testid="team-period-next"
            onClick={() => setAnchor((a) => addDays(a, 7))}
          >
            ›
          </button>
          <button
            type="button"
            className="btn"
            data-testid="team-import-toggle"
            onClick={() => setImportOpen((v) => !v)}
          >
            Импорт отпусков
          </button>
          <button
            type="button"
            className="btn"
            data-testid="team-add"
            ref={addButtonRef}
            onClick={() => setAddOpen((v) => !v)}
          >
            Добавить сотрудника
          </button>
        </div>
      </div>

      <div className="team-filters">
        <select
          className="select"
          aria-label="Роль"
          data-testid="team-role-filter"
          value={roleId}
          onChange={(e) => setRoleId(e.target.value)}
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
          aria-label="Состав"
          data-testid="team-archive-filter"
          value={includeArchived ? 'all' : 'active'}
          onChange={(e) => setIncludeArchived(e.target.value === 'all')}
        >
          <option value="active">Активные</option>
          <option value="all">Все, включая архив</option>
        </select>
        <span className="muted">Загрузка за неделю</span>
      </div>

      <div className="team-layout">
        <aside className="team-list">
          <input
            className="register-search"
            type="search"
            placeholder="Поиск по фамилии или имени"
            aria-label="Поиск сотрудника"
            data-testid="team-search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          <ul className="team-list-items" data-testid="team-list">
            {roster.map((person) => (
              <li key={person.employeeId}>
                <button
                  type="button"
                  className={`team-list-item${person.employeeId === active ? ' is-active' : ''}`}
                  data-testid={`team-item-${person.employeeId}`}
                  onClick={() => setSelected(person.employeeId)}
                >
                  <span className="team-avatar team-avatar-small" style={{ background: person.color }}>
                    {person.fullName
                      .split(' ')
                      .slice(0, 2)
                      .map((p) => p[0]?.toUpperCase() ?? '')
                      .join('')}
                  </span>
                  <span className="team-list-text">
                    <span className="team-list-name">{person.fullName}</span>
                    <span className="team-list-role">{person.roleName}</span>
                  </span>
                  <span className={person.overload ? 'team-load-percent is-overload' : 'team-load-percent'}>
                    {person.minutesPercent === null ? '—' : `${person.minutesPercent}%`}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </aside>

        <Profile ws={ws} employeeId={active} range={range} dispatch={dispatch} onGoToPlanner={onGoToPlanner} />
      </div>

      {addOpen && dispatch ? (
        <AddEmployeeDialog ws={ws} dispatch={dispatch} onClose={() => { setAddOpen(false); addButtonRef.current?.focus(); }} />
      ) : null}

      {importOpen ? (
        <div className="team-import-panel">
          <AbsenceImport ws={ws} dispatch={dispatch} />
        </div>
      ) : null}
    </div>
  );
}
