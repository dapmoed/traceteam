import { describe, expect, it } from 'vitest';
import { makeDemo } from '../../src/dev/demo';
import { createFakeAdapter } from '../../src/dev/fakeAdapter';
import { WorkspaceStore } from '../../src/application/store';
import { Autosave } from '../../src/application/autosave';
import {
  describeTaskEvent,
  formatNoteTime,
  noteThreadsForCard,
  selectEmployeePrivateNotes,
  selectNotes,
  selectTaskHistory,
  sortNotes,
  taskCommentCount,
  taskShortLabel,
} from '../../src/application/notes';
import type { TaskEvent, Workspace } from '../../src/domain/model';

function wired(initial?: Workspace) {
  const ws0 = initial ?? makeDemo(42, '2026-12-09');
  const adapter = createFakeAdapter(ws0);
  const store = new WorkspaceStore(adapter, ws0);
  return { ws0, adapter, store };
}

const taskByKey = (ws: Workspace, key: string) => ws.tasks.find((t) => t.jiraKey === key)!;
const emp = (ws: Workspace, name: string) => ws.employees.find((e) => e.fullName.startsWith(name))!;
const cycleOf = (ws: Workspace, taskId: string) => ws.cycles.find((c) => c.taskId === taskId)!;

function standaloneTask(ws: Workspace) {
  return ws.tasks.find((t) => t.kind === 'atomic' && t.parentId === null && !t.trashGroupId)!;
}

describe('T21 notes threads and private notes', () => {
  it('T21 card threads separate parent discussion, selected work and employee private notes', () => {
    const ws = makeDemo(42, '2026-12-09');
    const parent = taskByKey(ws, 'TT-125');
    const child127 = taskByKey(ws, 'TT-127');
    const child126 = taskByKey(ws, 'TT-126');
    const siderov = emp(ws, 'Сидоров');
    const ivanov = emp(ws, 'Иванов');

    const threads = noteThreadsForCard(ws, parent, child127, siderov.id);
    expect(threads.map((t) => [t.scope, t.subjectId, t.title])).toEqual([
      ['task', parent.id, 'Обсуждение задачи'],
      ['task', child127.id, 'Обсуждение работы'],
      ['employee_private', siderov.id, 'Личные заметки о сотруднике'],
    ]);
    expect(threads[0].notes).toEqual([]);
    expect(threads[0].subtitle).toBe('TT-125 Интеграция с корпоративной почтой');
    expect(threads[1].notes.map((n) => n.body)).toEqual([
      'Согласовать с заказчиком поведение при повторной отправке.',
    ]);
    expect(threads[1].subtitle).toBe('TT-127 Реализация SMTP-коннектора');
    expect(threads[2].notes.map((n) => n.body)).toEqual([
      'Сильная сторона — сетевые протоколы; стоит дать задачу на ревью.',
    ]);
    expect(threads[2].notes.every((n) => n.scope === 'employee_private' && n.subjectId === siderov.id)).toBe(true);
    expect(taskCommentCount(ws, parent, child127)).toBe(1);

    // Switching to another work changes the work thread and binds private notes to its own employee.
    const threads126 = noteThreadsForCard(ws, parent, child126, ivanov.id);
    expect(threads126.map((t) => [t.scope, t.subjectId])).toEqual([
      ['task', parent.id],
      ['task', child126.id],
      ['employee_private', ivanov.id],
    ]);
    expect(threads126[2].notes).toEqual([]);
    expect(threads126[1].subtitle).toBe('TT-126 Согласование требований по почтовому шлюзу');
    expect(taskCommentCount(ws, parent, child126)).toBe(0);

    // Private notes are always selected by the employee, never by a task id.
    expect(selectEmployeePrivateNotes(ws, siderov.id).map((n) => n.body)).toEqual(threads[2].notes.map((n) => n.body));
    expect(selectNotes(ws, 'task', siderov.id)).toEqual([]);
  });

  it('T21 standalone atomic card has no parent/work split and keeps one task discussion', () => {
    const ws = makeDemo(42, '2026-12-09');
    const task = standaloneTask(ws);
    const siderov = emp(ws, 'Сидоров');
    const withoutEmployee = noteThreadsForCard(ws, task, task, null);
    expect(withoutEmployee).toHaveLength(1);
    expect(withoutEmployee[0]).toMatchObject({ scope: 'task', subjectId: task.id, title: 'Обсуждение задачи' });
    expect(withoutEmployee.some((t) => t.title === 'Обсуждение работы')).toBe(false);

    const withEmployee = noteThreadsForCard(ws, task, task, siderov.id);
    expect(withEmployee.map((t) => [t.scope, t.subjectId])).toEqual([
      ['task', task.id],
      ['employee_private', siderov.id],
    ]);
    expect(taskShortLabel(task)).toMatch(/\S+ \S+/);
    expect(taskShortLabel({ ...task, jiraKey: null })).toBe(task.title);
    expect(taskShortLabel(null)).toBe('');
  });

  it('T21 notes sorting and display time are deterministic', () => {
    const ws = makeDemo(42, '2026-12-09');
    const note = ws.notes[0];
    const sorted = sortNotes([
      { ...note, id: 'b', createdAt: '2026-12-08T10:00:00.000Z' },
      { ...note, id: 'a', createdAt: '2026-12-08T10:00:00.000Z' },
      { ...note, id: 'c', createdAt: '2026-12-07T10:00:00.000Z' },
    ]);
    expect(sorted.map((n) => n.id)).toEqual(['c', 'a', 'b']);
    expect(formatNoteTime('2026-12-08T10:00:00.000Z')).toBe('08.12.2026 10:00');
    expect(formatNoteTime('2026-12-08T21:45:10.000Z')).toBe('08.12.2026 21:45');
    expect(formatNoteTime('not-an-iso')).toBe('not-an-iso');
  });
});

