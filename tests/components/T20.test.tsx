import { useCallback, useEffect, useState } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { makeDemo } from '../../src/dev/demo';
import { createFakeAdapter } from '../../src/dev/fakeAdapter';
import { WorkspaceStore } from '../../src/application/store';
import type { Command } from '../../src/application/contracts';
import { Planner } from '../../src/features/planner/Planner';
import { CreateTask } from '../../src/features/task/CreateTask';
import { RangeCreate } from '../../src/features/task/RangeCreate';
import { selectBacklogItems, selectPlannerBars } from '../../src/application/selectors';
import type { Workspace } from '../../src/domain/model';

function Harness({ store }: { store: WorkspaceStore }) {
  const [ws, setWs] = useState(store.getWorkspace());
  useEffect(() => store.subscribe((next) => setWs(next)), [store]);
  const dispatch = useCallback((command: Command) => store.dispatch(command), [store]);
  const getWorkspace = useCallback(() => store.getWorkspace(), [store]);
  return <Planner ws={ws} today={ws.asOfDay} dispatch={dispatch} getWorkspace={getWorkspace} />;
}

function wired(initial?: Workspace) {
  const ws0 = initial ?? makeDemo(42, '2026-12-09');
  const adapter = createFakeAdapter(ws0);
  const store = new WorkspaceStore(adapter, ws0);
  return { ws0, adapter, store };
}

const emp = (ws: Workspace, name: string) => ws.employees.find((e) => e.fullName.startsWith(name))!;
const wt = (ws: Workspace, name: string) => ws.workTypes.find((w) => w.name === name)!;

beforeEach(() => {
  localStorage.clear();
  document.documentElement.removeAttribute('data-theme');
});

