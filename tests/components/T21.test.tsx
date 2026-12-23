import { useCallback, useEffect, useState } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { makeDemo } from '../../src/dev/demo';
import { createFakeAdapter, type FakeAdapterHooks } from '../../src/dev/fakeAdapter';
import { WorkspaceStore } from '../../src/application/store';
import type { Command } from '../../src/application/contracts';
import { Planner } from '../../src/features/planner/Planner';
import type { Workspace } from '../../src/domain/model';

function Harness({ store, readOnly }: { store: WorkspaceStore; readOnly?: boolean }) {
  const [ws, setWs] = useState(store.getWorkspace());
  useEffect(() => store.subscribe((next) => setWs(next)), [store]);
  const dispatch = useCallback((command: Command) => store.dispatch(command), [store]);
  const getWorkspace = useCallback(() => store.getWorkspace(), [store]);
  return <Planner ws={ws} today={ws.asOfDay} dispatch={dispatch} getWorkspace={getWorkspace} readOnly={readOnly} />;
}

function wired(initial?: Workspace, hooks?: FakeAdapterHooks) {
  const ws0 = initial ?? makeDemo(42, '2026-12-09');
  const adapter = createFakeAdapter(ws0, hooks);
  const store = new WorkspaceStore(adapter, ws0);
  return { ws0, adapter, store };
}

const taskByKey = (ws: Workspace, key: string) => ws.tasks.find((t) => t.jiraKey === key)!;
const emp = (ws: Workspace, name: string) => ws.employees.find((e) => e.fullName.startsWith(name))!;
const wt = (ws: Workspace, name: string) => ws.workTypes.find((w) => w.name === name)!;
const cycleOf = (ws: Workspace, taskId: string) => ws.cycles.find((c) => c.taskId === taskId)!;

function barOf(taskId: string): HTMLElement {
  const bar = document.querySelector<HTMLElement>(`.task-bar[data-task-id="${taskId}"]`);
  if (!bar) throw new Error(`bar for ${taskId} not found`);
  return bar;
}

async function openFromBar(taskId: string): Promise<HTMLElement> {
  fireEvent.doubleClick(barOf(taskId));
  return await screen.findByTestId('task-modal');
}

beforeEach(() => {
  localStorage.clear();
  document.documentElement.removeAttribute('data-theme');
  vi.restoreAllMocks();
});

describe('T21 task modal open, header and work selection', () => {
  it('T21 double click TT-127 opens parent TT-125 with selected work and header facts', async () => {
    const { ws0, store } = wired();
    render(<Harness store={store} />);
    const parent = taskByKey(ws0, 'TT-125');
    const child127 = taskByKey(ws0, 'TT-127');
    const child126 = taskByKey(ws0, 'TT-126');

    const modal = await openFromBar(child127.id);
    expect(screen.getByTestId('task-modal-backdrop')).toBeInTheDocument();
    expect(modal).toHaveAttribute('data-root-id', parent.id);
    expect(modal).toHaveAttribute('data-selected-id', child127.id);
    expect(screen.queryByTestId('composite-header')).toBeInTheDocument();
    expect(screen.queryByTestId('atomic-header')).toBeNull();

    // Left panel: all children with progress and the selected one highlighted.
    expect(screen.getByTestId('subtasks-panel')).toBeInTheDocument();
    expect(screen.getByTestId('subtasks-progress')).toHaveTextContent('Закрыто 0 из 3');
    expect(screen.getByTestId(`subtask-${child127.id}`)).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId(`subtask-${child126.id}`)).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByTestId('subtasks-list').querySelectorAll('.subtask-item')).toHaveLength(3);

    // Header: description, lead, initial/agreed deadline, planned end and actual close.
    const ivanov = emp(ws0, 'Иванов');
    const siderov = emp(ws0, 'Сидоров');
    const dev = wt(ws0, 'Разработка');
    expect(screen.getByTestId('composite-title')).toHaveValue(parent.title);
    expect(screen.getByTestId('header-description')).toHaveValue(
      'Обмен письмами и календарём между порталом и почтовым сервером заказчика.',
    );
    expect(screen.getByTestId('header-lead')).toHaveValue(ivanov.id);
    expect(screen.getByTestId('composite-key')).toHaveValue('TT-125');
    expect(screen.getByTestId('header-initial-deadline')).toHaveTextContent('18.12.2026');
    expect(screen.getByTestId('header-deadline')).toHaveTextContent('18.12.2026');
    expect(screen.getByTestId('header-planned-end')).toHaveTextContent('11.12.2026');
    expect(screen.getByTestId('header-actual-closed')).toHaveTextContent('—');

    // Main tab shows the selected work fields.
    expect(screen.getByTestId('tab-main')).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByTestId('tab-comments')).toHaveTextContent('Комментарии 1');
    expect(screen.getByTestId('tab-dependencies')).toBeInTheDocument();
    expect(screen.getByTestId('tab-history')).toBeInTheDocument();
    expect(screen.getByTestId('atomic-title')).toHaveValue(child127.title);
    expect(screen.getByTestId('atomic-key')).toHaveValue('TT-127');
    expect(screen.getByTestId('atomic-worktype')).toHaveValue(dev.id);
    expect(screen.getByTestId('atomic-status')).toHaveValue('active');
    expect(screen.getByTestId('atomic-employee')).toHaveValue(siderov.id);
    expect(screen.getByTestId('atomic-estimate')).toHaveValue('960');
    expect(screen.getByTestId('atomic-start')).toHaveValue('2026-12-09');
    expect(screen.getByTestId('atomic-end')).toHaveValue('2026-12-11');
    expect(screen.getByTestId('atomic-duration')).toHaveValue('3');
    expect(screen.getByTestId('atomic-first-plan')).toHaveTextContent('09.12 – 11.12');
    expect(screen.getByTestId('atomic-description')).toHaveValue(
      'Подключение к SMTP, повторные отправки и журналирование ошибок.',
    );
    expect(screen.getByTestId('modal-save-status')).toHaveAttribute('data-state', 'idle');

    // While the modal is open, pointer gestures on the calendar are ignored.
    const dayCell = document.querySelector('.day-col') as HTMLElement;
    fireEvent.pointerDown(dayCell, { pointerId: 1, button: 0 });
    expect(screen.queryByTestId('range-selection')).toBeNull();
    fireEvent.pointerUp(window, { pointerId: 1 });
  });

  it('T21 readOnly planner does not open the card on double click', () => {
    const { ws0, store } = wired();
    render(<Harness store={store} readOnly />);
    fireEvent.doubleClick(barOf(taskByKey(ws0, 'TT-127').id));
    expect(screen.queryByTestId('task-modal')).toBeNull();
  });

  it('T21 standalone atomic has no decomposition controls and no composite header', async () => {
    const { ws0, store } = wired();
    const standalone = ws0.tasks.find(
      (t) =>
        t.kind === 'atomic' &&
        t.parentId === null &&
        !t.trashGroupId &&
        ws0.atomics.some((a) => a.taskId === t.id && a.status !== 'closed') &&
        ws0.cycles.some((c) => c.taskId === t.id && c.periods.length > 0 && !c.closedOn),
    )!;
    expect(standalone).toBeTruthy();
    render(<Harness store={store} />);
    const modal = await openFromBar(standalone.id);
    expect(modal).toHaveAttribute('data-root-id', standalone.id);
    expect(modal).toHaveAttribute('data-selected-id', standalone.id);
    expect(screen.getByTestId('atomic-header')).toBeInTheDocument();
    expect(screen.queryByTestId('composite-header')).toBeNull();
    expect(screen.queryByTestId('subtasks-panel')).toBeNull();
    expect(screen.queryByTestId('add-subtask')).toBeNull();
    expect(screen.queryByTestId('header-deadlines')).toBeNull();
    expect(screen.queryByTestId('header-lead')).toBeNull();
    expect(screen.getByTestId('atomic-title')).toHaveValue(standalone.title);
  });

  it('T21 double click in the backlog opens the composite with the unplanned child selected', async () => {
    const { ws0, store } = wired();
    const parent = taskByKey(ws0, 'TT-125');
    const child128 = taskByKey(ws0, 'TT-128');
    render(<Harness store={store} />);
    fireEvent.doubleClick(screen.getByTestId(`backlog-item-${child128.id}`));
    const modal = await screen.findByTestId('task-modal');
    expect(modal).toHaveAttribute('data-root-id', parent.id);
    expect(modal).toHaveAttribute('data-selected-id', child128.id);
    expect(screen.getByTestId('subtask-' + child128.id)).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('atomic-plan-empty')).toHaveTextContent('Нет плана');
    expect(screen.getByTestId('atomic-start')).toHaveValue('');
    expect(screen.getByTestId('atomic-employee')).toHaveValue(emp(ws0, 'Соколова').id);
    // Nothing to unplan for an unplaced work, so the action is absent.
    expect(screen.queryByTestId('atomic-unplan')).toBeNull();
  });
});

