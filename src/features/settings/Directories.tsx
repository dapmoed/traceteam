/** Directories editor: roles, work types, absence types (T09). */
import { useMemo, useState } from 'react';
import type { AbsenceType, Role, WorkType, Workspace } from '../../domain/model';
import { OperationGate } from '../../application/store';
import type { DispatchCommand } from '../team/EmployeeForm';
import { pickerColor } from '../team/EmployeeForm';

type Tab = 'roles' | 'workTypes' | 'absenceTypes';

const DEFAULT_COLOR = '#66C58B';

export interface DirectoriesProps {
  ws: Workspace;
  dispatch: DispatchCommand;
}

export function Directories({ ws, dispatch }: DirectoriesProps) {
  const [tab, setTab] = useState<Tab>('roles');
  const [showArchived, setShowArchived] = useState(false);
  const [newRoleName, setNewRoleName] = useState('');
  const [newWorkTypeName, setNewWorkTypeName] = useState('');
  const [newWorkTypeColor, setNewWorkTypeColor] = useState(DEFAULT_COLOR);
  const [newAbsenceCode, setNewAbsenceCode] = useState('');
  const [newAbsenceName, setNewAbsenceName] = useState('');
  const [newAbsenceUnavailable, setNewAbsenceUnavailable] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [gate] = useState(() => new OperationGate());

  const roles = useMemo(() => ws.roles.filter((r) => showArchived || !r.archivedAt), [ws.roles, showArchived]);
  const workTypes = useMemo(() => ws.workTypes.filter((w) => showArchived || !w.archivedAt), [ws.workTypes, showArchived]);
  const absenceTypes = useMemo(() => ws.absenceTypes.filter((a) => showArchived || !a.archivedAt), [ws.absenceTypes, showArchived]);

  const run = async (command: Parameters<DispatchCommand>[0]): Promise<boolean> => {
    const operationId = gate.begin(JSON.stringify(command));
    const res = await dispatch(command, { context: { operationId } });
    if (!res.ok) {
      gate.failed(operationId, res.error.code);
      setError(res.error.message);
      return false;
    }
    gate.done(operationId);
    setError(null);
    return true;
  };

  const setField = (entity: 'role' | 'workType' | 'absenceType', id: string, field: string, value: unknown) =>
    run({ type: 'setField', entity, id, field, value });

  const toggleArchive = (entity: 'role' | 'workType' | 'absenceType', id: string, archivedAt: string | null) =>
    setField(entity, id, 'archivedAt', archivedAt ? null : new Date().toISOString());

  const addRole = async () => {
    const name = newRoleName.trim();
    if (!name) {
      setError('Название роли не может быть пустым');
      return;
    }
    if (await run({ type: 'createRole', name })) setNewRoleName('');
  };

  const addWorkType = async () => {
    const name = newWorkTypeName.trim();
    if (!name) {
      setError('Название типа работы не может быть пустым');
      return;
    }
    if (await run({ type: 'createWorkType', name, color: newWorkTypeColor })) {
      setNewWorkTypeName('');
      setNewWorkTypeColor(DEFAULT_COLOR);
    }
  };

  const addAbsenceType = async () => {
    const code = newAbsenceCode.trim();
    const name = newAbsenceName.trim();
    if (!code || !name) {
      setError('Укажите код и название вида отсутствия');
      return;
    }
    if (await run({ type: 'createAbsenceType', code, name, unavailable: newAbsenceUnavailable })) {
      setNewAbsenceCode('');
      setNewAbsenceName('');
      setNewAbsenceUnavailable(true);
    }
  };

  return (
    <section className="panel directories" data-testid="directories">
      <h2>Справочники</h2>
      <div className="settings-card directories-card">
      <div className="tab-row" role="tablist" aria-label="Справочники">
        <button type="button" role="tab" aria-selected={tab === 'roles'} data-testid="dir-tab-roles" onClick={() => setTab('roles')}>
          Роли
        </button>
        <button type="button" role="tab" aria-selected={tab === 'workTypes'} data-testid="dir-tab-workTypes" onClick={() => setTab('workTypes')}>
          Типы работ
        </button>
        <button type="button" role="tab" aria-selected={tab === 'absenceTypes'} data-testid="dir-tab-absenceTypes" onClick={() => setTab('absenceTypes')}>
          Виды отсутствий
        </button>
      </div>
      <label className="checkbox-row">
        <input type="checkbox" data-testid="directory-show-archived" checked={showArchived} onChange={(e) => setShowArchived(e.target.checked)} />
        Показать архивные
      </label>
      {error ? (
        <p className="form-error" role="alert" data-testid="directory-error">
          {error}
        </p>
      ) : null}

      {tab === 'roles' ? (
        <div data-testid="dir-list-roles">
          <ul className="directory-list">
            {roles.map((r: Role) => (
              <li key={r.id} data-testid={`dir-role-${r.id}`} className={r.archivedAt ? 'archived' : undefined}>
                <input
                  aria-label={`Название роли ${r.name}`}
                  data-testid={`role-name-${r.id}`}
                  defaultValue={r.name}
                  key={`${r.id}-${r.name}`}
                  onBlur={(e) => {
                    const v = e.target.value.trim();
                    if (v && v !== r.name) void setField('role', r.id, 'name', v);
                  }}
                />
                <div className="directory-color">
                  <input type="color" aria-label={`Цвет роли ${r.name}`} data-testid={`role-color-${r.id}`}
                    value={pickerColor(r.color ?? DEFAULT_COLOR)}
                    onChange={(e) => void setField('role', r.id, 'color', e.target.value)} />
                  {r.color ? <button type="button" className="directory-clear-color" aria-label={`Сбросить цвет роли ${r.name}`}
                    onClick={() => void setField('role', r.id, 'color', null)}>Сбросить</button> : <span className="muted">Не задан</span>}
                </div>
                {r.archivedAt ? <span className="badge">архив</span> : null}
                <button type="button" data-testid={`role-archive-${r.id}`} onClick={() => void toggleArchive('role', r.id, r.archivedAt)}>
                  {r.archivedAt ? 'Вернуть' : 'В архив'}
                </button>
              </li>
            ))}
          </ul>
          <div className="add-row">
            <label className="directory-add-field">Новая роль<input data-testid="new-role-name" value={newRoleName} onChange={(e) => setNewRoleName(e.target.value)} placeholder="Новая роль" /></label>
            <button type="button" data-testid="add-role" onClick={() => void addRole()}>
              Добавить роль
            </button>
          </div>
        </div>
      ) : null}

      {tab === 'workTypes' ? (
        <div data-testid="dir-list-workTypes">
          <ul className="directory-list">
            {workTypes.map((w: WorkType) => (
              <li key={w.id} data-testid={`dir-workType-${w.id}`} className={w.archivedAt ? 'archived' : undefined}>
                <input
                  aria-label={`Название типа работы ${w.name}`}
                  data-testid={`work-type-name-${w.id}`}
                  defaultValue={w.name}
                  key={`${w.id}-${w.name}`}
                  onBlur={(e) => {
                    const v = e.target.value.trim();
                    if (v && v !== w.name) void setField('workType', w.id, 'name', v);
                  }}
                />
                <div className="directory-color"><input type="color" aria-label={`Цвет типа работы ${w.name}`}
                  data-testid={`work-type-color-${w.id}`} value={pickerColor(w.color)}
                  onChange={(e) => void setField('workType', w.id, 'color', e.target.value)} /></div>
                {w.archivedAt ? <span className="badge">архив</span> : null}
                <button type="button" data-testid={`work-type-archive-${w.id}`} onClick={() => void toggleArchive('workType', w.id, w.archivedAt)}>
                  {w.archivedAt ? 'Вернуть' : 'В архив'}
                </button>
              </li>
            ))}
          </ul>
          <div className="add-row">
            <input data-testid="new-work-type-name" value={newWorkTypeName} onChange={(e) => setNewWorkTypeName(e.target.value)} placeholder="Новый тип работы" />
            <label className="directory-new-color">Цвет<input type="color" data-testid="new-work-type-color" value={pickerColor(newWorkTypeColor)} onChange={(e) => setNewWorkTypeColor(e.target.value)} aria-label="Цвет нового типа работы" /></label>
            <button type="button" data-testid="add-work-type" onClick={() => void addWorkType()}>
              Добавить тип
            </button>
          </div>
        </div>
      ) : null}

      {tab === 'absenceTypes' ? (
        <div data-testid="dir-list-absenceTypes">
          <ul className="directory-list">
            {absenceTypes.map((a: AbsenceType) => (
              <li key={a.id} data-testid={`dir-absenceType-${a.id}`} className={a.archivedAt ? 'archived' : undefined}>
                <code>{a.code}</code>
                <input
                  aria-label={`Название вида отсутствия ${a.name}`}
                  data-testid={`absence-name-${a.id}`}
                  defaultValue={a.name}
                  key={`${a.id}-${a.name}`}
                  onBlur={(e) => {
                    const v = e.target.value.trim();
                    if (v && v !== a.name) void setField('absenceType', a.id, 'name', v);
                  }}
                />
                <label className="checkbox-row">
                  <input
                    type="checkbox"
                    data-testid={`absence-unavailable-${a.id}`}
                    checked={a.unavailable}
                    onChange={(e) => void setField('absenceType', a.id, 'unavailable', e.target.checked)}
                  />
                  Недоступен
                </label>
                {a.archivedAt ? <span className="badge">архив</span> : null}
                <button type="button" data-testid={`absence-archive-${a.id}`} onClick={() => void toggleArchive('absenceType', a.id, a.archivedAt)}>
                  {a.archivedAt ? 'Вернуть' : 'В архив'}
                </button>
              </li>
            ))}
          </ul>
          <div className="add-row">
            <input data-testid="new-absence-code" value={newAbsenceCode} onChange={(e) => setNewAbsenceCode(e.target.value)} placeholder="Код (латиницей)" />
            <input data-testid="new-absence-name" value={newAbsenceName} onChange={(e) => setNewAbsenceName(e.target.value)} placeholder="Название" />
            <label className="checkbox-row">
              <input type="checkbox" data-testid="new-absence-unavailable" checked={newAbsenceUnavailable} onChange={(e) => setNewAbsenceUnavailable(e.target.checked)} />
              Недоступен
            </label>
            <button type="button" data-testid="add-absence-type" onClick={() => void addAbsenceType()}>
              Добавить вид
            </button>
          </div>
        </div>
      ) : null}
      </div>
    </section>
  );
}
