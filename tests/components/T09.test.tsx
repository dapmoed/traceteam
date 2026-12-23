import { describe, expect, it } from 'vitest';
import { useEffect, useState } from 'react';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { makeDemo } from '../../src/dev/demo';
import { createFakeAdapter } from '../../src/dev/fakeAdapter';
import { WorkspaceStore } from '../../src/application/store';
import { EmployeeForm } from '../../src/features/team/EmployeeForm';
import { Directories } from '../../src/features/settings/Directories';
import { assignablePeople } from '../../src/domain/directory';

function DirectoriesHarness({ store }: { store: WorkspaceStore }) {
  const [ws, setWs] = useState(store.getWorkspace());
  useEffect(() => store.subscribe((next) => setWs(next)), [store]);
  return <Directories ws={ws} dispatch={store.dispatch.bind(store)} />;
}

function wired() {
  const ws0 = makeDemo(42, '2026-12-09');
  const adapter = createFakeAdapter(ws0);
  const store = new WorkspaceStore(adapter, ws0);
  return { ws0, adapter, store };
}

describe('T09 employee form', () => {
  it('T09 creation form stays local until submit and allows two namesakes', async () => {
    const { adapter, store } = wired();
    const dispatch = store.dispatch.bind(store);
    const firstRole = store.getWorkspace().roles[2].id;
    const before = store.getWorkspace().employees.length;

    render(<EmployeeForm ws={store.getWorkspace()} dispatch={dispatch} />);
    fireEvent.change(screen.getByTestId('employee-name'), { target: { value: 'Иванов Иван' } });
    fireEvent.change(screen.getByTestId('employee-role'), { target: { value: firstRole } });
    // still local, no write before "Создать"
    expect(adapter.calls).toHaveLength(0);
    expect(store.getWorkspace().employees).toHaveLength(before);
    fireEvent.click(screen.getByTestId('employee-submit'));
    await waitFor(() => expect(store.getWorkspace().employees).toHaveLength(before + 1));
    expect(store.getWorkspace().employees.some((e) => e.fullName === 'Иванов Иван')).toBe(true);

    fireEvent.change(screen.getByTestId('employee-name'), { target: { value: 'Иванов Пётр' } });
    fireEvent.click(screen.getByTestId('employee-submit'));
    await waitFor(() => expect(store.getWorkspace().employees).toHaveLength(before + 2));
    const namesakes = store.getWorkspace().employees.filter((e) => e.fullName.startsWith('Иванов '));
    expect(namesakes.length).toBeGreaterThanOrEqual(2);
    expect(namesakes.map((e) => e.fullName)).toContain('Иванов Иван');
    expect(namesakes.map((e) => e.fullName)).toContain('Иванов Пётр');
  });

  it('T09 form validates empty names without dispatching', async () => {
    const { adapter, store } = wired();
    render(<EmployeeForm ws={store.getWorkspace()} dispatch={store.dispatch.bind(store)} />);
    fireEvent.change(screen.getByTestId('employee-name'), { target: { value: '   ' } });
    fireEvent.click(screen.getByTestId('employee-submit'));
    await waitFor(() => expect(screen.getByTestId('employee-error')).toHaveTextContent(/не может быть пустым/i));
    expect(adapter.calls).toHaveLength(0);
  });

  it('T09 editing form archives an employee and keeps history', async () => {
    const { store } = wired();
    const emp = store.getWorkspace().employees[1];
    const { rerender } = render(
      <EmployeeForm ws={store.getWorkspace()} employee={emp} dispatch={store.dispatch.bind(store)} />,
    );
    fireEvent.click(screen.getByTestId('employee-archive'));
    await waitFor(() => {
      const updated = store.getWorkspace().employees.find((e) => e.id === emp.id);
      expect(updated?.archivedAt).toBeTruthy();
    });
    expect(assignablePeople(store.getWorkspace()).some((e) => e.id === emp.id)).toBe(false);
    expect(store.getWorkspace().cycles.some((c) => c.employeeId === emp.id)).toBe(true);
    const updated = store.getWorkspace().employees.find((e) => e.id === emp.id)!;
    rerender(<EmployeeForm ws={store.getWorkspace()} employee={updated} dispatch={store.dispatch.bind(store)} />);
    expect(screen.getByTestId('employee-archived-note')).toBeInTheDocument();
    expect(screen.getByTestId('employee-archive')).toHaveTextContent('Вернуть из архива');
  });

  it('T09 editing form changes name, role and color', async () => {
    const { store } = wired();
    const emp = store.getWorkspace().employees[1];
    const otherRole = store.getWorkspace().roles.find((r) => r.id !== emp.roleId)!;
    render(<EmployeeForm ws={store.getWorkspace()} employee={emp} dispatch={store.dispatch.bind(store)} />);
    fireEvent.change(screen.getByTestId('employee-name'), { target: { value: `${emp.fullName} мл.` } });
    fireEvent.change(screen.getByTestId('employee-role'), { target: { value: otherRole.id } });
    fireEvent.change(screen.getByTestId('employee-color'), { target: { value: '#F59799' } });
    fireEvent.click(screen.getByTestId('employee-submit'));
    await waitFor(() => {
      const updated = store.getWorkspace().employees.find((e) => e.id === emp.id)!;
      expect(updated.fullName).toBe(`${emp.fullName} мл.`);
      expect(updated.roleId).toBe(otherRole.id);
      expect(updated.color.toLowerCase()).toBe('#f59799');
    });
    expect(store.getWorkspace().employees.find((e) => e.id === emp.id)?.id).toBe(emp.id);
  });
});

