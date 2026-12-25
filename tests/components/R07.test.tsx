/**
 * R07/R08 — safe retry from forms and atomic employee update.
 * The same checks reproduce duplicates and partial updates before the fix.
 */
import { useEffect, useState } from 'react';
import { describe, expect, it } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { makeDemo } from '../../src/dev/demo';
import { applyWritesToWorkspace, createFakeAdapter, type FakeAdapterHooks } from '../../src/dev/fakeAdapter';
import { WorkspaceStore, type WorkspaceAdapter } from '../../src/application/store';
import { EmployeeForm } from '../../src/features/team/EmployeeForm';
import { CreateTask } from '../../src/features/task/CreateTask';
import { QuickCreate } from '../../src/features/task/QuickCreate';
import { Directories } from '../../src/features/settings/Directories';
import { Templates } from '../../src/features/settings/Templates';
import { err, ok, type ChangeSet } from '../../src/application/contracts';
import { cloneWs, type Workspace } from '../../src/domain/model';

interface Wired {
  ws0: Workspace;
  adapter: ReturnType<typeof createFakeAdapter>;
  store: WorkspaceStore;
  attempts: ChangeSet[];
}

function wired(hooks: FakeAdapterHooks = {}): Wired {
  const ws0 = makeDemo(42, '2026-12-09');
  const base = createFakeAdapter(ws0, hooks);
  const attempts: ChangeSet[] = [];
  const adapter: WorkspaceAdapter = {
    readWorkspace: () => base.readWorkspace(),
    applyChanges: (input) => {
      attempts.push(input);
      return base.applyChanges(input);
    },
  };
  const store = new WorkspaceStore(adapter, ws0);
  return { ws0, adapter: base, store, attempts };
}

function useWorkspace(store: WorkspaceStore): Workspace {
  const [ws, setWs] = useState(store.getWorkspace());
  useEffect(() => store.subscribe(setWs), [store]);
  return ws;
}

function EmployeeHarness({ store, employeeId, onDone }: { store: WorkspaceStore; employeeId?: string; onDone?: () => void }) {
  const ws = useWorkspace(store);
  const employee = employeeId ? ws.employees.find((e) => e.id === employeeId) ?? null : null;
  return <EmployeeForm ws={ws} employee={employee} dispatch={(c, o) => store.dispatch(c, o)} onDone={onDone} />;
}

function CreateTaskHarness({ store, onCreated }: { store: WorkspaceStore; onCreated?: () => void }) {
  const ws = useWorkspace(store);
  return <CreateTask ws={ws} dispatch={(c, o) => store.dispatch(c, o)} onCreated={onCreated} />;
}

function QuickCreateHarness({ store, onCreated }: { store: WorkspaceStore; onCreated?: () => void }) {
  const ws = useWorkspace(store);
  return <QuickCreate ws={ws} dispatch={(c, o) => store.dispatch(c, o)} onCreated={onCreated} />;
}

function DirectoriesHarness({ store }: { store: WorkspaceStore }) {
  const ws = useWorkspace(store);
  return <Directories ws={ws} dispatch={(c, o) => store.dispatch(c, o)} />;
}

function TemplatesHarness({ store }: { store: WorkspaceStore }) {
  const ws = useWorkspace(store);
  return <Templates ws={ws} dispatch={(c, o) => store.dispatch(c, o)} />;
}

const createdEmployeeEvents = (ws: Workspace) =>
  ws.events.filter((e) => e.entityKind === 'employee' && e.type === 'created');

const createdTaskEvents = (ws: Workspace) =>
  ws.events.filter((e) => e.entityKind === 'task' && e.type === 'created');

const waitIdle = async (testId: string) => {
  await waitFor(() => expect(screen.getByTestId(testId)).not.toBeDisabled());
};

