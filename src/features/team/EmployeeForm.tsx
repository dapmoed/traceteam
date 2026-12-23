/** Employee creation and editing form (T09). Creation stays local until "Создать". */
import { useMemo, useState } from 'react';
import type { Command, Result } from '../../application/contracts';
import type { Employee, Workspace } from '../../domain/model';
import { validateEmployeeName } from '../../domain/directory';

export type DispatchCommand = (command: Command) => Promise<Result<{ rev: number }>>;

export interface EmployeeFormProps {
  ws: Workspace;
  employee?: Employee | null;
  dispatch: DispatchCommand;
  onDone?: (employeeId: string) => void;
  onCancel?: () => void;
}

const DEFAULT_COLOR = '#66C58B';

export function EmployeeForm({ ws, employee = null, dispatch, onDone, onCancel }: EmployeeFormProps) {
  const editing = Boolean(employee);
  const roles = useMemo(() => ws.roles.filter((r) => !r.archivedAt || r.id === employee?.roleId), [ws.roles, employee?.roleId]);
  const [fullName, setFullName] = useState(employee?.fullName ?? '');
  const [roleId, setRoleId] = useState(employee?.roleId ?? roles[0]?.id ?? '');
  const [color, setColor] = useState(employee?.color ?? DEFAULT_COLOR);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    const nameError = validateEmployeeName(fullName);
    if (nameError) {
      setError(nameError);
      return;
    }
    if (!roleId) {
      setError('Выберите роль');
      return;
    }
    if (!/^#[0-9a-fA-F]{3,8}$/.test(color)) {
      setError('Некорректный цвет');
      return;
    }
    setError(null);
    setBusy(true);
    try {
      if (employee) {
        const updates: Array<{ field: string; value: unknown }> = [];
        if (employee.fullName !== fullName.trim()) updates.push({ field: 'fullName', value: fullName.trim() });
        if (employee.roleId !== roleId) updates.push({ field: 'roleId', value: roleId });
        if (employee.color !== color) updates.push({ field: 'color', value: color });
        for (const u of updates) {
          const res = await dispatch({ type: 'setField', entity: 'employee', id: employee.id, field: u.field, value: u.value });
          if (!res.ok) {
            setError(res.error.message);
            return;
          }
        }
        onDone?.(employee.id);
      } else {
        const res = await dispatch({ type: 'createEmployee', fullName: fullName.trim(), roleId, color });
        if (!res.ok) {
          setError(res.error.message);
          return;
        }
        setFullName('');
        setColor(DEFAULT_COLOR);
        onDone?.('');
      }
    } finally {
      setBusy(false);
    }
  };

  const archiveToggle = async () => {
    if (!employee) return;
    setBusy(true);
    try {
      const res = await dispatch({
        type: 'setField',
        entity: 'employee',
        id: employee.id,
        field: 'archivedAt',
        value: employee.archivedAt ? null : new Date().toISOString(),
      });
      if (!res.ok) setError(res.error.message);
      else onDone?.(employee.id);
    } finally {
      setBusy(false);
    }
  };

  return (
    <form
      className="panel employee-form"
      data-testid="employee-form"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <h3>{editing ? 'Сотрудник' : 'Новый сотрудник'}</h3>
      <label>
        Полное имя
        <input
          data-testid="employee-name"
          value={fullName}
          onChange={(e) => setFullName(e.target.value)}
          placeholder="Фамилия Имя"
          autoComplete="off"
        />
      </label>
      <label>
        Роль
        <select data-testid="employee-role" value={roleId} onChange={(e) => setRoleId(e.target.value)}>
          {roles.map((r) => (
            <option key={r.id} value={r.id}>
              {r.name}
            </option>
          ))}
        </select>
      </label>
      <label>
        Цвет
        <input data-testid="employee-color" value={color} onChange={(e) => setColor(e.target.value)} />
      </label>
      {employee?.archivedAt ? <p data-testid="employee-archived-note">Сотрудник в архиве: новые назначения недоступны, история сохранена.</p> : null}
      {error ? (
        <p className="form-error" role="alert" data-testid="employee-error">
          {error}
        </p>
      ) : null}
      <div className="form-actions">
        <button type="submit" data-testid="employee-submit" disabled={busy}>
          {editing ? 'Сохранить' : 'Создать'}
        </button>
        {editing ? (
          <button type="button" data-testid="employee-archive" onClick={() => void archiveToggle()} disabled={busy}>
            {employee?.archivedAt ? 'Вернуть из архива' : 'В архив'}
          </button>
        ) : null}
        {onCancel ? (
          <button type="button" data-testid="employee-cancel" onClick={onCancel} disabled={busy}>
            Отмена
          </button>
        ) : null}
      </div>
    </form>
  );
}