describe('T09 directories screen', () => {
  it('T09 directories rename roles without changing ID, edit colors and availability, show archive by filter', async () => {
    const { store } = wired();
    const ws = store.getWorkspace();
    render(<DirectoriesHarness store={store} />);
    const role = ws.roles[1];
    const roleInput = screen.getByTestId(`role-name-${role.id}`);
    fireEvent.blur(roleInput, { target: { value: 'Старший аналитик' } });
    await waitFor(() => expect(store.getWorkspace().roles.find((r) => r.id === role.id)?.name).toBe('Старший аналитик'));
    expect(store.getWorkspace().roles.find((r) => r.id === role.id)?.id).toBe(role.id);
    fireEvent.change(screen.getByTestId(`role-color-${role.id}`), { target: { value: '#123456' } });
    await waitFor(() => expect(store.getWorkspace().roles.find((r) => r.id === role.id)?.color).toBe('#123456'));
    fireEvent.click(screen.getByRole('button', { name: /Сбросить цвет роли Старший аналитик/ }));
    await waitFor(() => expect(store.getWorkspace().roles.find((r) => r.id === role.id)?.color).toBeNull());

    // add a role
    fireEvent.change(screen.getByTestId('new-role-name'), { target: { value: 'Инженер' } });
    fireEvent.click(screen.getByTestId('add-role'));
    await waitFor(() => expect(store.getWorkspace().roles.some((r) => r.name === 'Инженер')).toBe(true));

    // archive role, then show archived with the filter
    fireEvent.click(screen.getByTestId(`role-archive-${role.id}`));
    await waitFor(() => expect(store.getWorkspace().roles.find((r) => r.id === role.id)?.archivedAt).toBeTruthy());
    expect(screen.queryByTestId(`dir-role-${role.id}`)).toBeNull();
    fireEvent.click(screen.getByTestId('directory-show-archived'));
    await waitFor(() => expect(screen.getByTestId(`dir-role-${role.id}`)).toBeInTheDocument());

    // work types: rename, change color, add
    fireEvent.click(screen.getByTestId('dir-tab-workTypes'));
    const wt = ws.workTypes[0];
    fireEvent.blur(screen.getByTestId(`work-type-name-${wt.id}`), { target: { value: 'Аналитика (обновлено)' } });
    await waitFor(() => expect(store.getWorkspace().workTypes.find((w) => w.id === wt.id)?.name).toBe('Аналитика (обновлено)'));
    fireEvent.change(screen.getByTestId(`work-type-color-${wt.id}`), { target: { value: '#f59799' } });
    await waitFor(() => expect(store.getWorkspace().workTypes.find((w) => w.id === wt.id)?.color).toBe('#f59799'));
    fireEvent.change(screen.getByTestId('new-work-type-name'), { target: { value: 'Документация' } });
    fireEvent.change(screen.getByTestId('new-work-type-color'), { target: { value: '#123456' } });
    fireEvent.click(screen.getByTestId('add-work-type'));
    await waitFor(() => expect(store.getWorkspace().workTypes.some((w) => w.name === 'Документация' && w.color === '#123456')).toBe(true));

    // absence types: availability toggle and add with duplicate code validation
    fireEvent.click(screen.getByTestId('dir-tab-absenceTypes'));
    const busyDay = store.getWorkspace().absenceTypes.find((a) => a.code === 'other')!;
    const checkbox = screen.getByTestId(`absence-unavailable-${busyDay.id}`) as HTMLInputElement;
    expect(checkbox.checked).toBe(false);
    fireEvent.click(checkbox);
    await waitFor(() => expect(store.getWorkspace().absenceTypes.find((a) => a.id === busyDay.id)?.unavailable).toBe(true));

    fireEvent.change(screen.getByTestId('new-absence-code'), { target: { value: 'study' } });
    fireEvent.change(screen.getByTestId('new-absence-name'), { target: { value: 'Учёба' } });
    fireEvent.click(screen.getByTestId('add-absence-type'));
    await waitFor(() => expect(store.getWorkspace().absenceTypes.some((a) => a.code === 'study')).toBe(true));

    fireEvent.change(screen.getByTestId('new-absence-code'), { target: { value: 'study' } });
    fireEvent.change(screen.getByTestId('new-absence-name'), { target: { value: 'Дубль' } });
    fireEvent.click(screen.getByTestId('add-absence-type'));
    await waitFor(() => expect(screen.getByTestId('directory-error')).toHaveTextContent(/уже используется/i));
    const list = screen.getByTestId('dir-list-absenceTypes');
    expect(within(list).getAllByText(/study/).length).toBeGreaterThanOrEqual(1);
  });
});
