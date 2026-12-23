import { useEffect, useMemo, useReducer, useState } from 'react';
import { makeDemo } from './demo';
import { createFakeAdapter } from './fakeAdapter';
import { WorkspaceStore } from '../application/store';
import { Autosave, describeSaveState, type SaveState } from '../application/autosave';

/** Dev-only autosave harness used by e2e T08. Stripped from production builds. */
const harnessHooks = { fail: false, delay: 60 };

export function AutosaveDemo() {
  const ws0 = useMemo(() => makeDemo(42, '2026-12-09'), []);
  const adapter = useMemo(
    () =>
      createFakeAdapter(ws0, {
        delay: () => harnessHooks.delay,
        failApply: () => (harnessHooks.fail ? { code: 'DISK_FULL', message: 'Нет места на диске', retryable: true } : null),
      }),
    [ws0],
  );
  const store = useMemo(() => new WorkspaceStore(adapter, ws0), [adapter, ws0]);
  const auto = useMemo(() => new Autosave(store, { delayMs: 400 }), [store]);
  const [ws, setWs] = useState(() => store.getWorkspace());
  const taskA = ws.tasks.find((t) => t.jiraKey === 'TT-127')!;
  const taskB = ws.tasks.find((t) => t.jiraKey === 'TT-128')!;
  const [recordId, setRecordId] = useState(taskA.id);
  const [, rerender] = useReducer((c: number) => c + 1, 0);

  useEffect(() => store.subscribe((next) => setWs(next)), [store]);
  useEffect(() => auto.subscribe(() => rerender()), [auto]);

  const task = recordId === taskA.id ? taskA : taskB;
  const title = auto.resolve('task', recordId, 'title', task.title) as string;
  const description = auto.resolve('task', recordId, 'description', task.description ?? '') as string;

  const stateFor = (field: string): { state: SaveState; error?: string } => {
    const own = auto.getState('task', recordId, field);
    const err = auto.getError('task', recordId, field);
    return { state: own, error: err?.message };
  };
  const titleState = stateFor('title');
  const descState = stateFor('description');
  const active = titleState.state === 'error' || titleState.state === 'pending' || titleState.state === 'saving' ? titleState : descState.state !== 'idle' ? descState : titleState;

  return (
    <section className="placeholder-screen" data-testid="t08-harness">
      <h2>Автосохранение (стенд T08)</h2>
      <label>
        Запись:{' '}
        <select data-testid="t08-record" value={recordId} onChange={(e) => setRecordId(e.target.value)}>
          <option value={taskA.id}>TT-127</option>
          <option value={taskB.id}>TT-128</option>
        </select>
      </label>
      <p>
        <input
          data-testid="t08-title"
          value={title}
          onChange={(e) => {
            auto.set('task', recordId, 'title', e.target.value);
            rerender();
          }}
          aria-label="Название"
        />
      </p>
      <p>
        <input
          data-testid="t08-description"
          value={description}
          onChange={(e) => {
            auto.set('task', recordId, 'description', e.target.value, { immediate: true });
            rerender();
          }}
          aria-label="Описание"
        />
      </p>
      <p data-testid="t08-status">{describeSaveState(active.state, active.error ? { code: 'ERR', message: active.error, retryable: true } : undefined)}</p>
      <p>
        <button
          type="button"
          data-testid="t08-fail"
          onClick={() => {
            harnessHooks.fail = !harnessHooks.fail;
            rerender();
          }}
        >
          Переключить ошибку диска
        </button>{' '}
        <button
          type="button"
          data-testid="t08-retry"
          onClick={() => {
            void auto.retry('task', recordId, 'title');
            void auto.retry('task', recordId, 'description');
            rerender();
          }}
        >
          Повторить
        </button>
      </p>
      <p data-testid="t08-stored" className="sr-only">
        {adapter.ws().tasks.find((t) => t.id === recordId)?.title}
      </p>
    </section>
  );
}