describe('T21 autosave, switching and close', () => {
  it('T21 text draft coalesces and immediately switching subtask flushes for the original ID; failure keeps form', async () => {
    let fail = false;
    const { ws0, adapter, store } = wired(undefined, {
      failApply: () => (fail ? { code: 'WRITE_FAILED', message: 'Диск недоступен', retryable: true } : null),
    });
    const child127 = taskByKey(ws0, 'TT-127');
    const child126 = taskByKey(ws0, 'TT-126');
    render(<Harness store={store} />);
    await openFromBar(child127.id);

    // Two keystrokes coalesce into one setField for the selected work.
    const title = screen.getByTestId('atomic-title');
    fireEvent.change(title, { target: { value: 'SMTP ' } });
    fireEvent.change(title, { target: { value: 'SMTP-коннектор v2' } });
    fireEvent.click(screen.getByTestId(`subtask-${child126.id}`));
    await waitFor(() => expect(screen.getByTestId('task-modal')).toHaveAttribute('data-selected-id', child126.id));
    expect(adapter.calls).toHaveLength(1);
    expect(adapter.calls[0].writes).toEqual([
      { entity: 'task', op: 'upsert', id: child127.id, data: expect.objectContaining({ title: 'SMTP-коннектор v2' }) },
    ]);
    expect(store.getWorkspace().tasks.find((t) => t.id === child127.id)?.title).toBe('SMTP-коннектор v2');
    expect(screen.getByTestId('atomic-title')).toHaveValue(child126.title);
    await waitFor(() => expect(screen.getByTestId('modal-save-text')).toHaveTextContent('Изменения сохранены'));

    // Back to TT-127, edit, then make the save fail: selection does not switch and draft stays.
    fireEvent.click(screen.getByTestId('tab-main'));
    fireEvent.click(screen.getByTestId(`subtask-${child127.id}`));
    await waitFor(() => expect(screen.getByTestId('task-modal')).toHaveAttribute('data-selected-id', child127.id));
    fireEvent.change(screen.getByTestId('atomic-title'), { target: { value: 'Несохранённое имя' } });
    fail = true;
    fireEvent.click(screen.getByTestId(`subtask-${child126.id}`));
    await waitFor(() => expect(screen.getByTestId('modal-save-text')).toHaveTextContent('Диск недоступен'));
    expect(screen.getByTestId('task-modal')).toHaveAttribute('data-selected-id', child127.id);
    expect(screen.getByTestId('atomic-title')).toHaveValue('Несохранённое имя');
    expect(screen.getByTestId('modal-retry')).toBeInTheDocument();
    expect(screen.getByTestId('modal-save-status')).toHaveAttribute('data-state', 'error');

    // Retry succeeds, then switching works and stores the value at the original ID.
    fail = false;
    fireEvent.click(screen.getByTestId('modal-retry'));
    await waitFor(() => expect(screen.getByTestId('modal-save-text')).toHaveTextContent('Изменения сохранены'));
    expect(store.getWorkspace().tasks.find((t) => t.id === child127.id)?.title).toBe('Несохранённое имя');
    fireEvent.click(screen.getByTestId(`subtask-${child126.id}`));
    await waitFor(() => expect(screen.getByTestId('task-modal')).toHaveAttribute('data-selected-id', child126.id));
  });

  it('T21 closing cross waits for flush, saves the draft and returns focus to the bar', async () => {
    let fail = false;
    const { ws0, store } = wired(undefined, {
      failApply: () => (fail ? { code: 'WRITE_FAILED', message: 'Диск недоступен', retryable: true } : null),
    });
    const child127 = taskByKey(ws0, 'TT-127');
    render(<Harness store={store} />);
    await openFromBar(child127.id);
    const bar = barOf(child127.id);

    fireEvent.change(screen.getByTestId('composite-title'), { target: { value: 'Интеграция с почтой (уточнено)' } });
    fail = true;
    fireEvent.click(screen.getByTestId('task-modal-close'));
    await waitFor(() => expect(screen.getByTestId('modal-save-text')).toHaveTextContent('Диск недоступен'));
    // The modal stays open with the draft intact on a save error.
    expect(screen.getByTestId('task-modal')).toBeInTheDocument();
    expect(screen.getByTestId('composite-title')).toHaveValue('Интеграция с почтой (уточнено)');

    fail = false;
    fireEvent.change(screen.getByTestId('composite-title'), { target: { value: 'Интеграция с почтой v2' } });
    fireEvent.click(screen.getByTestId('task-modal-close'));
    await waitFor(() => expect(screen.queryByTestId('task-modal')).toBeNull());
    expect(store.getWorkspace().tasks.find((t) => t.id === taskByKey(ws0, 'TT-125').id)?.title).toBe(
      'Интеграция с почтой v2',
    );
    await waitFor(() => expect(document.activeElement).toBe(bar));
  });

  it('T21 Escape closes the card and focus returns to the backlog item for an unplanned task', async () => {
    const { ws0, store } = wired();
    const child128 = taskByKey(ws0, 'TT-128');
    render(<Harness store={store} />);
    fireEvent.doubleClick(screen.getByTestId(`backlog-item-${child128.id}`));
    await screen.findByTestId('task-modal');
    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByTestId('task-modal')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId(`backlog-item-${child128.id}`)));
  });
});