describe('T21 task history and events', () => {
  it('T21 fake adapter records an event for every change like the Rust transaction', async () => {
    const { ws0, adapter, store } = wired();
    const child = taskByKey(ws0, 'TT-127');
    const res = await store.dispatch({ type: 'setField', entity: 'task', id: child.id, field: 'title', value: 'Новое имя SMTP' });
    expect(res.ok).toBe(true);
    const call = adapter.calls.at(-1)!;
    const ws = adapter.ws();
    expect(ws.events).toHaveLength(ws0.events.length + 1);
    const ev = ws.events.at(-1)!;
    expect(ev.operationId).toBe(call.operationId);
    expect(ev.rev).toBe(ws.rev);
    expect(ev.ordinal).toBe(1);
    expect(ev.at).toBe(call.at);
    expect(ev.day).toBe(call.day);
    expect(ev.entityKind).toBe('task');
    expect(ev.entityId).toBe(child.id);
    expect(ev.type).toBe('updated');
    expect(ev.before).toEqual({ title: child.title });
    expect(ev.after).toEqual({ title: 'Новое имя SMTP' });
    // Earlier history is untouched.
    expect(ws.events.slice(0, ws0.events.length)).toEqual(ws0.events);
  });

  it('T21 task history selects task, cycle, dependency and note events and describes them', async () => {
    const { ws0, store } = wired();
    const parent = taskByKey(ws0, 'TT-125');
    const child = taskByKey(ws0, 'TT-127');
    const cycle = cycleOf(ws0, child.id);
    const dep = ws0.dependencies.find((d) => d.predecessorId === taskByKey(ws0, 'TT-126').id && d.successorId === child.id)!;

    const initial = selectTaskHistory(ws0, child.id);
    expect(initial.some((e) => e.type === 'created' && e.entityKind === 'task')).toBe(true);
    expect(initial.some((e) => e.type === 'status_changed' && e.entityKind === 'atomic')).toBe(true);
    expect(initial.every((e) => e.entityId === child.id || e.entityId === cycle.id || e.entityKind === 'dependency')).toBe(true);

    // Title edit creates an updated task event visible in the history.
    await store.dispatch({ type: 'setField', entity: 'task', id: child.id, field: 'title', value: 'SMTP-коннектор v2' });
    let ws = store.getWorkspace();
    const updatedEv = selectTaskHistory(ws, child.id).find((e) => e.type === 'updated' && e.entityKind === 'task')!;
    const updatedText = describeTaskEvent(updatedEv, ws).text;
    expect(updatedText).toContain('Название');
    expect(updatedText).toContain('Реализация SMTP-коннектора');
    expect(updatedText).toContain('SMTP-коннектор v2');

    // Comment save and delete are mirrored in the task history.
    await store.dispatch({
      type: 'saveNote',
      scope: 'task',
      subjectId: child.id,
      meetingId: null,
      body: 'Уточнить таймауты повторной отправки.',
    });
    ws = store.getWorkspace();
    const commentEv = selectTaskHistory(ws, child.id).find((e) => e.entityKind === 'note' && e.type === 'created')!;
    expect(commentEv).toBeDefined();
    expect(describeTaskEvent(commentEv, ws).text).toBe('Добавлен комментарий');

    await store.dispatch({ type: 'removeDependency', id: dep.id });
    ws = store.getWorkspace();
    const depEv = selectTaskHistory(ws, child.id).find((e) => e.entityKind === 'dependency' && e.type === 'removed')!;
    expect(depEv).toBeDefined();
    expect(describeTaskEvent(depEv, ws).text).toBe('Связь FS удалена');
    // Sorted chronologically.
    const history = selectTaskHistory(ws, child.id);
    for (let i = 1; i < history.length; i++) {
      const a = history[i - 1];
      const b = history[i];
      expect(a.rev < b.rev || (a.rev === b.rev && a.ordinal <= b.ordinal) || a.at <= b.at).toBe(true);
    }

    // Deadline renegotiation events live on the composite parent with optional comment.
    await store.dispatch({ type: 'renegotiateDeadline', taskId: parent.id, day: '2026-12-24', comment: null });
    await store.dispatch({ type: 'renegotiateDeadline', taskId: parent.id, day: '2026-12-29', comment: 'Согласовано с заказчиком' });
    ws = store.getWorkspace();
    const parentHistory = selectTaskHistory(ws, parent.id).filter((e) => e.type === 'deadline_changed');
    expect(parentHistory).toHaveLength(2);
    const texts = parentHistory.map((e) => describeTaskEvent(e, ws));
    expect(texts[0].comment).toBeNull();
    expect(texts[0].text).toContain('18.12.2026');
    expect(texts[0].text).toContain('24.12.2026');
    expect(texts[1].comment).toBe('Согласовано с заказчиком');
    expect(texts[1].text).toContain('29.12.2026');
  });

  it('T21 describeTaskEvent covers status, close, correction, plan and reopen texts', () => {
    const ws = makeDemo(42, '2026-12-09');
    const base: TaskEvent = {
      id: 'ev',
      operationId: 'op',
      rev: 1,
      ordinal: 1,
      at: '2026-12-09T10:00:00.000Z',
      day: '2026-12-09',
      entityKind: 'composite',
      entityId: 'p',
      type: 'deadline_changed',
      before: null,
      after: null,
      meetingId: null,
      comment: null,
    };
    const text = (patch: Partial<TaskEvent>) => describeTaskEvent({ ...base, ...patch }, ws).text;
    expect(text({ type: 'status_changed', entityKind: 'atomic', before: { status: 'open' }, after: { status: 'active' } })).toBe(
      'Статус: Открыта → В работе',
    );
    expect(text({ type: 'closed', before: { closedOn: null }, after: { closedOn: '2026-12-10' } })).toBe('Задача закрыта: 10.12.2026');
    expect(
      text({
        type: 'closed_on_corrected',
        before: { closedOn: '2026-12-10', correctedClosedOn: null },
        after: { closedOn: '2026-12-10', correctedClosedOn: '2026-12-11' },
      }),
    ).toBe('Фактическая дата закрытия: 10.12.2026 → 11.12.2026');
    expect(text({ type: 'reopened' })).toBe('Задача возвращена в работу');
    expect(text({ type: 'created', entityKind: 'task', after: { title: 'Задача', jiraKey: 'TT-1' } })).toBe(
      'Создана задача: TT-1 «Задача»',
    );
    expect(text({ type: 'planned', entityKind: 'cycle', after: { periods: [{ start: '2026-12-09', end: '2026-12-11', workDays: 3 }] } })).toContain(
      'Задача запланирована',
    );
    expect(text({ type: 'unplanned' })).toBe('Задача снята с календаря');
    expect(text({ type: 'child_added' })).toBe('Добавлена подзадача');
    expect(text({ type: 'deleted', entityKind: 'note' })).toBe('Комментарий удалён');
  });
});