describe('T20 creation points', () => {
  it('T20 quick create standalone atomic task: blank title rejected, one title succeeds', async () => {
    const { ws0, adapter, store } = wired();
    const activeBefore = ws0.atomics.filter((a) => a.status !== 'closed').length;
    render(<Harness store={store} />);

    fireEvent.click(screen.getByTestId('btn-create-task'));
    expect(screen.getByTestId('quick-create')).toBeInTheDocument();
    expect(screen.queryByTestId('quick-deadline')).toBeNull();
    expect(screen.getByTestId('create-tab-quick')).toHaveAttribute('aria-selected', 'true');

    fireEvent.change(screen.getByTestId('quick-title'), { target: { value: '   ' } });
    fireEvent.click(screen.getByTestId('quick-submit'));
    await waitFor(() => expect(screen.getByTestId('quick-error')).toHaveTextContent(/пустым/i));
    expect(adapter.calls).toHaveLength(0);
    expect(store.getWorkspace().rev).toBe(ws0.rev);
    expect(screen.getByTestId('quick-title')).toHaveValue('   ');

    fireEvent.change(screen.getByTestId('quick-title'), { target: { value: '  Оформить договор  ' } });
    fireEvent.change(screen.getByTestId('quick-jira'), { target: { value: 'tt-900' } });
    fireEvent.click(screen.getByTestId('quick-submit'));
    await waitFor(() => expect(screen.queryByTestId('create-modal')).toBeNull());
    expect(adapter.calls).toHaveLength(1);
    const ws = store.getWorkspace();
    expect(ws.rev).toBe(ws0.rev + 1);
    expect(ws.atomics.filter((a) => a.status !== 'closed')).toHaveLength(activeBefore + 1);
    const task = ws.tasks.find((t) => t.title === 'Оформить договор')!;
    expect(task.kind).toBe('atomic');
    expect(task.jiraKey).toBe('TT-900');
    expect(selectBacklogItems(ws).some((b) => b.taskId === task.id)).toBe(true);
    expect(selectPlannerBars(ws).some((b) => b.taskId === task.id)).toBe(false);
    expect(screen.getByTestId('backlog')).toHaveTextContent('Оформить договор');
  });

  it('T20 quick create cancel leaves no records', async () => {
    const { ws0, adapter, store } = wired();
    render(<Harness store={store} />);
    fireEvent.click(screen.getByTestId('btn-create-task'));
    fireEvent.change(screen.getByTestId('quick-title'), { target: { value: 'Отменённая задача' } });
    fireEvent.click(screen.getByTestId('quick-cancel'));
    expect(screen.queryByTestId('create-modal')).toBeNull();
    expect(adapter.calls).toHaveLength(0);
    expect(store.getWorkspace().rev).toBe(ws0.rev);
    expect(store.getWorkspace().tasks.some((t) => t.title === 'Отменённая задача')).toBe(false);
  });

  it('T20 quick create with template immediately requires Agreed deadline and preserves fields', async () => {
    const { ws0, adapter, store } = wired();
    const template = ws0.templates.find((t) => !t.archivedAt)!;
    render(<Harness store={store} />);
    fireEvent.click(screen.getByTestId('btn-create-task'));
    expect(screen.queryByTestId('quick-deadline')).toBeNull();

    fireEvent.change(screen.getByTestId('quick-template'), { target: { value: template.id } });
    // Agreed deadline field appears immediately when template is selected
    expect(screen.getByTestId('quick-deadline')).toBeInTheDocument();
    fireEvent.change(screen.getByTestId('quick-title'), { target: { value: 'Шаблонная задача' } });
    fireEvent.change(screen.getByTestId('quick-jira'), { target: { value: 'tt-901' } });

    // Before the deadline is entered nothing is saved (including autosave)
    fireEvent.click(screen.getByTestId('quick-submit'));
    await waitFor(() => expect(screen.getByTestId('quick-error')).toHaveTextContent('Укажите согласованный срок'));
    expect(adapter.calls).toHaveLength(0);
    expect(store.getWorkspace().rev).toBe(ws0.rev);
    expect(store.getWorkspace().tasks).toHaveLength(ws0.tasks.length);
    // entered fields stay in the form
    expect(screen.getByTestId('quick-title')).toHaveValue('Шаблонная задача');
    expect(screen.getByTestId('quick-jira')).toHaveValue('tt-901');
    expect(screen.getByTestId('quick-template')).toHaveValue(template.id);
    expect(screen.getByTestId('quick-deadline')).toHaveValue('');

    fireEvent.change(screen.getByTestId('quick-deadline'), { target: { value: '2026-12-31' } });
    fireEvent.click(screen.getByTestId('quick-submit'));
    await waitFor(() => expect(screen.queryByTestId('create-modal')).toBeNull());
    expect(adapter.calls).toHaveLength(1);
    const ws = store.getWorkspace();
    expect(ws.rev).toBe(ws0.rev + 1);
    const parent = ws.tasks.find((t) => t.jiraKey === 'TT-901')!;
    expect(parent.kind).toBe('composite');
    expect(parent.title).toBe('Шаблонная задача');
    expect(ws.composites.find((c) => c.taskId === parent.id)?.deadline).toBe('2026-12-31');
    const children = ws.tasks.filter((t) => t.parentId === parent.id).sort((a, b) => a.position - b.position);
    expect(children.map((c) => c.title)).toEqual(['Аналитика', 'Разработка', 'Тестирование']);
    expect(children.map((c) => ws.cycles.find((cy) => cy.taskId === c.id)?.estimateMin)).toEqual([480, 960, 480]);
    expect(ws.dependencies.filter((d) => children.some((c) => c.id === d.predecessorId) && children.some((c) => c.id === d.successorId))).toHaveLength(2);
    // children appear in «Без плана» under the new parent, not on the calendar
    const group = screen.getByTestId(`backlog-group-${parent.id}`);
    expect(within(group).getAllByRole('button')).toHaveLength(3);
    expect(within(group).getByText(/TT-901 Шаблонная задача/)).toBeInTheDocument();
    expect(selectPlannerBars(ws).some((b) => children.some((c) => c.id === b.taskId))).toBe(false);
  });

  it('T20 full form creates composite with lead, deadline, tasks, edges and keys independently', async () => {
    const { ws0, adapter, store } = wired();
    const ivanov = emp(ws0, 'Иванов');
    const siderov = emp(ws0, 'Сидоров');
    const analytics = wt(ws0, 'Аналитика');
    const dev = wt(ws0, 'Разработка');
    render(<Harness store={store} />);

    fireEvent.click(screen.getByTestId('btn-create-task'));
    fireEvent.click(screen.getByTestId('create-tab-full'));
    expect(screen.getByTestId('full-create')).toBeInTheDocument();
    // Atomic mode: no Agreed deadline field
    expect(screen.queryByTestId('full-deadline')).toBeNull();
    expect(screen.queryByTestId('full-lead')).toBeNull();

    fireEvent.change(screen.getByTestId('full-title'), { target: { value: 'Полная составная' } });
    fireEvent.change(screen.getByTestId('full-jira'), { target: { value: 'tt-950' } });
    fireEvent.change(screen.getByTestId('full-description'), { target: { value: 'Описание родителя' } });

    // Adding the first child immediately requires the Agreed deadline
    fireEvent.click(screen.getByTestId('full-add-child'));
    expect(screen.getByTestId('full-deadline')).toBeInTheDocument();
    expect(screen.getByTestId('full-lead')).toBeInTheDocument();
    fireEvent.change(screen.getByTestId('full-child-title-child-1'), { target: { value: 'Аналитика' } });
    fireEvent.change(screen.getByTestId('full-child-key-child-1'), { target: { value: 'tt-951' } });
    fireEvent.change(screen.getByTestId('full-child-worktype-child-1'), { target: { value: analytics.id } });
    fireEvent.change(screen.getByTestId('full-child-employee-child-1'), { target: { value: ivanov.id } });
    fireEvent.change(screen.getByTestId('full-child-estimate-child-1'), { target: { value: '480' } });
    fireEvent.change(screen.getByTestId('full-child-duration-child-1'), { target: { value: '2' } });

    fireEvent.click(screen.getByTestId('full-add-child'));
    fireEvent.change(screen.getByTestId('full-child-title-child-2'), { target: { value: 'Разработка' } });
    fireEvent.change(screen.getByTestId('full-child-key-child-2'), { target: { value: 'tt-952' } });
    fireEvent.change(screen.getByTestId('full-child-worktype-child-2'), { target: { value: dev.id } });
    fireEvent.change(screen.getByTestId('full-child-employee-child-2'), { target: { value: siderov.id } });
    fireEvent.change(screen.getByTestId('full-child-estimate-child-2'), { target: { value: '960' } });

    // Dependency between local rows: valid edge accepted, inverse cycle rejected
    fireEvent.change(screen.getByTestId('full-edge-pred'), { target: { value: 'child-1' } });
    fireEvent.change(screen.getByTestId('full-edge-succ'), { target: { value: 'child-2' } });
    fireEvent.click(screen.getByTestId('full-edge-add'));
    expect(screen.getByTestId('full-edge-child-1-child-2')).toBeInTheDocument();
    fireEvent.change(screen.getByTestId('full-edge-pred'), { target: { value: 'child-2' } });
    fireEvent.change(screen.getByTestId('full-edge-succ'), { target: { value: 'child-1' } });
    fireEvent.click(screen.getByTestId('full-edge-add'));
    await waitFor(() => expect(screen.getByTestId('full-error')).toHaveTextContent(/цикл/i));
    expect(screen.queryByTestId('full-edge-child-2-child-1')).toBeNull();

    fireEvent.change(screen.getByTestId('full-lead'), { target: { value: ivanov.id } });
    // Submit without deadline: nothing saved, fields and rows stay
    fireEvent.click(screen.getByTestId('full-submit'));
    await waitFor(() => expect(screen.getByTestId('full-error')).toHaveTextContent('Укажите согласованный срок'));
    expect(adapter.calls).toHaveLength(0);
    expect(store.getWorkspace().rev).toBe(ws0.rev);
    expect(store.getWorkspace().tasks).toHaveLength(ws0.tasks.length);
    expect(screen.getByTestId('full-title')).toHaveValue('Полная составная');
    expect(screen.getByTestId('full-description')).toHaveValue('Описание родителя');
    expect(screen.getByTestId('full-child-title-child-1')).toHaveValue('Аналитика');
    expect(screen.getByTestId('full-child-estimate-child-2')).toHaveValue('960');
    expect(screen.getByTestId('full-lead')).toHaveValue(ivanov.id);

    fireEvent.change(screen.getByTestId('full-deadline'), { target: { value: '2026-12-31' } });
    fireEvent.click(screen.getByTestId('full-submit'));
    await waitFor(() => expect(screen.queryByTestId('create-modal')).toBeNull());
    expect(adapter.calls).toHaveLength(1);
    const ws = store.getWorkspace();
    expect(ws.rev).toBe(ws0.rev + 1);
    const parent = ws.tasks.find((t) => t.jiraKey === 'TT-950')!;
    expect(parent.kind).toBe('composite');
    expect(parent.description).toBe('Описание родителя');
    const comp = ws.composites.find((c) => c.taskId === parent.id)!;
    expect(comp.leadAnalystId).toBe(ivanov.id);
    expect(comp.deadline).toBe('2026-12-31');
    expect(comp.initialDeadline).toBe('2026-12-31');
    const children = ws.tasks.filter((t) => t.parentId === parent.id).sort((a, b) => a.position - b.position);
    expect(children.map((c) => c.title)).toEqual(['Аналитика', 'Разработка']);
    expect(children.map((c) => c.jiraKey)).toEqual(['TT-951', 'TT-952']);
    const cyc1 = ws.cycles.find((c) => c.taskId === children[0].id)!;
    const cyc2 = ws.cycles.find((c) => c.taskId === children[1].id)!;
    expect(cyc1).toMatchObject({ employeeId: ivanov.id, estimateMin: 480, requestedDays: 2 });
    expect(cyc2).toMatchObject({ employeeId: siderov.id, estimateMin: 960 });
    expect(ws.atomics.find((a) => a.taskId === children[0].id)?.workTypeId).toBe(analytics.id);
    expect(ws.atomics.find((a) => a.taskId === children[1].id)?.workTypeId).toBe(dev.id);
    expect(
      ws.dependencies.some((d) => d.predecessorId === children[0].id && d.successorId === children[1].id),
    ).toBe(true);
    const group = screen.getByTestId(`backlog-group-${parent.id}`);
    expect(within(group).getAllByRole('button')).toHaveLength(2);
    expect(selectPlannerBars(ws).some((b) => b.taskId === parent.id || children.some((c) => c.id === b.taskId))).toBe(false);
  });

  it('T20 full form standalone atomic has no deadline field and saves optional fields', async () => {
    const { ws0, adapter, store } = wired();
    const ivanov = emp(ws0, 'Иванов');
    const analytics = wt(ws0, 'Аналитика');
    render(<Harness store={store} />);
    fireEvent.click(screen.getByTestId('btn-create-task'));
    fireEvent.click(screen.getByTestId('create-tab-full'));
    expect(screen.queryByTestId('full-deadline')).toBeNull();

    fireEvent.change(screen.getByTestId('full-title'), { target: { value: 'Одиночная полная' } });
    fireEvent.change(screen.getByTestId('full-jira'), { target: { value: 'tt-960' } });
    fireEvent.change(screen.getByTestId('full-worktype'), { target: { value: analytics.id } });
    fireEvent.change(screen.getByTestId('full-employee'), { target: { value: ivanov.id } });
    fireEvent.change(screen.getByTestId('full-estimate'), { target: { value: '240' } });
    fireEvent.change(screen.getByTestId('full-duration'), { target: { value: '3' } });
    fireEvent.click(screen.getByTestId('full-submit'));
    await waitFor(() => expect(screen.queryByTestId('create-modal')).toBeNull());
    expect(adapter.calls).toHaveLength(1);
    const ws = store.getWorkspace();
    const task = ws.tasks.find((t) => t.jiraKey === 'TT-960')!;
    expect(task.kind).toBe('atomic');
    expect(ws.atomics.find((a) => a.taskId === task.id)?.workTypeId).toBe(analytics.id);
    const cycle = ws.cycles.find((c) => c.taskId === task.id)!;
    expect(cycle).toMatchObject({ employeeId: ivanov.id, estimateMin: 240, requestedDays: 3 });
    expect(cycle.periods).toEqual([]);
    expect(selectBacklogItems(ws).some((b) => b.taskId === task.id)).toBe(true);
  });

  it('T20 full form applies template, requires deadline and cancel leaves no empty tree', async () => {
    const { ws0, adapter, store } = wired();
    const template = ws0.templates.find((t) => !t.archivedAt)!;
    render(
      <CreateTask
        ws={ws0}
        dispatch={(c) => store.dispatch(c)}
        onCreated={() => undefined}
        onCancel={() => undefined}
      />,
    );
    expect(screen.queryByTestId('full-deadline')).toBeNull();
    fireEvent.change(screen.getByTestId('full-template'), { target: { value: template.id } });
    fireEvent.click(screen.getByTestId('full-apply-template'));
    expect(screen.getByTestId('full-deadline')).toBeInTheDocument();
    expect(screen.getByTestId('full-title')).toHaveValue(template.name);
    const titleInputs = screen.getAllByTestId(/^full-child-title-/);
    expect(titleInputs.map((el) => (el as HTMLInputElement).value)).toEqual(['Аналитика', 'Разработка', 'Тестирование']);
    fireEvent.change(screen.getByTestId('full-title'), { target: { value: 'Из шаблона' } });
    fireEvent.click(screen.getByTestId('full-submit'));
    await waitFor(() => expect(screen.getByTestId('full-error')).toHaveTextContent('Укажите согласованный срок'));
    expect(adapter.calls).toHaveLength(0);
    expect(store.getWorkspace().rev).toBe(ws0.rev);
    // cancel: no empty composite or children left behind
    fireEvent.click(screen.getByTestId('full-cancel'));
    expect(adapter.calls).toHaveLength(0);
    expect(store.getWorkspace().tasks).toHaveLength(ws0.tasks.length);
    expect(store.getWorkspace().composites).toHaveLength(ws0.composites.length);
  });

  it('T20 range create fills employee/start/duration from selection and places one bar', async () => {
    const { ws0, adapter, store } = wired();
    const siderov = emp(ws0, 'Сидоров');
    const onCreated = vi.fn();
    render(
      <RangeCreate
        ws={ws0}
        dispatch={(c) => store.dispatch(c)}
        initial={{ employeeId: siderov.id, startDay: '2026-12-11', endDay: '2026-12-14' }}
        onCreated={onCreated}
        onCancel={() => undefined}
      />,
    );
    expect(screen.getByTestId('range-create')).toBeInTheDocument();
    // No template choice and no subtask creation on the calendar
    expect(screen.queryByTestId('quick-template')).toBeNull();
    expect(screen.queryByTestId('full-template')).toBeNull();
    expect(screen.queryByTestId('full-add-child')).toBeNull();
    expect(screen.queryByTestId('range-deadline')).toBeNull();
    // Calendar-aware defaults: Fri 11 and Mon 14 are working days, weekend 12–13 skipped
    expect(screen.getByTestId('range-employee')).toHaveValue(siderov.id);
    expect(screen.getByTestId('range-start')).toHaveValue('2026-12-11');
    expect(screen.getByTestId('range-duration')).toHaveValue('2');

    fireEvent.change(screen.getByTestId('range-title'), { target: { value: '  ' } });
    fireEvent.click(screen.getByTestId('range-submit'));
    await waitFor(() => expect(screen.getByTestId('range-error')).toHaveTextContent(/пустым/i));
    expect(adapter.calls).toHaveLength(0);

    fireEvent.change(screen.getByTestId('range-title'), { target: { value: 'Задача из выделения' } });
    fireEvent.change(screen.getByTestId('range-jira'), { target: { value: 'tt-940' } });
    fireEvent.click(screen.getByTestId('range-submit'));
    await waitFor(() => expect(onCreated).toHaveBeenCalled());
    expect(adapter.calls).toHaveLength(1);
    const ws = store.getWorkspace();
    const task = ws.tasks.find((t) => t.jiraKey === 'TT-940')!;
    expect(task.kind).toBe('atomic');
    const cycle = ws.cycles.find((c) => c.taskId === task.id)!;
    expect(cycle.employeeId).toBe(siderov.id);
    expect(cycle.requestedDays).toBe(2);
    expect(cycle.periods).toHaveLength(1);
    expect(cycle.periods[0]).toMatchObject({ start: '2026-12-11', end: '2026-12-14', workDays: 2 });
    // one bar in the selected row, no duplicate in «Без плана»
    expect(selectPlannerBars(ws).filter((b) => b.taskId === task.id)).toHaveLength(1);
    expect(selectBacklogItems(ws).some((b) => b.taskId === task.id)).toBe(false);
  });

  it('T20 range create weekend-only selection defaults to one day and snaps to a workday', async () => {
    const { ws0, adapter, store } = wired();
    const siderov = emp(ws0, 'Сидоров');
    const onCreated = vi.fn();
    render(
      <RangeCreate
        ws={ws0}
        dispatch={(c) => store.dispatch(c)}
        initial={{ employeeId: siderov.id, startDay: '2026-12-12', endDay: '2026-12-13' }}
        onCreated={onCreated}
        onCancel={() => undefined}
      />,
    );
    expect(screen.getByTestId('range-duration')).toHaveValue('1');
    fireEvent.change(screen.getByTestId('range-title'), { target: { value: 'С выходных' } });
    fireEvent.click(screen.getByTestId('range-submit'));
    await waitFor(() => expect(onCreated).toHaveBeenCalled());
    expect(adapter.calls).toHaveLength(1);
    const ws = store.getWorkspace();
    const task = ws.tasks.find((t) => t.title === 'С выходных')!;
    const cycle = ws.cycles.find((c) => c.taskId === task.id)!;
    expect(cycle.periods[0]).toMatchObject({ start: '2026-12-14', end: '2026-12-14', workDays: 1 });
  });

  it('T20 range create cancel leaves no records', async () => {
    const { ws0, adapter, store } = wired();
    const siderov = emp(ws0, 'Сидоров');
    const onCancel = vi.fn();
    render(
      <RangeCreate
        ws={ws0}
        dispatch={(c) => store.dispatch(c)}
        initial={{ employeeId: siderov.id, startDay: '2026-12-14', endDay: '2026-12-15' }}
        onCreated={() => undefined}
        onCancel={onCancel}
      />,
    );
    fireEvent.change(screen.getByTestId('range-title'), { target: { value: 'Отмена диапазона' } });
    fireEvent.click(screen.getByTestId('range-cancel'));
    expect(onCancel).toHaveBeenCalled();
    expect(adapter.calls).toHaveLength(0);
    expect(store.getWorkspace().rev).toBe(ws0.rev);
    expect(store.getWorkspace().tasks.some((t) => t.title === 'Отмена диапазона')).toBe(false);
  });

  it('T20 planner opens range create from a calendar day selection and modal from toolbar', async () => {
    const { ws0, adapter, store } = wired();
    const siderov = emp(ws0, 'Сидоров');
    const { container } = render(<Harness store={store} />);

    // Toolbar opens quick create; tabs switch between quick and full; Escape closes the modal
    fireEvent.click(screen.getByTestId('btn-create-task'));
    expect(screen.getByTestId('quick-create')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('create-tab-full'));
    expect(screen.getByTestId('full-create')).toBeInTheDocument();
    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByTestId('create-modal')).toBeNull());

    // Selection on an empty day cell opens the range form prefilled from that row and day
    const cell = container.querySelector(`.day-col[data-employee="${siderov.id}"][data-day="2026-12-14"]`) as HTMLElement;
    expect(cell).toBeTruthy();
    fireEvent.pointerDown(cell, { pointerId: 7, button: 0, pointerType: 'mouse' });
    expect(screen.getByTestId('range-selection')).toBeInTheDocument();
    fireEvent.pointerUp(window, { pointerId: 7 });
    await waitFor(() => expect(screen.getByTestId('range-create')).toBeInTheDocument());
    expect(screen.queryByTestId('range-selection')).toBeNull();
    expect(screen.getByTestId('range-employee')).toHaveValue(siderov.id);
    expect(screen.getByTestId('range-start')).toHaveValue('2026-12-14');
    expect(screen.getByTestId('range-duration')).toHaveValue('1');
    expect(screen.queryByTestId('quick-template')).toBeNull();
    expect(screen.queryByTestId('full-add-child')).toBeNull();
    fireEvent.click(screen.getByTestId('range-cancel'));
    await waitFor(() => expect(screen.queryByTestId('create-modal')).toBeNull());
    expect(adapter.calls).toHaveLength(0);
    expect(store.getWorkspace().rev).toBe(ws0.rev);
  });
});