describe('T21 tabs: comments, dependencies, history and deadlines', () => {
  it('T21 comments tab separates parent/work discussions, binds private notes to employee and supports CRUD', async () => {
    const { ws0, store } = wired();
    const parent = taskByKey(ws0, 'TT-125');
    const child127 = taskByKey(ws0, 'TT-127');
    const child126 = taskByKey(ws0, 'TT-126');
    const siderov = emp(ws0, 'Сидоров');
    const ivanov = emp(ws0, 'Иванов');
    render(<Harness store={store} />);
    await openFromBar(child127.id);

    fireEvent.click(screen.getByTestId('tab-comments'));
    expect(screen.getByTestId('card-comments')).toBeInTheDocument();
    const parentThread = screen.getByTestId(`notes-task-${parent.id}`);
    const workThread = screen.getByTestId(`notes-task-${child127.id}`);
    const privateThread = screen.getByTestId(`notes-employee_private-${siderov.id}`);
    expect(within(parentThread).getByText('Обсуждение задачи')).toBeInTheDocument();
    expect(within(workThread).getByText('Обсуждение работы')).toBeInTheDocument();
    expect(within(privateThread).getByText('Личные заметки о сотруднике')).toBeInTheDocument();
    expect(within(privateThread).getByText(/Сидоров/)).toBeInTheDocument();
    expect(within(parentThread).getByTestId(`notes-empty-task-${parent.id}`)).toBeInTheDocument();
    expect(within(workThread).getByText('Согласовать с заказчиком поведение при повторной отправке.')).toBeInTheDocument();
    expect(
      within(privateThread).getByText('Сильная сторона — сетевые протоколы; стоит дать задачу на ревью.'),
    ).toBeInTheDocument();

    // Empty comment is rejected without a command.
    const callsBefore = store.getWorkspace().rev;
    fireEvent.click(screen.getByTestId(`notes-submit-task-${child127.id}`));
    await waitFor(() => expect(screen.getByTestId(`notes-error-task-${child127.id}`)).toHaveTextContent(/пустым/i));
    expect(store.getWorkspace().rev).toBe(callsBefore);

    // Add a comment to the selected work thread.
    fireEvent.change(screen.getByTestId(`notes-input-task-${child127.id}`), {
      target: { value: 'Уточнить повторные отправки.' },
    });
    fireEvent.click(screen.getByTestId(`notes-submit-task-${child127.id}`));
    await waitFor(() =>
      expect(store.getWorkspace().notes.some((n) => n.scope === 'task' && n.subjectId === child127.id && n.body === 'Уточнить повторные отправки.')).toBe(true),
    );
    expect(screen.getByTestId(`notes-input-task-${child127.id}`)).toHaveValue('');
    expect(screen.getByTestId('tab-comments')).toHaveTextContent('Комментарии 2');

    // Add a comment to the parent thread (separate subjectId).
    fireEvent.change(screen.getByTestId(`notes-input-task-${parent.id}`), { target: { value: 'Обсуждение на уровне задачи.' } });
    fireEvent.click(screen.getByTestId(`notes-submit-task-${parent.id}`));
    await waitFor(() =>
      expect(store.getWorkspace().notes.some((n) => n.scope === 'task' && n.subjectId === parent.id && n.body === 'Обсуждение на уровне задачи.')).toBe(true),
    );
    expect(within(parentThread).getByText('Обсуждение на уровне задачи.')).toBeInTheDocument();
    expect(within(workThread).queryByText('Обсуждение на уровне задачи.')).toBeNull();

    // Add a private note about the employee of the selected work.
    fireEvent.change(screen.getByTestId(`notes-input-employee_private-${siderov.id}`), {
      target: { value: 'Хорошо ведёт переговоры с заказчиком.' },
    });
    fireEvent.click(screen.getByTestId(`notes-submit-employee_private-${siderov.id}`));
    await waitFor(() =>
      expect(
        store.getWorkspace().notes.some(
          (n) => n.scope === 'employee_private' && n.subjectId === siderov.id && n.body === 'Хорошо ведёт переговоры с заказчиком.',
        ),
      ).toBe(true),
    );
    expect(within(privateThread).getByText('Хорошо ведёт переговоры с заказчиком.')).toBeInTheDocument();

    // Edit and delete the existing comment of TT-127.
    const existingId = ws0.notes.find((n) => n.subjectId === child127.id)!.id;
    fireEvent.click(screen.getByTestId(`note-edit-${existingId}`));
    fireEvent.change(screen.getByTestId(`note-edit-input-${existingId}`), { target: { value: 'Обработано: согласовано.' } });
    fireEvent.click(screen.getByTestId(`note-edit-save-${existingId}`));
    await waitFor(() =>
      expect(store.getWorkspace().notes.find((n) => n.id === existingId)?.body).toBe('Обработано: согласовано.'),
    );
    expect(screen.queryByTestId(`note-edit-input-${existingId}`)).toBeNull();
    fireEvent.click(screen.getByTestId(`note-delete-${existingId}`));
    await waitFor(() => expect(store.getWorkspace().notes.some((n) => n.id === existingId)).toBe(false));
    expect(within(workThread).queryByText('Обработано: согласовано.')).toBeNull();

    // Switching the selected work rebinds private notes to its employee.
    fireEvent.click(screen.getByTestId('tab-main'));
    fireEvent.click(screen.getByTestId(`subtask-${child126.id}`));
    await waitFor(() => expect(screen.getByTestId('task-modal')).toHaveAttribute('data-selected-id', child126.id));
    fireEvent.click(screen.getByTestId('tab-comments'));
    expect(screen.getByTestId(`notes-task-${child126.id}`)).toBeInTheDocument();
    expect(screen.getByTestId(`notes-employee_private-${ivanov.id}`)).toBeInTheDocument();
    expect(screen.queryByTestId(`notes-employee_private-${siderov.id}`)).toBeNull();
    // Parent discussion stays, while TT-127 comments are no longer shown.
    expect(within(screen.getByTestId(`notes-task-${parent.id}`)).getByText('Обсуждение на уровне задачи.')).toBeInTheDocument();
    expect(screen.queryByTestId(`notes-task-${child127.id}`)).toBeNull();
  });

  it('T21 dependencies tab shows FS links, navigates via a link and history tab lists events', async () => {
    const { ws0, store } = wired();
    const parent = taskByKey(ws0, 'TT-125');
    const child127 = taskByKey(ws0, 'TT-127');
    const child126 = taskByKey(ws0, 'TT-126');
    const child128 = taskByKey(ws0, 'TT-128');
    render(<Harness store={store} />);
    await openFromBar(child127.id);

    fireEvent.click(screen.getByTestId('tab-dependencies'));
    expect(screen.getByTestId('dependencies-panel')).toBeInTheDocument();
    expect(screen.getByTestId(`dependency-in-${child126.id}`)).toHaveTextContent(child126.title);
    expect(screen.getByTestId(`dependency-out-${child128.id}`)).toHaveTextContent(child128.title);
    // Navigate to the sibling predecessor via the dependency link.
    fireEvent.click(within(screen.getByTestId(`dependency-in-${child126.id}`)).getByRole('button', { name: /TT-126/ }));
    await waitFor(() => expect(screen.getByTestId('task-modal')).toHaveAttribute('data-selected-id', child126.id));
    expect(screen.getByTestId('tab-main')).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByTestId('atomic-title')).toHaveValue(child126.title);

    // History tab: selected work events + separate parent group.
    fireEvent.click(screen.getByTestId('tab-history'));
    expect(screen.getByTestId(`task-history-group-${child126.id}`)).toBeInTheDocument();
    expect(screen.getByTestId(`task-history-group-${parent.id}`)).toBeInTheDocument();
    expect(screen.getByTestId(`task-history-list-${child126.id}`)).toHaveTextContent('Создана задача');
    expect(screen.getByTestId(`task-history-list-${child126.id}`)).toHaveTextContent('Статус: Открыта → В работе');

    // Editing the title adds an updated event to the selected work history.
    fireEvent.click(screen.getByTestId('tab-main'));
    fireEvent.change(screen.getByTestId('atomic-title'), { target: { value: 'Согласование требований (v2)' } });
    fireEvent.click(screen.getByTestId('task-modal-done'));
    await waitFor(() => expect(screen.queryByTestId('task-modal')).toBeNull());
    await openFromBar(child126.id);
    fireEvent.click(screen.getByTestId('tab-history'));
    const list = screen.getByTestId(`task-history-list-${child126.id}`);
    expect(list).toHaveTextContent('Название');
    expect(list).toHaveTextContent('Согласование требований (v2)');
    // Newest first: the updated event is the first item.
    expect(list.firstElementChild).toHaveAttribute('data-event-type', 'updated');
  });

  it('T21 deadline dialog cancels, confirms without and with comment, and repeats without a new event', async () => {
    const { ws0, store } = wired();
    const parent = taskByKey(ws0, 'TT-125');
    render(<Harness store={store} />);
    await openFromBar(taskByKey(ws0, 'TT-127').id);

    // Cancel leaves deadline and history untouched.
    fireEvent.click(screen.getByTestId('header-deadline-edit'));
    expect(screen.getByTestId('deadline-dialog')).toHaveAttribute('data-task-id', parent.id);
    expect(screen.getByTestId('deadline-current')).toHaveTextContent('18.12.2026');
    expect(screen.getByTestId('deadline-new')).toHaveValue('2026-12-18');
    fireEvent.change(screen.getByTestId('deadline-new'), { target: { value: '2026-12-24' } });
    fireEvent.click(screen.getByTestId('deadline-cancel'));
    expect(screen.queryByTestId('deadline-dialog')).toBeNull();
    expect(screen.getByTestId('header-deadline')).toHaveTextContent('18.12.2026');
    expect(store.getWorkspace().composites.find((c) => c.taskId === parent.id)?.deadline).toBe('2026-12-18');
    expect(store.getWorkspace().deadlineChanges).toHaveLength(0);

    // Escape in the dialog closes only the dialog.
    fireEvent.click(screen.getByTestId('header-deadline-edit'));
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByTestId('deadline-dialog')).toBeNull();
    expect(screen.getByTestId('task-modal')).toBeInTheDocument();

    // Confirm 24 Dec without comment.
    fireEvent.click(screen.getByTestId('header-deadline-edit'));
    fireEvent.change(screen.getByTestId('deadline-new'), { target: { value: '2026-12-24' } });
    fireEvent.click(screen.getByTestId('deadline-confirm'));
    await waitFor(() => expect(screen.queryByTestId('deadline-dialog')).toBeNull());
    expect(screen.getByTestId('header-deadline')).toHaveTextContent('24.12.2026');
    expect(screen.getByTestId('header-initial-deadline')).toHaveTextContent('18.12.2026');

    // Confirm 29 Dec with comment.
    fireEvent.click(screen.getByTestId('header-deadline-edit'));
    expect(screen.getByTestId('deadline-current')).toHaveTextContent('24.12.2026');
    fireEvent.change(screen.getByTestId('deadline-new'), { target: { value: '2026-12-29' } });
    fireEvent.change(screen.getByTestId('deadline-comment'), { target: { value: 'Согласовано с заказчиком' } });
    fireEvent.click(screen.getByTestId('deadline-confirm'));
    await waitFor(() => expect(screen.queryByTestId('deadline-dialog')).toBeNull());
    expect(screen.getByTestId('header-deadline')).toHaveTextContent('29.12.2026');
    let ws = store.getWorkspace();
    expect(ws.composites.find((c) => c.taskId === parent.id)?.deadline).toBe('2026-12-29');
    expect(ws.deadlineChanges.map((d) => [d.oldDay, d.newDay, d.comment])).toEqual([
      ['2026-12-18', '2026-12-24', null],
      ['2026-12-24', '2026-12-29', 'Согласовано с заказчиком'],
    ]);

    // History of the parent: two entries, comment only on the second, newest first.
    fireEvent.click(screen.getByTestId('tab-history'));
    const parentGroup = screen.getByTestId(`task-history-group-${parent.id}`);
    const deadlineEvents = within(parentGroup)
      .getAllByTestId(/history-event-/)
      .filter((el) => el.getAttribute('data-event-type') === 'deadline_changed');
    expect(deadlineEvents).toHaveLength(2);
    expect(deadlineEvents[0]).toHaveTextContent('29.12.2026');
    expect(deadlineEvents[0]).toHaveAttribute('data-testid', expect.stringMatching(/^history-event-/));
    expect(within(deadlineEvents[0]).getByTestId(/history-comment-/)).toHaveTextContent('Согласовано с заказчиком');
    expect(deadlineEvents[1]).toHaveTextContent('24.12.2026');
    expect(within(deadlineEvents[1]).queryByTestId(/history-comment-/)).toBeNull();

    // Repeating 29 Dec (even with a comment) does not add another renegotiation event.
    fireEvent.click(screen.getByTestId('tab-main'));
    fireEvent.click(screen.getByTestId('header-deadline-edit'));
    fireEvent.change(screen.getByTestId('deadline-new'), { target: { value: '2026-12-29' } });
    fireEvent.change(screen.getByTestId('deadline-comment'), { target: { value: 'Повтор' } });
    fireEvent.click(screen.getByTestId('deadline-confirm'));
    await waitFor(() => expect(screen.queryByTestId('deadline-dialog')).toBeNull());
    ws = store.getWorkspace();
    expect(ws.deadlineChanges).toHaveLength(2);
    expect(screen.getByTestId('header-deadline')).toHaveTextContent('29.12.2026');
  });
});

