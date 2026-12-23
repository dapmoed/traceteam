import { describe, expect, it } from 'vitest';
import { makeDemo } from '../../src/dev/demo';
import { createFakeAdapter } from '../../src/dev/fakeAdapter';
import { WorkspaceStore } from '../../src/application/store';
import {
  collectTree,
  daysLeft,
  dueGroups,
  groupTaskIds,
  purgePlan,
  restoreGroup,
  trashRetentionDays,
  trashTree,
} from '../../src/application/trash';
import { parentSummary } from '../../src/domain/status';
import type { Workspace } from '../../src/domain/model';

const demo = () => makeDemo(42, '2026-12-09');
const taskByKey = (ws: Workspace, key: string) => ws.tasks.find((t) => t.jiraKey === key)!;

/** Workspace with the composite TT-125 and the listed children; TT-126 is closed. */
function smallWorkspace(childKeys: string[] = ['TT-126', 'TT-127', 'TT-128']): Workspace {
  const ws = demo();
  const parent = taskByKey(ws, 'TT-125');
  const keep = new Set([parent.id, ...childKeys.map((key) => taskByKey(ws, key).id)]);
  ws.tasks = ws.tasks.filter((t) => keep.has(t.id));
  ws.atomics = ws.atomics.filter((a) => keep.has(a.taskId));
  ws.cycles = ws.cycles.filter((c) => keep.has(c.taskId));
  ws.baselinePeriods = ws.baselinePeriods.filter((b) => keep.has(b.taskId));
  ws.dependencies = ws.dependencies.filter(
    (d) => keep.has(d.predecessorId) && keep.has(d.successorId),
  );
  const closed = taskByKey(ws, 'TT-126');
  const atomic = ws.atomics.find((a) => a.taskId === closed.id)!;
  atomic.status = 'closed';
  const cycle = ws.cycles.find((c) => c.taskId === closed.id)!;
  cycle.closedOn = '2026-12-02';
  return ws;
}

function storeOf(ws: Workspace) {
  const adapter = createFakeAdapter(ws);
  const store = new WorkspaceStore(adapter, ws);
  return { adapter, store };
}

const ctxOf = (ws: Workspace, now: string) => ({
  now,
  today: ws.asOfDay,
  operationId: 'op-trash-1',
  meetingId: null,
  newIds: [],
});

describe('T23 trash tree and group restore', () => {
  it('T23 trash tree collects the task with its descendants', () => {
    const ws = smallWorkspace();
    const parent = taskByKey(ws, 'TT-125');
    const ids = collectTree(ws, parent.id);
    expect(ids).toHaveLength(4);
    expect(ids).toContain(taskByKey(ws, 'TT-127').id);
  });

  it('T23 removing the last closed child leaves the parent composite, open and 0%', async () => {
    const ws = smallWorkspace(['TT-126']);
    const { store } = storeOf(ws);
    const parent = taskByKey(ws, 'TT-125');
    const closed = taskByKey(ws, 'TT-126');

    const res = await store.dispatch({ type: 'deleteTask', taskId: closed.id });
    expect(res.ok).toBe(true);
    const next = store.getWorkspace();
    const trashed = next.tasks.find((t) => t.id === closed.id)!;
    expect(trashed.trashGroupId).toBeTruthy();
    expect(next.trashGroups).toHaveLength(1);
    expect(next.trashGroups[0].rootId).toBe(closed.id);
    // The parent stays composite; without children it is open with 0%.
    const parentTask = next.tasks.find((t) => t.id === parent.id)!;
    expect(parentTask.kind).toBe('composite');
    expect(parentTask.trashGroupId).toBeNull();
    expect(parentSummary(next, parent.id)).toEqual({ status: 'open', closed: 0, total: 0, percent: 0 });
  });

  it('T23 restoring a closed child next to an open one gives 50%', async () => {
    const ws = smallWorkspace(['TT-126', 'TT-128']);
    const { store } = storeOf(ws);
    const parent = taskByKey(ws, 'TT-125');
    const closed = taskByKey(ws, 'TT-126');

    await store.dispatch({ type: 'deleteTask', taskId: closed.id });
    const group = store.getWorkspace().trashGroups[0];
    const res = await store.dispatch({ type: 'restoreTrashGroup', groupId: group.id });
    expect(res.ok).toBe(true);

    const next = store.getWorkspace();
    expect(next.tasks.find((t) => t.id === closed.id)!.trashGroupId).toBeNull();
    expect(next.trashGroups).toHaveLength(0);
    const summary = parentSummary(next, parent.id);
    expect(summary.total).toBe(2);
    expect(summary.closed).toBe(1);
    expect(summary.percent).toBe(50);
    expect(summary.status).toBe('active');
  });

  it('T23 restore is blocked when the key is already taken', () => {
    const ws = smallWorkspace();
    const closed = taskByKey(ws, 'TT-126');
    const plan = trashTree(ws, closed.id, ctxOf(ws, '2026-12-10T10:00:00.000Z'), 'group-1')!;
    const withTrash: Workspace = {
      ...ws,
      trashGroups: [plan.group],
      tasks: ws.tasks.map((t) => (t.id === closed.id ? { ...t, trashGroupId: 'group-1' } : t)),
    };
    // Another task took the same key while the work was in the trash.
    const conflict = { ...taskByKey(ws, 'TT-128'), id: 'conflict-1', jiraKey: 'TT-126', trashGroupId: null };
    const withConflict: Workspace = { ...withTrash, tasks: [...withTrash.tasks, conflict] };
    const blocked = restoreGroup(withConflict, 'group-1');
    expect(blocked.blocked).toContain('TT-126');
    expect(blocked.taskIds).toEqual([closed.id]);
  });

  it('T23 a task removed earlier keeps its own group and is not restored with the parent group', async () => {
    const ws = smallWorkspace();
    const { store } = storeOf(ws);
    const parent = taskByKey(ws, 'TT-125');
    const separate = taskByKey(ws, 'TT-128');
    const other = taskByKey(ws, 'TT-127');

    await store.dispatch({ type: 'deleteTask', taskId: separate.id });
    await store.dispatch({ type: 'deleteTask', taskId: other.id });
    const groups = store.getWorkspace().trashGroups;
    expect(groups).toHaveLength(2);
    const groupOf = (taskId: string) => store.getWorkspace().tasks.find((t) => t.id === taskId)!.trashGroupId!;
    expect(groupOf(separate.id)).not.toBe(groupOf(other.id));

    // Restoring the second group does not touch the separately removed task.
    await store.dispatch({ type: 'restoreTrashGroup', groupId: groupOf(other.id) });
    const next = store.getWorkspace();
    expect(next.tasks.find((t) => t.id === other.id)!.trashGroupId).toBeNull();
    expect(next.tasks.find((t) => t.id === separate.id)!.trashGroupId).toBe(groupOf(separate.id));
    expect(next.tasks.find((t) => t.id === parent.id)!.trashGroupId).toBeNull();
  });
});

