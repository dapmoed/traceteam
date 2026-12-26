/** Employee creation and editing form (T09). Creation stays local until "Создать". */
import { useMemo, useState } from 'react';
import type { Command, Result } from '../../application/contracts';
import type { Employee, Workspace } from '../../domain/model';
import { validateEmployeeName } from '../../domain/directory';
import { OperationGate, type DispatchOptions } from '../../application/store';

export type DispatchCommand = (command: Command, options?: DispatchOptions) => Promise<Result<{ rev: number }>>;

export interface EmployeeFormProps {
  ws: Workspace;
  employee?: Employee | null;
  dispatch: DispatchCommand;
  onDone?: (employeeId: string) => void;
  onCancel?: () => void;
}

const DEFAULT_COLOR = '#66C58B';
const COLOR_PRESETS = [
  ['Зелёный', '#66C58B'], ['Бирюзовый', '#26B8B0'], ['Синий', '#5B8DEF'],
  ['Фиолетовый', '#A78BFA'], ['Розовый', '#F59799'], ['Красный', '#E86A6A'],
  ['Оранжевый', '#F2A65A'], ['Жёлтый', '#E6C65A'],
] as const;

export function pickerColor(color: string): string {
  if (/^#[0-9a-f]{3}$/i.test(color)) return `#${color.slice(1).split('').map((digit) => digit + digit).join('')}`;
  return /^#[0-9a-f]{6,8}$/i.test(color) ? color.slice(0, 7) : DEFAULT_COLOR;
}

export function EmployeeForm({ ws, employee = null, dispatch, onDone, onCancel }: EmployeeFormProps) {
  const editing = Boolean(employee);
  const roles = useMemo(() => ws.roles.filter((r) => !r.archivedAt || r.id === employee?.roleId), [ws.roles, employee?.roleId]);
  const [fullName, setFullName] = useState(employee?.fullName ?? '');
  const [roleId, setRoleId] = useState(employee?.roleId ?? roles[0]?.id ?? '');
  const [color, setColor] = useState(employee?.color ?? DEFAULT_COLOR);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [gate] = useState(() => new OperationGate());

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
    // The name at the sending is captured: the answer of the operation clears
    // only the name that was sent (F06).
    const sentName = fullName;
    try {
      const trimmedName = fullName.trim();
      if (employee) {
        // One ChangeSet updates the whole employee (R08) and keeps its id on retry (R07).
        const command: Command = { type: 'updateEmployee', id: employee.id, fullName: trimmedName, roleId, color };
        const operationId = gate.begin(JSON.stringify(command));
        const res = await dispatch(command, { context: { operationId } });
        if (!res.ok) {
          gate.failed(operationId, res.error.code);
          setError(res.error.message);
          return;
        }
        gate.done(operationId);
        onDone?.(employee.id);
      } else {
        const command: Command = { type: 'createEmployee', fullName: trimmedName, roleId, color };
        const operationId = gate.begin(JSON.stringify(command));
        const res = await dispatch(command, { context: { operationId } });
        if (!res.ok) {
          gate.failed(operationId, res.error.code);
          setError(res.error.message);
          return;
        }
        gate.done(operationId);
        // A name that was typed during the request is not lost (F06).
        setFullName((current) => (current === sentName ? '' : current));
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
      <div className="employee-color-field">
        <span>Цвет</span>
        <div className="employee-color-options" role="group" aria-label="Базовые цвета">
          {COLOR_PRESETS.map(([name, value]) => (
            <button
              key={value}
              type="button"
              className="employee-color-swatch"
              style={{ backgroundColor: value }}
              aria-label={name}
              aria-pressed={pickerColor(color).toLowerCase() === value.toLowerCase()}
              onClick={() => setColor(value)}
            />
          ))}
          <label className={`employee-custom-color${COLOR_PRESETS.some(([, value]) => value.toLowerCase() === pickerColor(color).toLowerCase()) ? '' : ' is-selected'}`} title="Выбрать другой цвет">
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m14 5 5 5M3 21l5-1 11-11a3.54 3.54 0 0 0-5-5L3 15v6Z" /><path d="m5 17 2 2" /></svg>
            <input type="color" aria-label="Выбрать другой цвет" data-testid="employee-color" value={pickerColor(color)} onChange={(e) => setColor(e.target.value)} />
          </label>
        </div>
      </div>
      {employee?.archivedAt ? <p data-testid="employee-archived-note">Сотрудник в архиве: новые назначения недоступны, история сохранена.</p> : null}
      {error ? (
        <p className="form-error" role="alert" data-testid="employee-error">
          {error}
        </p>
      ) : null}
      <div className="form-actions">
        <button type="submit" className="btn btn-primary" data-testid="employee-submit" disabled={busy}>
          {editing ? 'Сохранить' : 'Создать'}
        </button>
        {editing ? (
          <button type="button" className="btn" data-testid="employee-archive" onClick={() => void archiveToggle()} disabled={busy}>
            {employee?.archivedAt ? 'Вернуть из архива' : 'В архив'}
          </button>
        ) : null}
        {onCancel ? (
          <button type="button" className="btn" data-testid="employee-cancel" onClick={onCancel} disabled={busy}>
            Отмена
          </button>
        ) : null}
      </div>
    </form>
  );
}