describe('T21 statuses, periods, Jira and child actions', () => {
  it('T21 status transitions: pause with reason, close, reopen creates a new cycle', async () => {
    const { ws0, store } = wired();
    const child127 = taskByKey(ws0, 'TT-127');
    const oldCycle = cycleOf(ws0, child127.id);
    render(<Harness store={store} />);
    await openFromBar(child127.id);

    // Paused requires a comment prompt (optional text).
    fireEvent.change(screen.getByTestId('atomic-status'), { target: { value: 'paused' } });
    expect(screen.getByTestId('atomic-pause')).toBeInTheDocument();
    // Cancel keeps the status untouched.
    fireEvent.change(screen.getByTestId('pause-comment'), { target: { value: 'Отменённая пауза' } });
    fireEvent.click(screen.getByTestId('pause-cancel'));
    expect(screen.queryByTestId('atomic-pause')).toBeNull();
    expect(screen.getByTestId('atomic-status')).toHaveValue('active');
    expect(store.getWorkspace().rev).toBe(ws0.rev);

    fireEvent.change(screen.getByTestId('atomic-status'), { target: { value: 'paused' } });
    fireEvent.change(screen.getByTestId('pause-comment'), { target: { value: 'Ожидаем доступ к SMTP' } });
    fireEvent.click(screen.getByTestId('pause-confirm'));
    await waitFor(() =>
      expect(store.getWorkspace().atomics.find((a) => a.taskId === child127.id)?.status).toBe('paused'),
    );
    expect(screen.getByTestId('atomic-status')).toHaveValue('paused');
    expect(screen.queryByTestId('atomic-pause')).toBeNull();
    const pauseEvent = store.getWorkspace().events.at(-1)!;
    expect(pauseEvent).toMatchObject({
      entityKind: 'atomic',
      entityId: child127.id,
      type: 'status_changed',
      comment: 'Ожидаем доступ к SMTP',
      before: { status: 'active' },
      after: { status: 'paused' },
    });

    // Back to active immediately.
    fireEvent.change(screen.getByTestId('atomic-status'), { target: { value: 'active' } });
    await waitFor(() => expect(store.getWorkspace().atomics.find((a) => a.taskId === child127.id)?.status).toBe('active'));

    // Close: current cycle freezes and the card locks planning fields.
    fireEvent.change(screen.getByTestId('atomic-status'), { target: { value: 'closed' } });
    await waitFor(() => expect(store.getWorkspace().atomics.find((a) => a.taskId === child127.id)?.status).toBe('closed'));
    let ws = store.getWorkspace();
    expect(cycleOf(ws, child127.id).closedOn).toBe('2026-12-09');
    expect(screen.getByTestId('atomic-start')).toBeDisabled();
    expect(screen.getByTestId('atomic-end')).toBeDisabled();
    expect(screen.queryByTestId('atomic-unplan')).toBeNull();

    // Reopen creates a new empty cycle and returns to editing.
    fireEvent.change(screen.getByTestId('atomic-status'), { target: { value: 'active' } });
    await waitFor(() => expect(store.getWorkspace().atomics.find((a) => a.taskId === child127.id)?.status).toBe('active'));
    ws = store.getWorkspace();
    const cycles = ws.cycles.filter((c) => c.taskId === child127.id);
    expect(cycles).toHaveLength(2);
    const reopened = cycles.find((c) => c.id !== oldCycle.id)!;
    expect(reopened.periods).toEqual([]);
    expect(reopened.employeeId).toBeNull();
    expect(reopened.estimateMin).toBeNull();
    expect(ws.atomics.find((a) => a.taskId === child127.id)?.latestCycleId).toBe(reopened.id);
    expect(screen.getByTestId('atomic-status')).toHaveValue('active');
    expect(screen.getByTestId('atomic-plan-empty')).toHaveTextContent('Нет плана');
    expect(screen.getByTestId('atomic-start')).toHaveValue('');
    expect(screen.getByTestId('atomic-title')).toHaveValue(child127.title);

    fireEvent.click(screen.getByTestId('tab-history'));
    const historyText = screen.getByTestId(`task-history-list-${child127.id}`).textContent ?? '';
    expect(historyText).toContain('Статус: Закрыта → В работе');
    expect(historyText).toContain('Создан цикл работы');
  });

  it('T21 closing the last child closes the parent; actual close date can be corrected and reset', async () => {
    const { ws0, store } = wired();
    const parent = taskByKey(ws0, 'TT-125');
    const child126 = taskByKey(ws0, 'TT-126');
    const child127 = taskByKey(ws0, 'TT-127');
    const child128 = taskByKey(ws0, 'TT-128');
    await store.dispatch({ type: 'changeStatus', taskId: child126.id, to: 'closed' });
    await store.dispatch({ type: 'changeStatus', taskId: child128.id, to: 'closed' });
    const beforeOpen = store.getWorkspace();
    expect(beforeOpen.composites.find((c) => c.taskId === parent.id)?.closedOn).toBeNull();
    expect(screen.queryByTestId('task-modal')).toBeNull();

    render(<Harness store={store} />);
    await openFromBar(child127.id);
    fireEvent.change(screen.getByTestId('atomic-status'), { target: { value: 'closed' } });
    await waitFor(() =>
      expect(store.getWorkspace().composites.find((c) => c.taskId === parent.id)?.closedOn).toBe('2026-12-09'),
    );
    const ws = store.getWorkspace();
    expect(ws.composites.find((c) => c.taskId === parent.id)?.deadlineAtClose).toBe('2026-12-18');
    expect(screen.getByTestId('subtasks-progress')).toHaveTextContent('Закрыто 3 из 3');
    expect(screen.getByTestId('header-actual-closed')).toHaveTextContent('09.12.2026');
    const parentClosedEvent = ws.events.find((e) => e.entityKind === 'composite' && e.entityId === parent.id && e.type === 'closed');
    expect(parentClosedEvent).toBeDefined();

    // Correct the actual close date.
    fireEvent.click(screen.getByTestId('header-closed-on-edit'));
    expect(screen.getByTestId('header-closed-on-input')).toHaveValue('2026-12-09');
    fireEvent.change(screen.getByTestId('header-closed-on-input'), { target: { value: '2026-12-08' } });
    fireEvent.click(screen.getByTestId('header-closed-on-save'));
    await waitFor(() =>
      expect(store.getWorkspace().composites.find((c) => c.taskId === parent.id)?.correctedClosedOn).toBe('2026-12-08'),
    );
    expect(screen.getByTestId('header-actual-closed')).toHaveTextContent('08.12.2026');
    expect(screen.queryByTestId('header-closed-on-form')).toBeNull();

    fireEvent.click(screen.getByTestId('tab-history'));
    const parentGroup = screen.getByTestId(`task-history-group-${parent.id}`);
    expect(
      within(parentGroup)
        .getAllByTestId(/history-event-/)
        .some((el) => el.getAttribute('data-event-type') === 'closed_on_corrected'),
    ).toBe(true);

    // Reset returns the automatic close date.
    fireEvent.click(screen.getByTestId('tab-main'));
    fireEvent.click(screen.getByTestId('header-closed-on-edit'));
    expect(screen.getByTestId('header-closed-on-reset')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('header-closed-on-reset'));
    await waitFor(() =>
      expect(store.getWorkspace().composites.find((c) => c.taskId === parent.id)?.correctedClosedOn).toBeNull(),
    );
    expect(screen.getByTestId('header-actual-closed')).toHaveTextContent('09.12.2026');
  });

  it('T21 periods: split, duration/gap edits, merge and unplan with assignee autosave', async () => {
    const { ws0, store } = wired();
    const child127 = taskByKey(ws0, 'TT-127');
    const ivanov = emp(ws0, 'Иванов');
    render(<Harness store={store} />);
    await openFromBar(child127.id);

    // Add a period by splitting on 2026-12-10.
    fireEvent.click(screen.getByTestId('atomic-add-period'));
    expect(screen.getByTestId('atomic-add-period-form')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('atomic-add-period-confirm'));
    await waitFor(() =>
      expect(screen.getByTestId('atomic-add-period-error')).toHaveTextContent(/дату/i),
    );
    fireEvent.change(screen.getByTestId('atomic-add-period-date'), { target: { value: '2026-12-10' } });
    fireEvent.click(screen.getByTestId('atomic-add-period-confirm'));
    await waitFor(() => expect(cycleOf(store.getWorkspace(), child127.id).periods).toHaveLength(2));
    expect(screen.queryByTestId('atomic-add-period-form')).toBeNull();
    let periods = cycleOf(store.getWorkspace(), child127.id).periods;
    const secondId = periods.find((p) => p.start === '2026-12-10')!.id;
    expect(periods.map((p) => [p.start, p.end, p.workDays])).toEqual([
      ['2026-12-09', '2026-12-09', 1],
      ['2026-12-10', '2026-12-11', 2],
    ]);
    expect(screen.getByTestId('atomic-start')).toHaveValue('2026-12-09');
    expect(screen.getByTestId('atomic-end')).toHaveValue('2026-12-09');
    expect(screen.getByTestId('atomic-duration')).toHaveValue('1');
    expect(screen.getByTestId(`period-start-${secondId}`)).toHaveValue('2026-12-10');
    expect(screen.getByTestId(`period-duration-${secondId}`)).toHaveValue('2');
    expect(screen.getAllByTestId(/^period-gap-/)).toHaveLength(1);

    // Set a gap before the second period: it shifts later, first period stays.
    fireEvent.change(screen.getByTestId(`period-gap-${secondId}`), { target: { value: '1' } });
    await waitFor(() => {
      const p = cycleOf(store.getWorkspace(), child127.id).periods.find((x) => x.id === secondId)!;
      expect(p.gapBefore).toBe(1);
      expect(p.start).toBe('2026-12-11');
    });
    expect(screen.getByTestId('atomic-end')).toHaveValue('2026-12-09');
    expect(screen.getByTestId(`period-start-${secondId}`)).toHaveValue('2026-12-11');

    // Gap 0 merges adjacent pieces back into one period without a separate merge command.
    expect(screen.queryByTestId(`period-merge-${secondId}`)).toBeNull();
    fireEvent.change(screen.getByTestId(`period-gap-${secondId}`), { target: { value: '0' } });
    await waitFor(() => expect(cycleOf(store.getWorkspace(), child127.id).periods).toHaveLength(1));
    periods = cycleOf(store.getWorkspace(), child127.id).periods;
    expect(periods[0]).toMatchObject({ start: '2026-12-09', end: '2026-12-11', workDays: 3, gapBefore: 0 });
    expect(store.getWorkspace().events.at(-1)?.type).toBe('gap_changed');

    // Edit the first period length: end date resizes.
    fireEvent.change(screen.getByTestId('atomic-duration'), { target: { value: '2' } });
    await waitFor(() => expect(cycleOf(store.getWorkspace(), child127.id).periods[0].end).toBe('2026-12-10'));

    // Unplan clears the plan and assignee; estimate survives.
    fireEvent.click(screen.getByTestId('atomic-unplan'));
    await waitFor(() => expect(cycleOf(store.getWorkspace(), child127.id).periods).toEqual([]));
    let cycle = cycleOf(store.getWorkspace(), child127.id);
    expect(cycle.employeeId).toBeNull();
    expect(cycle.estimateMin).toBe(960);
    expect(screen.getByTestId('atomic-plan-empty')).toHaveTextContent('Нет плана');
    expect(screen.getByTestId('atomic-employee')).toHaveValue('');

    // Unplanned cycle assignee is saved immediately through setField.
    const callsBefore = store.getWorkspace().rev;
    fireEvent.change(screen.getByTestId('atomic-employee'), { target: { value: ivanov.id } });
    await waitFor(() => expect(cycleOf(store.getWorkspace(), child127.id).employeeId).toBe(ivanov.id));
    expect(store.getWorkspace().rev).toBe(callsBefore + 1);
    expect(store.getWorkspace().events.at(-1)).toMatchObject({
      entityKind: 'cycle',
      type: 'updated',
      after: { employeeId: ivanov.id },
    });

    // Estimate autosave and duration without a plan save requestedDays.
    fireEvent.change(screen.getByTestId('atomic-estimate'), { target: { value: '480' } });
    fireEvent.blur(screen.getByTestId('atomic-estimate'));
    await waitFor(() => expect(cycleOf(store.getWorkspace(), child127.id).estimateMin).toBe(480));
    fireEvent.change(screen.getByTestId('atomic-duration'), { target: { value: '4' } });
    fireEvent.blur(screen.getByTestId('atomic-duration'));
    await waitFor(() => expect(cycleOf(store.getWorkspace(), child127.id).requestedDays).toBe(4));
    // Starting from the card places the cycle for the selected employee.
    fireEvent.change(screen.getByTestId('atomic-start'), { target: { value: '2026-12-14' } });
    await waitFor(() => expect(cycleOf(store.getWorkspace(), child127.id).periods).toHaveLength(1));
    cycle = cycleOf(store.getWorkspace(), child127.id);
    expect(cycle.periods[0]).toMatchObject({ start: '2026-12-14', workDays: 4 });
  });

  it('T21 periods: merge action appears for adjacent periods with zero gap and merges them', async () => {
    const ws0 = makeDemo(42, '2026-12-09');
    const child127 = taskByKey(ws0, 'TT-127');
    ws0.cycles = ws0.cycles.map((c) =>
      c.taskId === child127.id
        ? {
            ...c,
            periods: [
              { id: 'p1', start: '2026-12-09', end: '2026-12-09', workDays: 1, gapBefore: 0 },
              { id: 'p2', start: '2026-12-10', end: '2026-12-11', workDays: 2, gapBefore: 0 },
            ],
          }
        : c,
    );
    const { store } = wired(ws0);
    render(<Harness store={store} />);
    await openFromBar(child127.id);
    expect(screen.getByTestId('period-row-p2')).toBeInTheDocument();
    expect(screen.getByTestId('period-gap-p2')).toHaveValue('0');
    fireEvent.click(screen.getByTestId('period-merge-p2'));
    await waitFor(() => expect(cycleOf(store.getWorkspace(), child127.id).periods).toHaveLength(1));
    expect(cycleOf(store.getWorkspace(), child127.id).periods[0]).toMatchObject({
      start: '2026-12-09',
      end: '2026-12-11',
      workDays: 3,
    });
    expect(store.getWorkspace().events.at(-1)?.type).toBe('merged');
  });

  it('T21 mixed Jira binding: parent key in header, own key of work, clearing falls back to parent key in calendar', async () => {
    const { ws0, store } = wired();
    const parent = taskByKey(ws0, 'TT-125');
    const child127 = taskByKey(ws0, 'TT-127');
    const openSpy = vi.spyOn(window, 'open').mockImplementation(() => null);
    render(<Harness store={store} />);
    await openFromBar(child127.id);

    expect(screen.getByTestId('composite-key')).toHaveValue('TT-125');
    expect(screen.getByTestId('atomic-key')).toHaveValue('TT-127');
    fireEvent.click(screen.getByTestId('composite-key-open'));
    await waitFor(() => expect(openSpy).toHaveBeenCalledWith('https://jira.example.org/browse/TT-125', '_blank', 'noopener,noreferrer'));
    fireEvent.click(screen.getByTestId('atomic-key-open'));
    await waitFor(() => expect(openSpy).toHaveBeenCalledWith('https://jira.example.org/browse/TT-127', '_blank', 'noopener,noreferrer'));

    // A link to the configured Jira server is normalized to the bare key.
    fireEvent.change(screen.getByTestId('atomic-key'), {
      target: { value: 'https://jira.example.org/browse/tt-777?focused=true' },
    });
    fireEvent.blur(screen.getByTestId('atomic-key'));
    await waitFor(() => expect(store.getWorkspace().tasks.find((t) => t.id === child127.id)?.jiraKey).toBe('TT-777'));
    expect(screen.getByTestId('atomic-key')).toHaveValue('TT-777');
    expect(barOf(child127.id)).toHaveTextContent('TT-777');

    // Invalid key shows an error and never opens a link.
    openSpy.mockClear();
    fireEvent.change(screen.getByTestId('atomic-key'), { target: { value: 'не ключ' } });
    fireEvent.click(screen.getByTestId('atomic-key-open'));
    expect(screen.getByTestId('atomic-key-error')).toHaveTextContent(/Некорректный ключ/i);
    expect(openSpy).not.toHaveBeenCalled();

    // Duplicate key warns but still saves.
    fireEvent.change(screen.getByTestId('atomic-key'), { target: { value: 'TT-126' } });
    expect(screen.getByTestId('atomic-key-duplicate')).toHaveTextContent('TT-126');
    fireEvent.blur(screen.getByTestId('atomic-key'));
    await waitFor(() => expect(store.getWorkspace().tasks.find((t) => t.id === child127.id)?.jiraKey).toBe('TT-126'));

    // Clearing the work key falls back to the parent's key on the calendar.
    fireEvent.change(screen.getByTestId('atomic-key'), { target: { value: '' } });
    fireEvent.blur(screen.getByTestId('atomic-key'));
    await waitFor(() => expect(store.getWorkspace().tasks.find((t) => t.id === child127.id)?.jiraKey).toBeNull());
    expect(screen.getByTestId('atomic-key')).toHaveValue('');
    expect(barOf(child127.id)).toHaveTextContent('TT-125');
    expect(store.getWorkspace().tasks.find((t) => t.id === parent.id)?.jiraKey).toBe('TT-125');
  });

  it('T21 add subtask validates title and selects the new work', async () => {
    const { ws0, store } = wired();
    const parent = taskByKey(ws0, 'TT-125');
    render(<Harness store={store} />);
    await openFromBar(taskByKey(ws0, 'TT-127').id);

    fireEvent.click(screen.getByTestId('add-subtask'));
    expect(screen.getByTestId('add-subtask-form')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('new-subtask-submit'));
    await waitFor(() => expect(screen.getByTestId('add-subtask-error')).toHaveTextContent(/пустым/i));
    expect(store.getWorkspace().rev).toBe(ws0.rev);

    fireEvent.click(screen.getByTestId('new-subtask-submit'));
    fireEvent.change(screen.getByTestId('new-subtask-title'), { target: { value: '  Настроить журналирование  ' } });
    fireEvent.click(screen.getByTestId('new-subtask-submit'));
    await waitFor(() =>
      expect(store.getWorkspace().tasks.some((t) => t.parentId === parent.id && t.title === 'Настроить журналирование')).toBe(true),
    );
    const created = store.getWorkspace().tasks.find((t) => t.parentId === parent.id && t.title === 'Настроить журналирование')!;
    expect(created.kind).toBe('atomic');
    await waitFor(() => expect(screen.getByTestId('task-modal')).toHaveAttribute('data-selected-id', created.id));
    expect(screen.getByTestId('subtasks-progress')).toHaveTextContent('Закрыто 0 из 4');
    expect(screen.getByTestId('atomic-title')).toHaveValue('Настроить журналирование');
    expect(screen.getByTestId('atomic-plan-empty')).toHaveTextContent('Нет плана');
    expect(screen.queryByTestId('add-subtask-form')).toBeNull();
    const cycle = store.getWorkspace().cycles.find((c) => c.taskId === created.id)!;
    expect(cycle.periods).toEqual([]);
    expect(cycle.employeeId).toBeNull();
  });
});
