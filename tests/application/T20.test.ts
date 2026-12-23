import { describe, expect, it } from 'vitest';
import { makeDemo } from '../../src/dev/demo';
import { createFakeAdapter } from '../../src/dev/fakeAdapter';
import { WorkspaceStore } from '../../src/application/store';
import { selectBacklogItems, selectPlannerBars } from '../../src/application/selectors';
import type { Workspace } from '../../src/domain/model';

function wired(initial?: Workspace) {
  const ws0 = initial ?? makeDemo(42, '2026-12-09');
  const adapter = createFakeAdapter(ws0);
  const store = new WorkspaceStore(adapter, ws0);
  return { ws0, adapter, store };
}

const emp = (ws: Workspace, name: string) => ws.employees.find((e) => e.fullName.startsWith(name))!;
const wt = (ws: Workspace, name: string) => ws.workTypes.find((w) => w.name === name)!;

describe('T20 create task tree command', () => {
  it('T20 standalone atomic task needs only a title and goes to the backlog', async () => {
    const { ws0, store, adapter } = wired();
    const backlogBefore = selectBacklogItems(ws0).length;
    const res = await store.dispatch({
      type: 'createTaskTree',
      input: { title: '  Оформить договор  ', jiraKey: 'tt-900' },
    });
    expect(res.ok).toBe(true);
    const ws = store.getWorkspace();
    expect(adapter.calls).toHaveLength(1);
    expect(ws.rev).toBe(ws0.rev + 1);
    expect(adapter.calls[0].writes.map((w) => w.entity)).toEqual(['task', 'atomic', 'cycle']);

    const created = ws.tasks.find((t) => t.title === 'Оформить договор')!;
    expect(created.kind).toBe('atomic');
    expect(created.parentId).toBeNull();
    expect(created.jiraKey).toBe('TT-900');
    expect(ws.atomics.find((a) => a.taskId === created.id)?.status).toBe('open');
    const cycle = ws.cycles.find((c) => c.taskId === created.id)!;
    expect(cycle.periods).toEqual([]);
    expect(cycle.employeeId).toBeNull();
    expect(cycle.requestedDays).toBeNull();
    expect(cycle.openedOn).toBe('2026-12-09');

    const backlog = selectBacklogItems(ws);
    expect(backlog).toHaveLength(backlogBefore + 1);
    const item = backlog.find((b) => b.taskId === created.id)!;
    expect(item.parentId).toBeNull();
    expect(item.jiraKey).toBe('TT-900');
    expect(selectPlannerBars(ws).some((b) => b.taskId === created.id)).toBe(false);
  });

  it('T20 blank title and invalid fields are rejected without any partial record', async () => {
    const { ws0, store, adapter } = wired();
    const titles = ['   ', ''];
    for (const title of titles) {
      const res = await store.dispatch({ type: 'createTaskTree', input: { title } });
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.error.field).toBe('title');
        expect(res.error.message).toMatch(/пустым/i);
      }
    }
    const ivanov = emp(ws0, 'Иванов');
    const invalid = [
      { title: 'Задача', estimateMin: -5 },
      { title: 'Задача', requestedDays: 0 },
      { title: 'Задача', workTypeId: 'missing-work-type' },
      { title: 'Задача', employeeId: 'missing-employee' },
      {
        title: 'Родитель',
        deadline: '2026-12-31',
        children: [{ title: '  ' }],
      },
      {
        title: 'Родитель',
        deadline: '2026-12-31',
        children: [{ title: 'Ребёнок', estimateMin: -1 }],
      },
      {
        title: 'Родитель',
        deadline: '2026-12-31',
        children: [{ title: 'Ребёнок', requestedDays: 0 }],
      },
      {
        title: 'Родитель',
        deadline: '2026-12-31',
        children: [{ title: 'Ребёнок', employeeId: 'missing-employee' }],
      },
      {
        title: 'Родитель',
        deadline: '2026-12-31',
        children: [{ title: 'Ребёнок', workTypeId: 'missing-work-type' }],
      },
      {
        title: 'Одиночная',
        leadAnalystId: ivanov.id,
      },
    ];
    for (const input of invalid) {
      const res = await store.dispatch({ type: 'createTaskTree', input: input as never });
      expect(res.ok, JSON.stringify(input)).toBe(false);
    }
    expect(adapter.calls).toHaveLength(0);
    expect(store.getWorkspace().rev).toBe(ws0.rev);
    expect(store.getWorkspace().tasks.map((t) => t.id)).toEqual(ws0.tasks.map((t) => t.id));
  });

  it('T20 composite requires Agreed deadline and creates the whole tree in one command', async () => {
    const { ws0, store, adapter } = wired();
    const ivanov = emp(ws0, 'Иванов');
    const siderov = emp(ws0, 'Сидоров');
    const analytics = wt(ws0, 'Аналитика');
    const dev = wt(ws0, 'Разработка');
    const qa = wt(ws0, 'Тестирование');

    // Missing deadline: neither parent nor children are written, hint is shown.
    const missing = await store.dispatch({
      type: 'createTaskTree',
      input: { title: 'Родитель без срока', children: [{ title: 'Ребёнок' }] },
    });
    expect(missing.ok).toBe(false);
    if (!missing.ok) {
      expect(missing.error.field).toBe('deadline');
      expect(missing.error.message).toBe('Укажите согласованный срок');
    }
    expect(adapter.calls).toHaveLength(0);
    expect(store.getWorkspace().rev).toBe(ws0.rev);
    expect(store.getWorkspace().tasks.some((t) => t.title === 'Родитель без срока')).toBe(false);

    const tasksBefore = store.getWorkspace().tasks.length;
    const res = await store.dispatch({
      type: 'createTaskTree',
      input: {
        title: 'Запуск модуля',
        description: 'Описание родителя',
        jiraKey: 'tt-910',
        deadline: '2026-12-31',
        leadAnalystId: ivanov.id,
        children: [
          {
            title: 'Аналитика',
            jiraKey: 'tt-911',
            workTypeId: analytics.id,
            employeeId: ivanov.id,
            estimateMin: 480,
          },
          {
            title: 'Разработка',
            jiraKey: 'tt-912',
            workTypeId: dev.id,
            employeeId: siderov.id,
            requestedDays: 3,
          },
          { title: 'Тестирование', jiraKey: 'tt-913', workTypeId: qa.id, estimateMin: 240 },
        ],
        dependencies: [
          { predecessorIndex: 0, successorIndex: 1 },
          { predecessorIndex: 1, successorIndex: 2 },
        ],
      },
    });
    expect(res.ok).toBe(true);
    const ws = store.getWorkspace();
    expect(adapter.calls).toHaveLength(1);
    expect(ws.rev).toBe(ws0.rev + 1);

    const entities = adapter.calls[0].writes.map((w) => w.entity);
    expect(entities.slice(0, 2)).toEqual(['task', 'composite']);
    expect(entities.filter((e) => e === 'task')).toHaveLength(4);
    expect(entities.filter((e) => e === 'atomic')).toHaveLength(3);
    expect(entities.filter((e) => e === 'cycle')).toHaveLength(3);
    expect(entities.filter((e) => e === 'dependency')).toHaveLength(2);
    // composite is written before its children, dependencies after all tasks
    expect(entities.lastIndexOf('composite')).toBeLessThan(entities.indexOf('atomic'));
    expect(entities.indexOf('dependency')).toBeGreaterThan(entities.lastIndexOf('task'));

    const parent = ws.tasks.find((t) => t.jiraKey === 'TT-910')!;
    expect(parent.kind).toBe('composite');
    expect(parent.title).toBe('Запуск модуля');
    expect(parent.description).toBe('Описание родителя');
    const comp = ws.composites.find((c) => c.taskId === parent.id)!;
    expect(comp.leadAnalystId).toBe(ivanov.id);
    expect(comp.deadline).toBe('2026-12-31');
    expect(comp.initialDeadline).toBe('2026-12-31');
    expect(comp.closedOn).toBeNull();

    expect(ws.tasks).toHaveLength(tasksBefore + 4);
    const children = ws.tasks.filter((t) => t.parentId === parent.id).sort((a, b) => a.position - b.position);
    expect(children.map((c) => c.title)).toEqual(['Аналитика', 'Разработка', 'Тестирование']);
    expect(children.map((c) => c.jiraKey)).toEqual(['TT-911', 'TT-912', 'TT-913']);
    expect(children.every((c) => c.kind === 'atomic')).toBe(true);
    const childCycles = children.map((c) => ws.cycles.find((cy) => cy.taskId === c.id)!);
    expect(children.map((c) => ws.atomics.find((a) => a.taskId === c.id)?.workTypeId)).toEqual([
      analytics.id,
      dev.id,
      qa.id,
    ]);
    expect(childCycles[0].employeeId).toBe(ivanov.id);
    expect(childCycles[0].estimateMin).toBe(480);
    expect(childCycles[1].employeeId).toBe(siderov.id);
    expect(childCycles[1].requestedDays).toBe(3);
    expect(childCycles[2].estimateMin).toBe(240);
    expect(childCycles.every((c) => c.periods.length === 0)).toBe(true);

    const deps = ws.dependencies.slice(-2);
    expect(deps).toEqual([
      { id: expect.any(String), predecessorId: children[0].id, successorId: children[1].id },
      { id: expect.any(String), predecessorId: children[1].id, successorId: children[2].id },
    ]);

    // Children are unplanned atomics: they appear in «Без плана» under the parent, not on the calendar.
    const backlog = selectBacklogItems(ws);
    const planned = backlog.filter((b) => b.parentId === parent.id);
    expect(planned.map((p) => p.title).sort()).toEqual(['Аналитика', 'Разработка', 'Тестирование']);
    expect(selectPlannerBars(ws).some((b) => b.taskId === parent.id || children.some((c) => c.id === b.taskId))).toBe(false);
  });

  it('T20 invalid dependency indices, self-links, duplicates and cycles are rejected', async () => {
    const { ws0, store, adapter } = wired();
    const base = {
      title: 'Родитель',
      deadline: '2026-12-31',
      children: [{ title: 'А' }, { title: 'Б' }],
    };
    const cases = [
      [{ predecessorIndex: 0, successorIndex: 0 }],
      [{ predecessorIndex: 0, successorIndex: 1 }, { predecessorIndex: 0, successorIndex: 1 }],
      [{ predecessorIndex: 0, successorIndex: 1 }, { predecessorIndex: 1, successorIndex: 0 }],
      [{ predecessorIndex: 0, successorIndex: 5 }],
      [{ predecessorIndex: -1, successorIndex: 1 }],
    ];
    for (const dependencies of cases) {
      const res = await store.dispatch({ type: 'createTaskTree', input: { ...base, dependencies } });
      expect(res.ok, JSON.stringify(dependencies)).toBe(false);
    }
    // relations cannot be defined without subtasks
    const noChildren = await store.dispatch({
      type: 'createTaskTree',
      input: { title: 'Одиночная', dependencies: [{ predecessorIndex: 0, successorIndex: 1 }] },
    });
    expect(noChildren.ok).toBe(false);
    expect(adapter.calls).toHaveLength(0);
    expect(store.getWorkspace().rev).toBe(ws0.rev);
    expect(store.getWorkspace().tasks.map((t) => t.id)).toEqual(ws0.tasks.map((t) => t.id));
  });

  it('T20 atomic task with optional fields keeps independent estimate and duration', async () => {
    const { ws0, store, adapter } = wired();
    const ivanov = emp(ws0, 'Иванов');
    const analytics = wt(ws0, 'Аналитика');
    const res = await store.dispatch({
      type: 'createTaskTree',
      input: {
        title: 'Полная форма',
        description: 'Описание',
        jiraKey: 'tt-930',
        workTypeId: analytics.id,
        employeeId: ivanov.id,
        estimateMin: 300,
        requestedDays: 2,
      },
    });
    expect(res.ok).toBe(true);
    expect(adapter.calls).toHaveLength(1);
    const ws = store.getWorkspace();
    const task = ws.tasks.find((t) => t.jiraKey === 'TT-930')!;
    expect(task.kind).toBe('atomic');
    expect(task.description).toBe('Описание');
    expect(ws.atomics.find((a) => a.taskId === task.id)?.workTypeId).toBe(analytics.id);
    const cycle = ws.cycles.find((c) => c.taskId === task.id)!;
    expect(cycle.employeeId).toBe(ivanov.id);
    expect(cycle.estimateMin).toBe(300);
    expect(cycle.requestedDays).toBe(2);
    expect(cycle.periods).toEqual([]);
    expect(selectBacklogItems(ws).some((b) => b.taskId === task.id)).toBe(true);
  });

  it('T20 range creation places one atomic task on the calendar in the same single command', async () => {
    const { ws0, store, adapter } = wired();
    const siderov = emp(ws0, 'Сидоров');
    const dev = wt(ws0, 'Разработка');
    const backlogBefore = selectBacklogItems(ws0).length;
    const res = await store.dispatch({
      type: 'createTaskTree',
      input: {
        title: 'Задача из календаря',
        jiraKey: 'tt-940',
        workTypeId: dev.id,
        employeeId: siderov.id,
        requestedDays: 2,
        placement: { employeeId: siderov.id, start: '2026-12-14' },
      },
    });
    expect(res.ok).toBe(true);
    const ws = store.getWorkspace();
    expect(adapter.calls).toHaveLength(1);
    expect(ws.rev).toBe(ws0.rev + 1);
    const entities = adapter.calls[0].writes.map((w) => w.entity);
    expect(entities.filter((e) => e === 'task')).toHaveLength(1);
    expect(entities).toEqual(expect.arrayContaining(['task', 'atomic', 'cycle', 'baseline_period']));

    const task = ws.tasks.find((t) => t.jiraKey === 'TT-940')!;
    const atomic = ws.atomics.find((a) => a.taskId === task.id)!;
    const cycle = ws.cycles.find((c) => c.taskId === task.id)!;
    expect(cycle.employeeId).toBe(siderov.id);
    expect(cycle.requestedDays).toBe(2);
    expect(cycle.periods).toHaveLength(1);
    expect(cycle.periods[0]).toMatchObject({ start: '2026-12-14', end: '2026-12-15', workDays: 2, gapBefore: 0 });
    expect(atomic.firstPlan).toEqual(cycle.periods);
    const baseline = ws.baselinePeriods.filter((b) => b.taskId === task.id);
    expect(baseline).toHaveLength(1);
    expect(baseline[0]).toMatchObject({ employeeId: siderov.id, start: '2026-12-14', end: '2026-12-15', workDays: 2 });

    // One bar in the selected row, no duplicate in «Без плана».
    expect(selectBacklogItems(ws)).toHaveLength(backlogBefore);
    expect(selectBacklogItems(ws).some((b) => b.taskId === task.id)).toBe(false);
    const bars = selectPlannerBars(ws).filter((b) => b.taskId === task.id);
    expect(bars).toHaveLength(1);
    expect(bars[0]).toMatchObject({ employeeId: siderov.id, period: { start: '2026-12-14', end: '2026-12-15' } });

    // Placement snaps a non-working start day to the next working day (calendar-aware).
    const weekend = await store.dispatch({
      type: 'createTaskTree',
      input: {
        title: 'С выходного дня',
        employeeId: siderov.id,
        requestedDays: 2,
        placement: { employeeId: siderov.id, start: '2026-12-12' },
      },
    });
    expect(weekend.ok).toBe(true);
    const ws2 = store.getWorkspace();
    const task2 = ws2.tasks.find((t) => t.title === 'С выходного дня')!;
    const cycle2 = ws2.cycles.find((c) => c.taskId === task2.id)!;
    expect(cycle2.periods[0]).toMatchObject({ start: '2026-12-14', end: '2026-12-15', workDays: 2 });
  });

  it('T20 range placement is rejected for composite trees and mismatched employee', async () => {
    const { ws0, store, adapter } = wired();
    const siderov = emp(ws0, 'Сидоров');
    const smirnov = emp(ws0, 'Смирнов');
    const composite = await store.dispatch({
      type: 'createTaskTree',
      input: {
        title: 'Родитель на сетке',
        deadline: '2026-12-31',
        children: [{ title: 'Ребёнок' }],
        placement: { employeeId: siderov.id, start: '2026-12-14' },
      },
    });
    expect(composite.ok).toBe(false);
    const mismatch = await store.dispatch({
      type: 'createTaskTree',
      input: {
        title: 'Чужой исполнитель',
        employeeId: siderov.id,
        placement: { employeeId: smirnov.id, start: '2026-12-14' },
      },
    });
    expect(mismatch.ok).toBe(false);
    const badStart = await store.dispatch({
      type: 'createTaskTree',
      input: {
        title: 'Плохая дата',
        placement: { employeeId: siderov.id, start: '31.12.2026' },
      },
    });
    expect(badStart.ok).toBe(false);
    expect(adapter.calls).toHaveLength(0);
    expect(store.getWorkspace().rev).toBe(ws0.rev);
  });
});