describe('R07 safe retry from create forms', () => {
  it('R07 employee create: confirmed write with failed read retries only the read', async () => {
    let failRead = true;
    const { ws0, adapter, store, attempts } = wired({
      failRead: () => (failRead ? { code: 'READ_FAILED', message: 'Не удалось прочитать данные' } : null),
    });
    let done = 0;
    render(<EmployeeHarness store={store} onDone={() => { done += 1; }} />);
    const before = ws0.employees.length;
    fireEvent.change(screen.getByTestId('employee-name'), { target: { value: 'Иванов Повтор' } });
    fireEvent.click(screen.getByTestId('employee-submit'));
    await waitFor(() => expect(screen.getByTestId('employee-error')).toBeInTheDocument());
    expect(screen.getByTestId('employee-error')).toHaveTextContent(/Повторите сохранение/i);
    await waitIdle('employee-submit');
    expect(adapter.ws().employees).toHaveLength(before + 1);
    expect(adapter.calls).toHaveLength(1);

    failRead = false;
    fireEvent.click(screen.getByTestId('employee-submit'));
    await waitFor(() => expect(done).toBe(1));
    expect(attempts).toHaveLength(1);
    expect(adapter.calls).toHaveLength(1);
    const ws = adapter.ws();
    expect(ws.employees).toHaveLength(before + 1);
    expect(ws.employees.filter((e) => e.fullName === 'Иванов Повтор')).toHaveLength(1);
    expect(createdEmployeeEvents(ws)).toHaveLength(1);
    expect(screen.queryByTestId('employee-error')).toBeNull();
  });

  it('R07 employee create: lost response repeats the original operation and ID', async () => {
    let lose = true;
    const { ws0, adapter, store, attempts } = wired({
      loseResponse: () => (lose ? { code: 'TIMEOUT', message: 'Ответ не получен', retryable: true } : null),
    });
    let done = 0;
    render(<EmployeeHarness store={store} onDone={() => { done += 1; }} />);
    const before = ws0.employees.length;
    fireEvent.change(screen.getByTestId('employee-name'), { target: { value: 'Петров Обрыв' } });
    fireEvent.click(screen.getByTestId('employee-submit'));
    await waitFor(() => expect(screen.getByTestId('employee-error')).toHaveTextContent('Ответ не получен'));
    await waitIdle('employee-submit');
    expect(adapter.ws().employees).toHaveLength(before + 1);

    lose = false;
    fireEvent.click(screen.getByTestId('employee-submit'));
    await waitFor(() => expect(done).toBe(1));
    expect(attempts).toHaveLength(2);
    expect(attempts[1].operationId).toBe(attempts[0].operationId);
    expect(attempts[1]).toBe(attempts[0]);
    expect(adapter.calls).toHaveLength(1);
    const ws = adapter.ws();
    expect(ws.employees).toHaveLength(before + 1);
    expect(ws.employees.filter((e) => e.fullName === 'Петров Обрыв')).toHaveLength(1);
    expect(createdEmployeeEvents(ws)).toHaveLength(1);
    expect(screen.queryByTestId('employee-error')).toBeNull();
  });

  it('R07 employee create: changed input between attempts is a separate action', async () => {
    let failRead = true;
    const { ws0, adapter, store } = wired({
      failRead: () => (failRead ? { code: 'READ_FAILED', message: 'Не удалось прочитать данные' } : null),
    });
    render(<EmployeeHarness store={store} />);
    const before = ws0.employees.length;
    fireEvent.change(screen.getByTestId('employee-name'), { target: { value: 'Первый Вариант' } });
    fireEvent.click(screen.getByTestId('employee-submit'));
    await waitFor(() => expect(screen.getByTestId('employee-error')).toBeInTheDocument());
    await waitIdle('employee-submit');

    failRead = false;
    fireEvent.change(screen.getByTestId('employee-name'), { target: { value: 'Второй Вариант' } });
    fireEvent.click(screen.getByTestId('employee-submit'));
    await waitFor(() => expect(adapter.ws().employees).toHaveLength(before + 2));
    const ws = adapter.ws();
    expect(ws.employees.filter((e) => e.fullName === 'Первый Вариант')).toHaveLength(1);
    expect(ws.employees.filter((e) => e.fullName === 'Второй Вариант')).toHaveLength(1);
    expect(createdEmployeeEvents(ws)).toHaveLength(2);
    expect(adapter.calls).toHaveLength(2);
  });

  it('R07 employee create: stale revision refreshes data and keeps the draft', async () => {
    const { ws0, adapter, store, attempts } = wired();
    const existing = ws0.employees[0];
    const external = await adapter.applyChanges({
      operationId: 'external-r07-1',
      generationId: adapter.ws().generationId,
      expectedRev: adapter.ws().rev,
      meetingId: null,
      writes: [{ entity: 'employee', op: 'upsert', id: existing.id, data: { ...existing, color: '#123456' } }],
      changes: [],
      at: new Date().toISOString(),
      day: '2026-12-09',
    });
    expect(external.ok).toBe(true);

    render(<EmployeeHarness store={store} />);
    fireEvent.change(screen.getByTestId('employee-name'), { target: { value: 'Сидоров После Конфликта' } });
    fireEvent.click(screen.getByTestId('employee-submit'));
    await waitFor(() => expect(screen.getByTestId('employee-error')).toHaveTextContent(/изменились/i));
    await waitIdle('employee-submit');
    // Fresh data is already in the store, the typed draft is kept.
    expect(store.getWorkspace().employees.find((e) => e.id === existing.id)?.color).toBe('#123456');
    expect(screen.getByTestId('employee-name')).toHaveValue('Сидоров После Конфликта');

    fireEvent.click(screen.getByTestId('employee-submit'));
    await waitFor(() => expect(adapter.ws().employees.some((e) => e.fullName === 'Сидоров После Конфликта')).toBe(true));
    expect(attempts).toHaveLength(2);
    expect(attempts[1].operationId).not.toBe(attempts[0].operationId);
    expect(adapter.ws().employees.filter((e) => e.fullName === 'Сидоров После Конфликта')).toHaveLength(1);
    expect(adapter.ws().employees.find((e) => e.id === existing.id)?.color).toBe('#123456');
    expect(createdEmployeeEvents(adapter.ws())).toHaveLength(1);
  });

  it('R07 create task full form: confirmed write with failed read retries only the read', async () => {
    let failRead = true;
    const { ws0, adapter, store, attempts } = wired({
      failRead: () => (failRead ? { code: 'READ_FAILED', message: 'Не удалось прочитать данные' } : null),
    });
    let created = 0;
    const taskEventsBefore = createdTaskEvents(adapter.ws()).length;
    render(<CreateTaskHarness store={store} onCreated={() => { created += 1; }} />);
    const before = ws0.tasks.length;
    fireEvent.change(screen.getByTestId('full-title'), { target: { value: 'Задача после сбоя чтения' } });
    fireEvent.click(screen.getByTestId('full-submit'));
    await waitFor(() => expect(screen.getByTestId('full-error')).toBeInTheDocument());
    await waitIdle('full-submit');
    expect(adapter.ws().tasks).toHaveLength(before + 1);
    expect(createdTaskEvents(adapter.ws())).toHaveLength(taskEventsBefore + 1);

    failRead = false;
    fireEvent.click(screen.getByTestId('full-submit'));
    await waitFor(() => expect(created).toBe(1));
    expect(attempts).toHaveLength(1);
    expect(adapter.calls).toHaveLength(1);
    const ws = adapter.ws();
    expect(ws.tasks).toHaveLength(before + 1);
    expect(ws.tasks.filter((t) => t.title === 'Задача после сбоя чтения')).toHaveLength(1);
    expect(createdTaskEvents(ws)).toHaveLength(taskEventsBefore + 1);
  });

  it('R07 create task full form: lost response repeats the original operation and ID', async () => {
    let lose = true;
    const { ws0, adapter, store, attempts } = wired({
      loseResponse: () => (lose ? { code: 'TIMEOUT', message: 'Ответ не получен', retryable: true } : null),
    });
    let created = 0;
    const taskEventsBefore = createdTaskEvents(adapter.ws()).length;
    render(<CreateTaskHarness store={store} onCreated={() => { created += 1; }} />);
    const before = ws0.tasks.length;
    fireEvent.change(screen.getByTestId('full-title'), { target: { value: 'Задача после обрыва' } });
    fireEvent.click(screen.getByTestId('full-submit'));
    await waitFor(() => expect(screen.getByTestId('full-error')).toHaveTextContent('Ответ не получен'));
    await waitIdle('full-submit');
    expect(adapter.ws().tasks).toHaveLength(before + 1);

    lose = false;
    fireEvent.click(screen.getByTestId('full-submit'));
    await waitFor(() => expect(created).toBe(1));
    expect(attempts).toHaveLength(2);
    expect(attempts[1].operationId).toBe(attempts[0].operationId);
    expect(attempts[1]).toBe(attempts[0]);
    expect(adapter.calls).toHaveLength(1);
    const ws = adapter.ws();
    expect(ws.tasks).toHaveLength(before + 1);
    expect(ws.tasks.filter((t) => t.title === 'Задача после обрыва')).toHaveLength(1);
    expect(createdTaskEvents(ws)).toHaveLength(taskEventsBefore + 1);
  });

  it('R07 quick create and other create commands keep one object on retry', async () => {
    let failRead = true;
    const { ws0, adapter, store, attempts } = wired({
      loseResponse: () => (failRead ? { code: 'TIMEOUT', message: 'Ответ не получен', retryable: true } : null),
    });
    const taskEventsBefore = createdTaskEvents(adapter.ws()).length;
    render(<QuickCreateHarness store={store} />);
    const tasksBefore = ws0.tasks.length;
    fireEvent.change(screen.getByTestId('quick-title'), { target: { value: 'Быстрая после обрыва' } });
    fireEvent.click(screen.getByTestId('quick-submit'));
    await waitFor(() => expect(screen.getByTestId('quick-error')).toHaveTextContent('Ответ не получен'));
    await waitIdle('quick-submit');
    failRead = false;
    fireEvent.click(screen.getByTestId('quick-submit'));
    await waitFor(() => expect(adapter.ws().tasks).toHaveLength(tasksBefore + 1));
    expect(attempts).toHaveLength(2);
    expect(attempts[1].operationId).toBe(attempts[0].operationId);
    expect(adapter.ws().tasks.filter((t) => t.title === 'Быстрая после обрыва')).toHaveLength(1);
    expect(createdTaskEvents(adapter.ws())).toHaveLength(taskEventsBefore + 1);
  });

  it('R07 directories and templates create commands keep one object on retry', async () => {
    let failRead = true;
    const { ws0, adapter, store } = wired({
      failRead: () => (failRead ? { code: 'READ_FAILED', message: 'Не удалось прочитать данные' } : null),
    });
    const { unmount } = render(<DirectoriesHarness store={store} />);
    const rolesBefore = ws0.roles.length;
    fireEvent.change(screen.getByTestId('new-role-name'), { target: { value: 'Роль Повтор' } });
    fireEvent.click(screen.getByTestId('add-role'));
    await waitFor(() => expect(screen.getByTestId('directory-error')).toBeInTheDocument());
    await waitFor(() => expect(screen.getByTestId('add-role')).not.toBeDisabled());
    failRead = false;
    fireEvent.click(screen.getByTestId('add-role'));
    await waitFor(() => expect(adapter.ws().roles).toHaveLength(rolesBefore + 1));
    expect(adapter.ws().roles.filter((r) => r.name === 'Роль Повтор')).toHaveLength(1);
    unmount();

    let failTemplateRead = true;
    const second = wired({
      failRead: () => (failTemplateRead ? { code: 'READ_FAILED', message: 'Не удалось прочитать данные' } : null),
    });
    const templatesBefore = second.ws0.templates.length;
    render(<TemplatesHarness store={second.store} />);
    fireEvent.change(screen.getByTestId('new-template-name'), { target: { value: 'Шаблон Повтор' } });
    fireEvent.click(screen.getByTestId('create-template'));
    await waitFor(() => expect(screen.getByTestId('templates-error')).toBeInTheDocument());
    await waitFor(() => expect(screen.getByTestId('create-template')).not.toBeDisabled());
    failTemplateRead = false;
    fireEvent.click(screen.getByTestId('create-template'));
    await waitFor(() => expect(second.adapter.ws().templates).toHaveLength(templatesBefore + 1));
    expect(second.adapter.ws().templates.filter((t) => t.name === 'Шаблон Повтор')).toHaveLength(1);
  });
});

