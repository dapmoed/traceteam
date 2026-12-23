import { describe, expect, it } from 'vitest';
import { makeDemo } from '../../src/dev/demo';
import { createFakeAdapter } from '../../src/dev/fakeAdapter';
import { WorkspaceStore } from '../../src/application/store';
import { createTree } from '../../src/domain/tasks';
import {
  cloneDraft,
  instantiate,
  removeDraftRow,
  repeatRow,
  setDraftDeadline,
  validateDraftEdge,
} from '../../src/domain/templates';
import type { Context, Template, TemplateEdge, TemplateRow } from '../../src/domain/model';

function ctx(overrides: Partial<Context> = {}): Context {
  return {
    now: '2026-12-09T10:00:00Z',
    today: '2026-12-09',
    operationId: 'op-tree',
    meetingId: null,
    newIds: [],
    ...overrides,
  };
}

describe('T11 tree creation and templates', () => {
  it('T11 standalone atomic task is created from one title', () => {
    const tree = createTree({ title: '  Оформить договор  ' }, ctx({ newIds: ['t1', 'c1'] }));
    expect(tree.composite).toBeNull();
    expect(tree.children).toHaveLength(0);
    expect(tree.rootTask.kind).toBe('atomic');
    expect(tree.rootTask.title).toBe('Оформить договор');
    expect(tree.rootAtomic?.status).toBe('open');
    expect(tree.rootAtomic?.latestCycleId).toBe('c1');
    expect(tree.rootCycle?.sequence).toBe(1);
    expect(tree.rootCycle?.periods).toEqual([]);
    expect(tree.rootCycle?.openedOn).toBe('2026-12-09');
  });

  it('T11 blank titles and invalid estimates are rejected', () => {
    expect(() => createTree({ title: '   ' }, ctx())).toThrow(/пустым/i);
    expect(() =>
      createTree({ title: 'Родитель', deadline: '2026-12-31', children: [{ title: '  ' }] }, ctx()),
    ).toThrow(/пустым/i);
    expect(() =>
      createTree({ title: 'Родитель', deadline: '2026-12-31', children: [{ title: 'Ребёнок', estimateMin: -5 }] }, ctx()),
    ).toThrow(/Оценка/i);
    expect(() =>
      createTree({ title: 'Родитель', deadline: '2026-12-31', children: [{ title: 'Ребёнок', requestedDays: 0 }] }, ctx()),
    ).toThrow(/Длительность/i);
  });

  it('T11 composite requires an Agreed deadline and sets initialDeadline equal to deadline', () => {
    expect(() =>
      createTree({ title: 'Родитель', children: [{ title: 'Ребёнок' }] }, ctx()),
    ).toThrow(/Agreed deadline/i);
    expect(() =>
      createTree({ title: 'Родитель', deadline: '31.12.2026', children: [{ title: 'Ребёнок' }] }, ctx()),
    ).toThrow(/Agreed deadline/i);

    const tree = createTree(
      {
        title: 'Родитель',
        deadline: '2026-12-31',
        leadAnalystId: 'emp-1',
        children: [
          { title: 'Аналитика', workTypeId: 'wt-1', estimateMin: 480 },
          { title: 'Разработка', workTypeId: 'wt-2', employeeId: 'emp-3', requestedDays: 3 },
        ],
      },
      ctx({ newIds: ['root', 'ch1', 'cc1', 'ch2', 'cc2'] }),
    );
    expect(tree.rootTask.kind).toBe('composite');
    expect(tree.composite?.initialDeadline).toBe('2026-12-31');
    expect(tree.composite?.deadline).toBe('2026-12-31');
    expect(tree.composite?.leadAnalystId).toBe('emp-1');
    expect(tree.rootAtomic).toBeNull();
    expect(tree.children).toHaveLength(2);
    expect(tree.children[0].task.kind).toBe('atomic');
    expect(tree.children[0].task.parentId).toBe('root');
    expect(tree.children[0].task.position).toBe(0);
    expect(tree.children[0].atomic.status).toBe('open');
    expect(tree.children[1].task.parentId).toBe('root');
    expect(tree.children[1].task.position).toBe(1);
    expect(tree.children[1].cycle.employeeId).toBe('emp-3');
    expect(tree.children[1].cycle.requestedDays).toBe(3);
    // two hierarchy levels only: children have no children
    expect(tree.children.every((c) => c.task.parentId === tree.rootTask.id)).toBe(true);
  });

  it('T11 instantiate copies template values and local rows/edges do not depend on template afterwards', () => {
    const template: Template = { id: 'tpl-1', name: 'Фича', description: 'Описание', archivedAt: null };
    const rows: TemplateRow[] = [
      { id: 'r1', templateId: 'tpl-1', position: 0, title: 'Аналитика', workTypeId: 'wt-1', durationDays: 2, estimateMin: 960 },
      { id: 'r2', templateId: 'tpl-1', position: 1, title: 'Разработка', workTypeId: 'wt-2', durationDays: 5, estimateMin: 2400 },
      { id: 'r3', templateId: 'tpl-2', position: 0, title: 'Чужой шаблон', workTypeId: null, durationDays: 1, estimateMin: 480 },
    ];
    const edges: TemplateEdge[] = [{ templateId: 'tpl-1', predecessorRowId: 'r1', successorRowId: 'r2' }];
    const draft = instantiate(template, rows, edges, ctx({ newIds: ['local-1', 'local-2'] }));
    expect(draft.title).toBe('Фича');
    expect(draft.deadline).toBeNull();
    expect(draft.rows).toHaveLength(2);
    expect(draft.rows[0]).toEqual({
      localId: 'local-1',
      title: 'Аналитика',
      workTypeId: 'wt-1',
      durationDays: 2,
      estimateMin: 960,
    });
    expect(draft.rows[1].localId).toBe('local-2');
    expect(draft.edges).toEqual([{ predecessorLocalId: 'local-1', successorLocalId: 'local-2' }]);

    // Later edits of template rows/edges must not change the draft or existing work
    rows[0].title = 'Изменено';
    edges.pop();
    expect(draft.rows[0].title).toBe('Аналитика');
    expect(draft.edges).toHaveLength(1);

    // The draft copy is independent as well
    const clone = cloneDraft(draft);
    clone.rows[0].title = 'Другое';
    expect(draft.rows[0].title).toBe('Аналитика');

    // Agreed deadline is required before creation
    expect(() => setDraftDeadline(draft, '2026/12/31')).toThrow(/Некорректная дата/i);
    const confirmed = setDraftDeadline(draft, '2026-12-31');
    expect(confirmed.deadline).toBe('2026-12-31');

    // Repeat copies values; removing a row removes its edges
    const repeated = repeatRow(draft.rows[1], 'local-3');
    expect(repeated).toEqual({ ...draft.rows[1], localId: 'local-3' });
    const trimmed = removeDraftRow(draft, 'local-1');
    expect(trimmed.rows).toHaveLength(1);
    expect(trimmed.edges).toHaveLength(0);

    // Archived template cannot be instantiated
    expect(() => instantiate({ ...template, archivedAt: '2026-12-10T10:00:00Z' }, rows, edges, ctx())).toThrow(/архиве/i);
  });

  it('T11 draft edge validation rejects self, duplicate and cycles', () => {
    const rows = [
      { localId: 'a', title: 'A', workTypeId: null, durationDays: 1, estimateMin: 480 },
      { localId: 'b', title: 'B', workTypeId: null, durationDays: 1, estimateMin: 480 },
      { localId: 'c', title: 'C', workTypeId: null, durationDays: 1, estimateMin: 480 },
    ];
    const edges = [
      { predecessorLocalId: 'a', successorLocalId: 'b' },
      { predecessorLocalId: 'b', successorLocalId: 'c' },
    ];
    expect(validateDraftEdge(rows, edges, { predecessorLocalId: 'a', successorLocalId: 'a' })).toMatch(/себя/);
    expect(validateDraftEdge(rows, edges, { predecessorLocalId: 'a', successorLocalId: 'b' })).toMatch(/существует/);
    expect(validateDraftEdge(rows, edges, { predecessorLocalId: 'c', successorLocalId: 'a' })).toMatch(/цикл/);
    expect(validateDraftEdge(rows, edges, { predecessorLocalId: 'a', successorLocalId: 'c' })).toBeNull();
  });

  it('T11 template CRUD through store does not change existing work', async () => {
    const ws0 = makeDemo(42, '2026-12-09');
    const adapter = createFakeAdapter(ws0);
    const store = new WorkspaceStore(adapter, ws0);
    const beforeTasks = store.getWorkspace().tasks.length;
    const created = await store.dispatch({ type: 'createTemplate', name: 'Новый шаблон', description: 'Описание' });
    expect(created.ok).toBe(true);
    const tpl = store.getWorkspace().templates.find((t) => t.name === 'Новый шаблон')!;
    expect(tpl).toBeTruthy();

    const r1 = await store.dispatch({ type: 'addTemplateRow', templateId: tpl.id, title: 'Аналитика', durationDays: 2, estimateMin: 960 });
    const r2 = await store.dispatch({ type: 'addTemplateRow', templateId: tpl.id, title: 'Разработка', durationDays: 4, estimateMin: 1920 });
    expect(r1.ok && r2.ok).toBe(true);
    const rows = store.getWorkspace().templateRows.filter((r) => r.templateId === tpl.id);
    expect(rows).toHaveLength(2);

    const edge = await store.dispatch({
      type: 'addTemplateEdge',
      templateId: tpl.id,
      predecessorRowId: rows[0].id,
      successorRowId: rows[1].id,
    });
    expect(edge.ok).toBe(true);
    const cycle = await store.dispatch({
      type: 'addTemplateEdge',
      templateId: tpl.id,
      predecessorRowId: rows[1].id,
      successorRowId: rows[0].id,
    });
    expect(cycle.ok).toBe(false);
    expect(store.getWorkspace().templateEdges.filter((e) => e.templateId === tpl.id)).toHaveLength(1);

    const renamed = await store.dispatch({ type: 'setField', entity: 'template', id: tpl.id, field: 'name', value: 'Шаблон v2' });
    expect(renamed.ok).toBe(true);
    const removed = await store.dispatch({ type: 'removeTemplateRow', templateId: tpl.id, rowId: rows[0].id });
    expect(removed.ok).toBe(true);
    expect(store.getWorkspace().templateRows.filter((r) => r.templateId === tpl.id)).toHaveLength(1);
    expect(store.getWorkspace().templateEdges.filter((e) => e.templateId === tpl.id)).toHaveLength(0);

    const deleted = await store.dispatch({ type: 'deleteTemplate', templateId: tpl.id });
    expect(deleted.ok).toBe(true);
    expect(store.getWorkspace().templates.find((t) => t.id === tpl.id)?.archivedAt).toBeTruthy();
    expect(store.getWorkspace().tasks.length).toBe(beforeTasks);
  });
});