describe('T21 cycle assignee command and autosave store', () => {
  it('T21 planned cycle assignee is changed only by moving; unplanned cycle accepts setField', async () => {
    const { ws0, store, adapter } = wired();
    const planned = taskByKey(ws0, 'TT-127');
    const plannedCycle = cycleOf(ws0, planned.id);
    const ivanov = emp(ws0, 'Иванов');
    const rejected = await store.dispatch({
      type: 'setField',
      entity: 'cycle',
      id: plannedCycle.id,
      field: 'employeeId',
      value: ivanov.id,
    });
    expect(rejected.ok).toBe(false);
    if (!rejected.ok) expect(rejected.error.message).toBe('Исполнитель запланированной задачи меняется переносом на календаре');
    expect(adapter.calls).toHaveLength(0);
    expect(store.getWorkspace().rev).toBe(ws0.rev);

    const unplanned = taskByKey(ws0, 'TT-128');
    const cycle = cycleOf(ws0, unplanned.id);
    expect(cycle.periods).toEqual([]);
    const assigned = await store.dispatch({
      type: 'setField',
      entity: 'cycle',
      id: cycle.id,
      field: 'employeeId',
      value: ivanov.id,
    });
    expect(assigned.ok).toBe(true);
    let ws = store.getWorkspace();
    expect(cycleOf(ws, unplanned.id).employeeId).toBe(ivanov.id);
    expect(ws.events.at(-1)).toMatchObject({ entityKind: 'cycle', entityId: cycle.id, type: 'updated', after: { employeeId: ivanov.id } });

    const cleared = await store.dispatch({
      type: 'setField',
      entity: 'cycle',
      id: cycle.id,
      field: 'employeeId',
      value: null,
    });
    expect(cleared.ok).toBe(true);
    ws = store.getWorkspace();
    expect(cycleOf(ws, unplanned.id).employeeId).toBeNull();
  });

  it('T21 Autosave accepts a minimal store with idle and flush awaits it', async () => {
    const calls: unknown[] = [];
    let idleCalled = 0;
    const auto = new Autosave({
      async dispatch(command) {
        calls.push(command);
        return { ok: true, value: { rev: calls.length } };
      },
      async idle() {
        idleCalled++;
      },
    }, { delayMs: 5 });
    auto.set('task', 'TT-1', 'title', 'Новое название');
    const res = await auto.flush();
    expect(res.ok).toBe(true);
    expect(calls).toEqual([{ type: 'setField', entity: 'task', id: 'TT-1', field: 'title', value: 'Новое название' }]);
    expect(idleCalled).toBe(1);
    auto.dispose();
  });
});