describe('R08 atomic employee update', () => {
  it('R08 employee form updates name, role and color in one ChangeSet and one revision', async () => {
    const { store, adapter, attempts } = wired();
    const emp = store.getWorkspace().employees[1];
    const otherRole = store.getWorkspace().roles.find((r) => r.id !== emp.roleId)!;
    let done = 0;
    render(<EmployeeHarness store={store} employeeId={emp.id} onDone={() => { done += 1; }} />);
    const revBefore = adapter.ws().rev;
    const eventsBefore = adapter.ws().events.length;

    fireEvent.change(screen.getByTestId('employee-name'), { target: { value: `${emp.fullName} мл.` } });
    fireEvent.change(screen.getByTestId('employee-role'), { target: { value: otherRole.id } });
    fireEvent.change(screen.getByTestId('employee-color'), { target: { value: '#F59799' } });
    fireEvent.click(screen.getByTestId('employee-submit'));
    await waitFor(() => expect(done).toBe(1));

    expect(attempts).toHaveLength(1);
    expect(attempts[0].writes).toHaveLength(1);
    expect(attempts[0].writes[0]).toMatchObject({ entity: 'employee', op: 'upsert', id: emp.id });
    expect(adapter.calls).toHaveLength(1);
    const ws = adapter.ws();
    expect(ws.rev).toBe(revBefore + 1);
    expect(ws.events).toHaveLength(eventsBefore + 1);
    const updated = ws.employees.find((e) => e.id === emp.id)!;
    expect(updated.fullName).toBe(`${emp.fullName} мл.`);
    expect(updated.roleId).toBe(otherRole.id);
    expect(updated.color.toLowerCase()).toBe('#f59799');
    const ev = ws.events.at(-1)!;
    expect(ev.entityKind).toBe('employee');
    expect(ev.entityId).toBe(emp.id);
    expect(ev.type).toBe('updated');
    expect(ev.before).toMatchObject({ fullName: emp.fullName, roleId: emp.roleId, color: emp.color });
    expect(ev.after).toMatchObject({ fullName: `${emp.fullName} мл.`, roleId: otherRole.id, color: '#f59799' });
  });

  it('R08 employee form refusal keeps all fields, history and rev unchanged, then retry succeeds', async () => {
    let refuse = true;
    const { store, adapter } = wired({
      failApply: () => (refuse ? { code: 'ROLE_REFUSED', message: 'Роль недоступна', retryable: true } : null),
    });
    const emp = store.getWorkspace().employees[1];
    const otherRole = store.getWorkspace().roles.find((r) => r.id !== emp.roleId)!;
    let done = 0;
    render(<EmployeeHarness store={store} employeeId={emp.id} onDone={() => { done += 1; }} />);
    const revBefore = adapter.ws().rev;
    const eventsBefore = adapter.ws().events.length;

    fireEvent.change(screen.getByTestId('employee-name'), { target: { value: `${emp.fullName} отказ` } });
    fireEvent.change(screen.getByTestId('employee-role'), { target: { value: otherRole.id } });
    fireEvent.change(screen.getByTestId('employee-color'), { target: { value: '#A78BFA' } });
    fireEvent.click(screen.getByTestId('employee-submit'));
    await waitFor(() => expect(screen.getByTestId('employee-error')).toHaveTextContent('Роль недоступна'));
    await waitIdle('employee-submit');

    let ws = adapter.ws();
    expect(ws.rev).toBe(revBefore);
    expect(ws.events).toHaveLength(eventsBefore);
    expect(adapter.calls).toHaveLength(0);
    const unchanged = ws.employees.find((e) => e.id === emp.id)!;
    expect(unchanged.fullName).toBe(emp.fullName);
    expect(unchanged.roleId).toBe(emp.roleId);
    expect(unchanged.color).toBe(emp.color);
    expect(store.getWorkspace().employees.find((e) => e.id === emp.id)!.roleId).toBe(emp.roleId);

    refuse = false;
    fireEvent.click(screen.getByTestId('employee-submit'));
    await waitFor(() => expect(done).toBe(1));
    ws = adapter.ws();
    expect(ws.rev).toBe(revBefore + 1);
    expect(ws.events).toHaveLength(eventsBefore + 1);
    expect(adapter.calls).toHaveLength(1);
    const updated = ws.employees.find((e) => e.id === emp.id)!;
    expect(updated.fullName).toBe(`${emp.fullName} отказ`);
    expect(updated.roleId).toBe(otherRole.id);
    expect(updated.color.toLowerCase()).toBe('#a78bfa');
  });

  it('R08 updateEmployee validates all fields before one write and keeps retry identity', async () => {
    let lose = true;
    const { store, adapter, attempts } = wired({
      loseResponse: () => (lose ? { code: 'TIMEOUT', message: 'Ответ не получен', retryable: true } : null),
    });
    const emp = store.getWorkspace().employees[1];
    const otherRole = store.getWorkspace().roles.find((r) => r.id !== emp.roleId)!;

    const missingRole = await store.dispatch({
      type: 'updateEmployee',
      id: emp.id,
      fullName: 'Новое Имя',
      roleId: 'missing-role',
      color: '#123456',
    });
    expect(missingRole.ok).toBe(false);
    if (!missingRole.ok) expect(missingRole.error.field).toBe('roleId');
    expect(adapter.ws().rev).toBe(store.getWorkspace().rev);
    expect(adapter.calls).toHaveLength(0);

    const operationId = 'r08-update-1';
    const command = { type: 'updateEmployee' as const, id: emp.id, fullName: 'Новое Имя', roleId: otherRole.id, color: '#123456' };
    const revBefore = store.getWorkspace().rev;
    const eventsBefore = adapter.ws().events.length;
    const first = await store.dispatch(command, { context: { operationId } });
    expect(first.ok).toBe(false);
    if (!first.ok) expect(first.error.code).toBe('TIMEOUT');
    const revAfterCommit = adapter.ws().rev;
    const eventsAfterCommit = adapter.ws().events.length;
    expect(revAfterCommit).toBe(revBefore + 1);
    expect(eventsAfterCommit).toBe(eventsBefore + 1);

    lose = false;
    const retry = await store.dispatch(command, { context: { operationId } });
    expect(retry.ok).toBe(true);
    expect(attempts).toHaveLength(2);
    expect(attempts[1].operationId).toBe(attempts[0].operationId);
    expect(attempts[1]).toBe(attempts[0]);
    expect(adapter.calls).toHaveLength(1);
    expect(adapter.ws().rev).toBe(revAfterCommit);
    expect(adapter.ws().events).toHaveLength(eventsAfterCommit);
    const updated = adapter.ws().employees.find((e) => e.id === emp.id)!;
    expect(updated.fullName).toBe('Новое Имя');
    expect(updated.roleId).toBe(otherRole.id);
    expect(updated.color).toBe('#123456');
  });

  it('R07 retry is not transferred to another generation', async () => {
    const ws0 = makeDemo(42, '2026-12-09');
    let current = cloneWs(ws0);
    const applied: ChangeSet[] = [];
    const adapter: WorkspaceAdapter = {
      async readWorkspace() {
        return ok(cloneWs(current));
      },
      async applyChanges(input) {
        if (input.generationId !== current.generationId) {
          return err({ code: 'GENERATION_MISMATCH', message: 'Поколение данных изменилось', retryable: true });
        }
        if (input.expectedRev !== current.rev) {
          return err({ code: 'STALE_REVISION', message: 'Данные изменились', retryable: true });
        }
        current = applyWritesToWorkspace(current, input);
        applied.push(input);
        return ok({ operationId: input.operationId, generationId: current.generationId, rev: current.rev });
      },
    };
    const store = new WorkspaceStore(adapter, cloneWs(ws0));
    const emp = ws0.employees[1];
    const operationId = 'r07-generation-guard';
    const command = { type: 'updateEmployee' as const, id: emp.id, fullName: 'Поколение Один', roleId: emp.roleId, color: '#123456' };
    const first = await store.dispatch(command, { context: { operationId } });
    expect(first.ok).toBe(true);
    expect(applied).toHaveLength(1);
    expect(store.getWorkspace().employees.find((e) => e.id === emp.id)?.fullName).toBe('Поколение Один');

    // A restore publishes another generation with fresh data.
    current = { ...cloneWs(ws0), generationId: 'generation-2', rev: 0 };
    const reloaded = await store.reload();
    expect(reloaded.ok).toBe(true);
    expect(store.getWorkspace().generationId).toBe('generation-2');
    expect(store.getWorkspace().employees.find((e) => e.id === emp.id)?.fullName).toBe(emp.fullName);

    const transferred = await store.dispatch(command, { context: { operationId } });
    expect(transferred.ok).toBe(false);
    if (!transferred.ok) expect(transferred.error.code).toBe('GENERATION_MISMATCH');
    expect(applied).toHaveLength(1);
    expect(current.rev).toBe(0);
    expect(current.employees.find((e) => e.id === emp.id)?.fullName).toBe(emp.fullName);

    const fresh = await store.dispatch(command, { context: { operationId: 'r07-generation-guard-new' } });
    expect(fresh.ok).toBe(true);
    expect(applied).toHaveLength(2);
    expect(current.employees.find((e) => e.id === emp.id)?.fullName).toBe('Поколение Один');
  });
});