describe('T23 retention purge', () => {
  it('T23 the group is due after 30 days and not after 29', () => {
    const ws = smallWorkspace();
    const closed = taskByKey(ws, 'TT-126');
    const plan = trashTree(ws, closed.id, ctxOf(ws, '2026-12-01T10:00:00.000Z'), 'group-1')!;
    const withTrash: Workspace = {
      ...ws,
      trashGroups: [plan.group],
      tasks: ws.tasks.map((t) => (t.id === closed.id ? { ...t, trashGroupId: 'group-1' } : t)),
    };
    expect(trashRetentionDays(withTrash)).toBe(30);
    expect(dueGroups(withTrash, '2026-12-31T09:59:59.000Z')).toHaveLength(0);
    expect(dueGroups(withTrash, '2026-12-31T10:00:00.000Z')).toHaveLength(1);
    expect(daysLeft(withTrash, plan.group, '2026-12-30T12:00:00.000Z')).toBe(1);
    expect(daysLeft(withTrash, plan.group, '2026-12-31T12:00:00.000Z')).toBe(0);
  });

  it('T23 purge removes only the expired group and keeps live work, private notes and meeting snapshots', async () => {
    const ws = smallWorkspace();
    ws.notes.push({
      id: 'note-private',
      scope: 'employee_private',
      subjectId: ws.employees[0].id,
      meetingId: null,
      body: 'Личная заметка не удаляется',
      createdAt: '2026-11-01T09:00:00.000Z',
      updatedAt: '2026-11-01T09:00:00.000Z',
    });
    ws.notes.push({
      id: 'note-task',
      scope: 'task',
      subjectId: taskByKey(ws, 'TT-126').id,
      meetingId: null,
      body: 'Заметка к удалённой работе',
      createdAt: '2026-11-01T09:00:00.000Z',
      updatedAt: '2026-11-01T09:00:00.000Z',
    });
    ws.meetings.push({
      id: 'meeting-1',
      date: '2026-12-09',
      stage: 'employee',
      startedAt: '2026-12-09T09:00:00.000Z',
      finishedAt: null,
      participants: [],
      snapshot: { items: [] },
    } as never);

    const { store } = storeOf(ws);
    const closed = taskByKey(ws, 'TT-126');
    await store.dispatch({ type: 'deleteTask', taskId: closed.id });

    const notDue = await store.dispatch({ type: 'purgeDue', now: '2026-12-20T10:00:00.000Z' });
    expect(notDue.ok).toBe(true);
    expect(store.getWorkspace().tasks.find((t) => t.id === closed.id)).toBeTruthy();

    const due = await store.dispatch({ type: 'purgeDue', now: '2028-01-05T10:00:00.000Z' });
    expect(due.ok).toBe(true);
    const next = store.getWorkspace();
    expect(next.tasks.find((t) => t.id === closed.id)).toBeUndefined();
    expect(next.trashGroups).toHaveLength(0);
    expect(next.notes.find((n) => n.id === 'note-private')).toBeTruthy();
    expect(next.notes.find((n) => n.id === 'note-task')).toBeUndefined();
    expect(next.meetings.find((m) => m.id === 'meeting-1')).toBeTruthy();
    // Live work of the same parent is untouched.
    expect(next.tasks.find((t) => t.jiraKey === 'TT-128')).toBeTruthy();
    expect(next.cycles.some((c) => c.taskId === taskByKey(ws, 'TT-128').id)).toBe(true);
  });

  it('T23 the purge plan lists the dependencies of the removed work', () => {
    const ws = smallWorkspace();
    const closed = taskByKey(ws, 'TT-126');
    const plan = trashTree(ws, closed.id, ctxOf(ws, '2026-12-01T10:00:00.000Z'), 'group-1')!;
    const withTrash: Workspace = {
      ...ws,
      trashGroups: [plan.group],
      tasks: ws.tasks.map((t) => (t.id === closed.id ? { ...t, trashGroupId: 'group-1' } : t)),
    };
    const purge = purgePlan(withTrash, '2028-01-05T10:00:00.000Z');
    expect(purge.groups).toHaveLength(1);
    expect(purge.taskIds).toContain(closed.id);
    expect(purge.dependencyIds.length).toBeGreaterThan(0);
    expect(groupTaskIds(withTrash, 'group-1')).toEqual([closed.id]);
  });
});
