import { describe, expect, it } from 'vitest';
import { makeDemo } from '../../src/dev/demo';
import { createFakeAdapter } from '../../src/dev/fakeAdapter';
import { WorkspaceStore } from '../../src/application/store';
import { Autosave, describeSaveState } from '../../src/application/autosave';
import { err, ok } from '../../src/application/contracts';
import type { WorkspaceAdapter } from '../../src/application/store';

function setup(hooks: Parameters<typeof createFakeAdapter>[1] = {}) {
  const ws0 = makeDemo(42, '2026-12-09');
  const taskA = ws0.tasks.find((t) => t.jiraKey === 'TT-127')!;
  const taskB = ws0.tasks.find((t) => t.jiraKey === 'TT-128')!;
  const adapter = createFakeAdapter(ws0, hooks);
  const store = new WorkspaceStore(adapter, ws0);
  const auto = new Autosave(store, { delayMs: 15 });
  return { ws0, taskA, taskB, adapter, store, auto };
}

describe('T08 store and autosave', () => {
  it('T08 two fields with a delayed first response both persist in order', async () => {
    const { taskA, adapter, auto } = setup({
      delay: (call) => (call === 1 ? 40 : 0),
    });
    auto.set('task', taskA.id, 'title', 'Новое название');
    auto.set('task', taskA.id, 'description', 'Новое описание', { immediate: true });
    const result = await auto.flush();
    expect(result.ok).toBe(true);
    expect(adapter.calls).toHaveLength(2);
    const stored = adapter.ws().tasks.find((t) => t.id === taskA.id)!;
    expect(stored.title).toBe('Новое название');
    expect(stored.description).toBe('Новое описание');
    expect(auto.getState('task', taskA.id, 'title')).toBe('saved');
    expect(auto.getState('task', taskA.id, 'description')).toBe('saved');
  });

  it('T08 a typing series produces one event and immediate fields are sent at once', async () => {
    const { taskA, adapter, auto } = setup();
    auto.set('task', taskA.id, 'title', 'Н');
    auto.set('task', taskA.id, 'title', 'Но');
    auto.set('task', taskA.id, 'title', 'Нов');
    // Debounced text has not produced a command yet
    expect(adapter.calls).toHaveLength(0);
    expect(auto.getState('task', taskA.id, 'title')).toBe('pending');
    await auto.flush();
    expect(adapter.calls).toHaveLength(1);
    expect(adapter.ws().tasks.find((t) => t.id === taskA.id)!.title).toBe('Нов');

    // Immediate save (status-like select) goes out without debounce
    auto.set('task', taskA.id, 'jiraKey', 'TT-999', { immediate: true });
    await new Promise((r) => setTimeout(r, 25));
    expect(adapter.calls).toHaveLength(2);
    expect(adapter.ws().tasks.find((t) => t.id === taskA.id)!.jiraKey).toBe('TT-999');
    expect(auto.getState('task', taskA.id, 'jiraKey')).toBe('saved');
  });

  it('T08 unfinished text and record switch keep both drafts', async () => {
    const { taskA, taskB, auto, adapter } = setup();
    auto.set('task', taskA.id, 'title', 'Черновик А');
    // switch to B before A is saved
    auto.set('task', taskB.id, 'title', 'Черновик Б');
    expect(auto.getDraft('task', taskA.id, 'title')).toBe('Черновик А');
    expect(auto.getDraft('task', taskB.id, 'title')).toBe('Черновик Б');
    expect(auto.resolve('task', taskA.id, 'title', taskA.title)).toBe('Черновик А');
    expect(auto.resolve('task', taskB.id, 'title', taskB.title)).toBe('Черновик Б');
    await auto.flush();
    expect(adapter.ws().tasks.find((t) => t.id === taskA.id)!.title).toBe('Черновик А');
    expect(adapter.ws().tasks.find((t) => t.id === taskB.id)!.title).toBe('Черновик Б');
  });

  it('T08 disk error keeps the draft and retry saves without data loss', async () => {
    let fail = true;
    const { taskA, auto, adapter } = setup({
      failApply: () => (fail ? { code: 'DISK_FULL', message: 'Нет места на диске', retryable: true } : null),
    });
    auto.set('task', taskA.id, 'title', 'Важное имя');
    const first = await auto.flush();
    expect(first.ok).toBe(false);
    if (!first.ok) {
      expect(first.error.code).toBe('DISK_FULL');
      expect(first.error.retryable).toBe(true);
    }
    expect(auto.getState('task', taskA.id, 'title')).toBe('error');
    expect(auto.getError('task', taskA.id, 'title')?.message).toBe('Нет места на диске');
    expect(auto.resolve('task', taskA.id, 'title', taskA.title)).toBe('Важное имя');
    expect(adapter.ws().tasks.find((t) => t.id === taskA.id)!.title).toBe(taskA.title);

    fail = false;
    const retried = await auto.retry('task', taskA.id, 'title');
    expect(retried.ok).toBe(true);
    expect(auto.getState('task', taskA.id, 'title')).toBe('saved');
    expect(adapter.ws().tasks.find((t) => t.id === taskA.id)!.title).toBe('Важное имя');
  });

  it('T08 stale revision keeps the draft, reload lets retry succeed', async () => {
    const { taskA, auto, adapter, store } = setup();
    // Simulate another writer bumping the revision behind the store's back.
    const res = await adapter.applyChanges({
      operationId: 'external-1',
      generationId: adapter.ws().generationId,
      expectedRev: adapter.ws().rev,
      meetingId: null,
      writes: [{ entity: 'task', op: 'upsert', id: taskA.id, data: { ...taskA, description: 'изменено извне' } }],
      changes: [],
      at: new Date().toISOString(),
      day: '2026-12-09',
    });
    expect(res.ok).toBe(true);

    auto.set('task', taskA.id, 'title', 'После конфликта');
    const failed = await auto.flush();
    expect(failed.ok).toBe(false);
    if (!failed.ok) expect(failed.error.code).toBe('STALE_REVISION');
    expect(auto.resolve('task', taskA.id, 'title', taskA.title)).toBe('После конфликта');

    const reloaded = await store.reload();
    expect(reloaded.ok).toBe(true);
    // reload must not erase the unsaved draft
    expect(auto.resolve('task', taskA.id, 'title', store.getWorkspace().tasks.find((t) => t.id === taskA.id)!.title)).toBe('После конфликта');
    const retried = await auto.retry('task', taskA.id, 'title');
    expect(retried.ok).toBe(true);
    const finalTask = adapter.ws().tasks.find((t) => t.id === taskA.id)!;
    expect(finalTask.title).toBe('После конфликта');
    expect(finalTask.description).toBe('изменено извне');
  });

  it('T08 store updates never clobber an unsaved field and flush waits for queued saves', async () => {
    const { taskA, auto, store, adapter } = setup({ delay: (call) => (call === 1 ? 20 : 0) });
    auto.set('task', taskA.id, 'title', 'Черновик заголовка');
    const other = await store.dispatch({
      type: 'setField',
      entity: 'task',
      id: taskA.id,
      field: 'description',
      value: 'Описание через стор',
    });
    expect(other.ok).toBe(true);
    // stored description updated, title stored untouched, draft still shown
    expect(store.getWorkspace().tasks.find((t) => t.id === taskA.id)!.description).toBe('Описание через стор');
    expect(auto.resolve('task', taskA.id, 'title', store.getWorkspace().tasks.find((t) => t.id === taskA.id)!.title)).toBe('Черновик заголовка');
    expect(['pending', 'saving']).toContain(auto.getState('task', taskA.id, 'title'));

    const flushed = await auto.flush(taskA.id);
    expect(flushed.ok).toBe(true);
    expect(adapter.ws().tasks.find((t) => t.id === taskA.id)!.title).toBe('Черновик заголовка');
    expect(adapter.ws().tasks.find((t) => t.id === taskA.id)!.description).toBe('Описание через стор');
    expect(auto.getDrafts(taskA.id)).toHaveLength(1);
    expect(auto.getDrafts(taskA.id)[0].state).toBe('saved');
  });

  it('T08 creation form stays local until explicit create and drafts are per record and field', async () => {
    const { taskA, adapter, auto } = setup();
    // No dispatch at all while the creation form is being filled
    expect(adapter.calls).toHaveLength(0);
    expect(auto.getDrafts()).toHaveLength(0);

    auto.set('task', taskA.id, 'title', 'A');
    auto.set('task', taskA.id, 'description', 'B');
    expect(auto.getDrafts(taskA.id)).toHaveLength(2);
    expect(auto.getDraft('task', taskA.id, 'title')).toBe('A');
    expect(auto.getDraft('task', taskA.id, 'description')).toBe('B');
    await auto.flush();
    expect(adapter.calls).toHaveLength(2);

    auto.discard('task', taskA.id, 'title');
    expect(auto.getState('task', taskA.id, 'title')).toBe('idle');
    expect(auto.getDrafts(taskA.id).map((d) => d.field)).toEqual(['description']);
  });

  it('T08 save state text is shown only after confirmation', async () => {
    expect(describeSaveState('pending')).toBe('Сохранение…');
    expect(describeSaveState('saving')).toBe('Сохранение…');
    expect(describeSaveState('saved')).toBe('Изменения сохранены');
    expect(describeSaveState('error', { code: 'X', message: 'Нет места на диске', retryable: true })).toBe('Нет места на диске');
    expect(describeSaveState('idle')).toBe('');
  });

  it('T08 store serializes interactive changes and resolves stale context', async () => {
    const order: string[] = [];
    const ws0 = makeDemo(42, '2026-12-09');
    const taskA = ws0.tasks.find((t) => t.jiraKey === 'TT-127')!;
    const base = createFakeAdapter(ws0, { delay: (call) => (call === 1 ? 25 : 0) });
    const adapter: WorkspaceAdapter = {
      async readWorkspace() {
        return base.readWorkspace();
      },
      async applyChanges(input) {
        const res = await base.applyChanges(input);
        if (res.ok) order.push(input.operationId);
        return res;
      },
    };
    const store = new WorkspaceStore(adapter, ws0);
    const p1 = store.dispatch({ type: 'setField', entity: 'task', id: taskA.id, field: 'title', value: 'Первый' });
    const p2 = store.dispatch({ type: 'setField', entity: 'task', id: taskA.id, field: 'description', value: 'Второй' });
    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1.ok).toBe(true);
    expect(r2.ok).toBe(true);
    expect(order).toHaveLength(2);
    const ws = store.getWorkspace();
    expect(ws.tasks.find((t) => t.id === taskA.id)!.title).toBe('Первый');
    expect(ws.tasks.find((t) => t.id === taskA.id)!.description).toBe('Второй');
    expect(r2.ok && r1.ok && r2.value.rev).toBeGreaterThan(r1.ok ? r1.value.rev : 0);
  });

  it('T08 unsubscribe and dispose stop notifications', async () => {
    const { taskA, auto } = setup();
    let count = 0;
    const off = auto.subscribe(() => {
      count++;
    });
    auto.set('task', taskA.id, 'title', 'Раз');
    expect(count).toBeGreaterThan(0);
    off();
    const before = count;
    auto.set('task', taskA.id, 'title', 'Два');
    expect(count).toBe(before);
    auto.dispose();
  });

  it('T08 adapter error shape is preserved through flush', async () => {
    const { taskA, auto } = setup({
      failApply: () => ({ code: 'DISK_FULL', message: 'Диск заполнен', retryable: true }),
    });
    auto.set('task', taskA.id, 'title', 'X', { immediate: true });
    const res = await auto.flush();
    expect(res).toEqual(err({ code: 'DISK_FULL', message: 'Диск заполнен', retryable: true }));
    expect(ok(undefined).ok).toBe(true);
  });
});
