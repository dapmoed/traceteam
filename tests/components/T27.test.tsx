/**
 * T27 (review #14, #15, #16): the unfinished daily keeps one draft with its
 * stage, position, discussion marks and last note; finishing is blocked on a
 * repeat and the next meeting gets a new id.
 */
import { useCallback, useEffect, useState } from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { makeDemo } from '../../src/dev/demo';
import { createFakeAdapter, type FakeAdapterHooks } from '../../src/dev/fakeAdapter';
import { WorkspaceStore, type DispatchOptions } from '../../src/application/store';
import type { Command } from '../../src/application/contracts';
import { Daily } from '../../src/features/daily/Daily';
import { buildAgenda } from '../../src/domain/agenda';
import { formatDisplayDate, localDateString } from '../../src/platform/displayDate';
import type { Meeting as StoredMeeting, Workspace } from '../../src/domain/model';

function Harness({ store }: { store: WorkspaceStore }) {
  const [ws, setWs] = useState(store.getWorkspace());
  useEffect(() => store.subscribe((next) => setWs(next)), [store]);
  const dispatch = useCallback(
    (command: Command, options?: DispatchOptions) => store.dispatch(command, options),
    [store],
  );
  return <Daily ws={ws} dispatch={dispatch} />;
}

function wired(
  initial?: Workspace,
  options?: { hooks?: FakeAdapterHooks; today?: () => string },
) {
  const ws0 = initial ?? makeDemo(42, '2026-12-09');
  const adapter = createFakeAdapter(ws0, options?.hooks);
  const store = new WorkspaceStore(adapter, ws0, options?.today ? { today: options.today } : undefined);
  return { ws0, adapter, store };
}

/** Simulates the native read after a local day change (asOfDay and rev are bumped). */
async function moveToDay(
  adapter: { ws: () => Workspace },
  store: WorkspaceStore,
  day: { current: string },
  nextDay: string,
): Promise<void> {
  day.current = nextDay;
  const raw = adapter.ws();
  raw.asOfDay = nextDay;
  raw.rev += 1;
  await act(async () => {
    await store.refreshIfDayChanged();
  });
}

const unfinished = (ws: Workspace): StoredMeeting[] =>
  ws.meetings.filter((m) => !m.endedAt && !m.finalSnapshotJson);

const meetingNotes = (ws: Workspace, meetingId: string) =>
  ws.notes.filter((n) => n.scope === 'meeting' && (n.meetingId === meetingId || n.subjectId === meetingId));

beforeEach(() => {
  localStorage.clear();
});

describe('T27 the draft of the daily (review #14, #15, #16)', () => {
  it('T27 review the interrupted daily keeps one draft, stage, marks and the last note after reopening', async () => {
    const { ws0, store } = wired();
    const count = buildAgenda(ws0, '2026-12-09', null).count;
    expect(count).toBe(18);

    const view = render(<Harness store={store} />);

    // The draft is created before the first dependent write and has its own id.
    await waitFor(() => expect(unfinished(store.getWorkspace())).toHaveLength(1));
    const draft = unfinished(store.getWorkspace())[0];
    expect(draft.id).not.toBe(`meeting-${ws0.asOfDay}`);

    // One discussed task of 18 and two edits of the same common note.
    fireEvent.click(screen.getByTestId('daily-discuss-TT-125'));
    await waitFor(() => {
      const item = store.getWorkspace().agendaItems.find(
        (a) => a.meetingId === draft.id && a.subjectId === ws0.tasks.find((t) => t.jiraKey === 'TT-125')!.id,
      );
      expect(item?.discussedAt).toBeTruthy();
    });

    const notes = screen.getByTestId('daily-notes');
    fireEvent.change(notes, { target: { value: 'Первая версия' } });
    fireEvent.blur(notes);
    await waitFor(() => expect(meetingNotes(store.getWorkspace(), draft.id)).toHaveLength(1));
    const noteId = meetingNotes(store.getWorkspace(), draft.id)[0].id;

    fireEvent.change(notes, { target: { value: 'Вторая версия' } });
    fireEvent.blur(notes);
    await waitFor(() => {
      const rows = meetingNotes(store.getWorkspace(), draft.id);
      expect(rows).toHaveLength(1);
      expect(rows[0].id).toBe(noteId);
      expect(rows[0].body).toBe('Вторая версия');
    });
    expect(store.getWorkspace().meetings.find((m) => m.id === draft.id)?.notes).toBe('Вторая версия');

    // Stage 2 is saved in the draft.
    fireEvent.click(screen.getByTestId('daily-stage-employee'));
    await waitFor(() => {
      expect(store.getWorkspace().meetings.find((m) => m.id === draft.id)?.stage).toBe(2);
    });
    expect(screen.getByTestId('daily-employee-stage')).toBeInTheDocument();

    // Leave the screen and open it again: the same draft is resumed.
    view.unmount();
    const resumed = render(<Harness store={store} />);
    expect(unfinished(store.getWorkspace())).toHaveLength(1);
    expect(screen.getByTestId('daily-employee-stage')).toBeInTheDocument();
    expect(screen.getByTestId('daily-stage-employee')).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('daily-notes')).toHaveValue('Вторая версия');

    // Stage 1 keeps the mark and the counter of the same draft.
    fireEvent.click(screen.getByTestId('daily-stage-analyst'));
    expect(screen.getByTestId('daily-progress')).toHaveTextContent('Этап 1: 1 из 18');
    expect(screen.getByTestId('daily-discuss-TT-125')).toHaveAttribute('aria-pressed', 'true');

    // The opened task position is stored and restored.
    const parent = screen.getByTestId('daily-parent-TT-125');
    fireEvent.click(within(parent).getAllByRole('button')[0]);
    await screen.findByTestId('task-modal');
    const parentTask = ws0.tasks.find((t) => t.jiraKey === 'TT-125')!;
    await waitFor(() => {
      expect(store.getWorkspace().meetings.find((m) => m.id === draft.id)?.cursorId).toBe(parentTask.id);
    });

    resumed.unmount();
    render(<Harness store={store} />);
    expect(screen.getByTestId('daily-analyst-stage')).toBeInTheDocument();
    expect(await screen.findByTestId('task-modal')).toBeInTheDocument();
  });

  it('T27 review finish is blocked on a repeat and the next meeting gets a new id', async () => {
    const { store } = wired();
    const view = render(<Harness store={store} />);
    await waitFor(() => expect(unfinished(store.getWorkspace())).toHaveLength(1));
    const firstId = unfinished(store.getWorkspace())[0].id;
    fireEvent.click(screen.getByTestId('daily-discuss-TT-125'));
    await waitFor(() => {
      expect(
        store.getWorkspace().agendaItems.find((a) => a.meetingId === firstId && a.discussedAt),
      ).toBeTruthy();
    });

    const finish = screen.getByTestId('daily-finish');
    // Two clicks in one tick: the second one must not send a second finish.
    fireEvent.click(finish);
    fireEvent.click(finish);

    expect(await screen.findByTestId('meeting-snapshot')).toBeInTheDocument();
    const finishAfter = screen.getByTestId('daily-finish');
    expect(finishAfter).toBeDisabled();
    expect(screen.getByTestId('daily-finish-status')).toHaveTextContent('Встреча завершена');
    const meetings = store.getWorkspace().meetings;
    expect(meetings).toHaveLength(1);
    expect(meetings[0].id).toBe(firstId);
    expect(meetings[0].endedAt).toBeTruthy();
    expect(meetings[0].finalSnapshotJson).toBeTruthy();
    expect(meetings[0].finalSnapshotJson).toContain('"discussed":1');

    // The next meeting of the same day starts only by the explicit action of
    // the user (F08): the finished result is shown until then.
    view.unmount();
    render(<Harness store={store} />);
    expect(await screen.findByTestId('daily-start-next')).toBeInTheDocument();
    expect(unfinished(store.getWorkspace())).toHaveLength(0);
    fireEvent.click(screen.getByTestId('daily-start-next'));
    await waitFor(() => expect(unfinished(store.getWorkspace())).toHaveLength(1));
    const secondId = unfinished(store.getWorkspace())[0].id;
    expect(secondId).not.toBe(firstId);
    expect(store.getWorkspace().meetings.filter((m) => m.endedAt)).toHaveLength(1);

    fireEvent.click(screen.getByTestId('daily-finish'));
    expect(await screen.findByTestId('meeting-snapshot')).toBeInTheDocument();
    await waitFor(() => {
      expect(store.getWorkspace().meetings.filter((m) => m.endedAt)).toHaveLength(2);
    });
    const completed = store.getWorkspace().meetings.filter((m) => m.endedAt);
    expect(new Set(completed.map((m) => m.id)).size).toBe(2);
    expect(completed.find((m) => m.id === firstId)).toBeTruthy();
    expect(completed.find((m) => m.id === secondId)).toBeTruthy();
  });

  it('T27 review the first stage updates the card fields without resetting its order and marks', async () => {
    const { ws0, store } = wired();
    const parent = ws0.tasks.find((t) => t.jiraKey === 'TT-125')!;
    render(<Harness store={store} />);
    await waitFor(() => expect(unfinished(store.getWorkspace())).toHaveLength(1));

    const parentOrder = () =>
      Array.from(screen.getByTestId('daily-analyst-stage').querySelectorAll('article.daily-parent')).map(
        (node) => node.getAttribute('data-testid'),
      );
    const orderBefore = parentOrder();
    expect(orderBefore.length).toBeGreaterThan(0);
    fireEvent.click(screen.getByTestId('daily-discuss-TT-125'));
    await waitFor(() => {
      expect(
        store.getWorkspace().agendaItems.find(
          (item) => item.subjectId === parent.id && Boolean(item.discussedAt),
        ),
      ).toBeTruthy();
    });

    // Change the agreed deadline in the task card.
    const parentRow = screen.getByTestId('daily-parent-TT-125');
    fireEvent.click(within(parentRow).getAllByRole('button')[0]);
    await screen.findByTestId('task-modal');
    fireEvent.click(screen.getByTestId('header-deadline-edit'));
    fireEvent.change(screen.getByTestId('deadline-new'), { target: { value: '2026-12-25' } });
    fireEvent.click(screen.getByTestId('deadline-confirm'));
    await waitFor(() => {
      expect(store.getWorkspace().composites.find((c) => c.taskId === parent.id)?.deadline).toBe('2026-12-25');
    });
    fireEvent.click(screen.getByTestId('task-modal-close'));

    // The rows stay in the same order; the mark stays; the deadline field is updated.
    await waitFor(() => {
      expect(screen.getByTestId('daily-parent-TT-125')).toHaveTextContent('25.12.2026');
    });
    expect(screen.getByTestId('daily-parent-TT-125')).not.toHaveTextContent('18.12.2026');
    expect(screen.getByTestId('daily-discuss-TT-125')).toHaveAttribute('aria-pressed', 'true');
    const orderAfter = parentOrder();
    expect(orderAfter).toEqual(orderBefore);
  });

  it('T27 review task comments and card changes inside the daily belong to its meeting', async () => {
    const { ws0, store } = wired();
    const parent = ws0.tasks.find((t) => t.jiraKey === 'TT-125')!;
    render(<Harness store={store} />);
    await waitFor(() => expect(unfinished(store.getWorkspace())).toHaveLength(1));
    const draftId = unfinished(store.getWorkspace())[0].id;

    // A task comment is written from the card opened in the daily.
    fireEvent.click(within(screen.getByTestId('daily-parent-TT-125')).getAllByRole('button')[0]);
    await screen.findByTestId('task-modal');
    fireEvent.click(screen.getByTestId('tab-comments'));
    fireEvent.change(screen.getByTestId(`notes-input-task-${parent.id}`), {
      target: { value: 'КОММЕНТАРИЙ-ДЕЙЛИ' },
    });
    fireEvent.click(screen.getByTestId(`notes-submit-task-${parent.id}`));
    await waitFor(() => {
      const note = store.getWorkspace().notes.find((n) => n.body === 'КОММЕНТАРИЙ-ДЕЙЛИ');
      expect(note).toBeTruthy();
      expect(note?.meetingId).toBe(draftId);
      expect(
        store.getWorkspace().events.some(
          (event) => event.entityKind === 'note' && event.type === 'created' && event.meetingId === draftId,
        ),
      ).toBe(true);
    });
    fireEvent.click(screen.getByTestId('task-modal-close'));

    // A change of the same day outside the meeting: it must not get into the snapshot by time.
    const outside = await store.dispatch(
      { type: 'setField', entity: 'task', id: parent.id, field: 'description', value: 'Вне встречи' },
      { context: { now: new Date(Date.now() + 60_000).toISOString(), today: '2026-12-09' } },
    );
    expect(outside.ok).toBe(true);

    fireEvent.click(screen.getByTestId('daily-finish'));
    await screen.findByTestId('meeting-snapshot');
    await waitFor(() => {
      expect(store.getWorkspace().meetings.find((m) => m.id === draftId)?.finalSnapshotJson).toBeTruthy();
    });
    const finished = store.getWorkspace().meetings.find((m) => m.id === draftId)!;
    const snapshot = JSON.parse(finished.finalSnapshotJson!) as {
      comments: Array<{ body: string }>;
      changes: Array<{ entityKind: string; entityId: string; type: string }>;
    };
    expect(snapshot.comments.some((c) => c.body === 'КОММЕНТАРИЙ-ДЕЙЛИ')).toBe(true);
    expect(snapshot.changes.some((c) => c.entityKind === 'note' && c.type === 'created')).toBe(true);
    // The outside description change is not in the snapshot.
    expect(
      snapshot.changes.some((c) => c.entityKind === 'task' && c.entityId === parent.id && c.type === 'updated'),
    ).toBe(false);
    const meetingEvents = store
      .getWorkspace()
      .events.filter((event) => event.meetingId === draftId)
      .map((event) => `${event.entityKind}:${event.entityId}:${event.type}`);
    for (const change of snapshot.changes) {
      expect(meetingEvents).toContain(`${change.entityKind}:${change.entityId}:${change.type}`);
    }
  });

  it('T27 review an old meeting can be exported from history without changing its snapshot', async () => {
    const ws0 = makeDemo(42, '2026-12-09');
    const snapshot = {
      id: 'meeting-old',
      date: '2026-12-08',
      finishedAt: '2026-12-08T09:30:00.000Z',
      participants: [],
      absences: [],
      stages: { analyst: [], employee: [] },
      decisions: [],
      comments: [],
      changes: [],
      statistics: { parents: 0, closedChildren: 0, totalChildren: 0, percent: 0, discussed: 0, employees: 0 },
    };
    const storedSnapshot = JSON.stringify(snapshot);
    ws0.meetings.push({
      id: 'meeting-old',
      startedAt: '2026-12-08T09:00:00.000Z',
      endedAt: '2026-12-08T09:30:00.000Z',
      previousEnd: null,
      stage: 2,
      cursorId: null,
      notes: 'Старая встреча',
      finalSnapshotJson: storedSnapshot,
    });
    const { store } = wired(ws0);
    render(<Harness store={store} />);
    // The finished meeting of the previous day is shown; the next one starts
    // by the explicit action of the user (F08).
    expect(await screen.findByTestId('daily-start-next')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('daily-history'));
    // The result of the last finished meeting is shown on the screen, the
    // history opens the chosen one apart (F08).
    const history = screen.getByTestId('meeting-history');
    fireEvent.click(await within(history).findByTestId('meeting-history-meeting-old'));
    expect(await within(history).findByTestId('meeting-snapshot')).toBeInTheDocument();
    expect(within(history).getByTestId('snapshot-save')).toBeEnabled();
    expect(within(history).getByTestId('snapshot-copy')).toBeEnabled();

    const markdown = within(history).getByTestId('snapshot-markdown').textContent;
    const stage2 = within(history).getByTestId('snapshot-section-stage2');
    fireEvent.click(stage2);
    expect(within(history).getByTestId('snapshot-section-stage2')).not.toBeChecked();
    fireEvent.click(within(history).getByTestId('snapshot-section-stage2'));
    expect(within(history).getByTestId('snapshot-section-stage2')).toBeChecked();
    expect(within(history).getByTestId('snapshot-markdown').textContent).toBe(markdown);
    // The stored snapshot itself is not changed by reading and exporting.
    expect(store.getWorkspace().meetings.find((m) => m.id === 'meeting-old')?.finalSnapshotJson).toBe(storedSnapshot);
  });

  it('T27 review a finished meeting of the previous day is restored from history', async () => {
    const ws0 = makeDemo(42, '2026-12-09');
    const snapshot = {
      id: 'meeting-old',
      date: '2026-12-08',
      finishedAt: '2026-12-08T09:30:00.000Z',
      participants: [],
      absences: [],
      stages: { analyst: [], employee: [] },
      decisions: [],
      comments: [],
      changes: [],
      statistics: { parents: 0, closedChildren: 0, totalChildren: 0, percent: 0, discussed: 0, employees: 0 },
    };
    ws0.meetings.push({
      id: 'meeting-old',
      startedAt: '2026-12-08T09:00:00.000Z',
      endedAt: '2026-12-08T09:30:00.000Z',
      previousEnd: null,
      stage: 2,
      cursorId: null,
      notes: 'Старая встреча',
      finalSnapshotJson: JSON.stringify(snapshot),
    });
    const { store } = wired(ws0);
    render(<Harness store={store} />);
    // The next meeting is started explicitly (F08).
    fireEvent.click(await screen.findByTestId('daily-start-next'));
    await waitFor(() => expect(unfinished(store.getWorkspace())).toHaveLength(1));
    expect(unfinished(store.getWorkspace())[0].id).not.toBe('meeting-old');
    // The finished meeting is not the unfinished draft.
    expect(store.getWorkspace().meetings).toHaveLength(2);

    fireEvent.click(screen.getByTestId('daily-history'));
    fireEvent.click(await screen.findByTestId('meeting-history-meeting-old'));
    expect(await screen.findByTestId('meeting-snapshot')).toBeInTheDocument();
    expect(screen.getByTestId('snapshot-markdown')).toHaveTextContent('# Дейли 08.12.2026');
  });

  it('R09 a task created during the meeting keeps the fixed agenda and is available next time', async () => {
    const { store } = wired();
    const view = render(<Harness store={store} />);
    await waitFor(() => expect(unfinished(store.getWorkspace())).toHaveLength(1));
    const draftId = unfinished(store.getWorkspace())[0].id;

    const parentOrder = () =>
      Array.from(screen.getByTestId('daily-analyst-stage').querySelectorAll('article.daily-parent')).map(
        (node) => node.getAttribute('data-testid'),
      );
    const orderBefore = parentOrder();
    expect(orderBefore.length).toBeGreaterThan(0);
    fireEvent.click(screen.getByTestId('daily-discuss-TT-125'));
    await waitFor(() => {
      expect(
        store.getWorkspace().agendaItems.find(
          (item) => item.meetingId === draftId && Boolean(item.discussedAt),
        ),
      ).toBeTruthy();
    });
    const progressBefore = screen.getByTestId('daily-progress').textContent;

    // A new composite task is created from the daily after the meeting started.
    fireEvent.click(screen.getByTestId('daily-create'));
    await screen.findByTestId('daily-create-dialog');
    fireEvent.change(screen.getByTestId('quick-title'), { target: { value: 'R09 Новая работа' } });
    fireEvent.change(screen.getByTestId('quick-template'), {
      target: { value: store.getWorkspace().templates.find((t) => !t.archivedAt)!.id },
    });
    fireEvent.change(screen.getByTestId('quick-deadline'), { target: { value: '2026-12-20' } });
    fireEvent.click(screen.getByTestId('quick-submit'));
    await waitFor(() => {
      expect(store.getWorkspace().tasks.some((task) => task.title === 'R09 Новая работа')).toBe(true);
    });
    const created = store.getWorkspace().tasks.find((task) => task.title === 'R09 Новая работа')!;
    await waitFor(() => {
      expect(
        store.getWorkspace().events.some(
          (event) => event.entityId === created.id && event.meetingId === draftId,
        ),
      ).toBe(true);
    });

    // The current agenda is fixed: composition, order, counter and the mark are stable.
    expect(screen.getByTestId('daily-progress')).toHaveTextContent(progressBefore ?? '');
    expect(parentOrder()).toEqual(orderBefore);
    expect(
      within(screen.getByTestId('daily-analyst-stage')).queryByText('R09 Новая работа'),
    ).toBeNull();
    expect(screen.getByTestId('daily-discuss-TT-125')).toHaveAttribute('aria-pressed', 'true');

    // A changed agreed deadline of an existing task is visible at once without touching the order.
    const tt125Task = store.getWorkspace().tasks.find((task) => task.jiraKey === 'TT-125')!;
    let deadlineOk = false;
    await act(async () => {
      const res = await store.dispatch(
        { type: 'renegotiateDeadline', taskId: tt125Task.id, day: '2026-12-11' },
        { meetingId: draftId },
      );
      deadlineOk = res.ok;
    });
    expect(deadlineOk).toBe(true);
    await waitFor(() =>
      expect(screen.getByTestId('daily-parent-TT-125')).toHaveTextContent('Срок 11.12.2026'),
    );
    expect(parentOrder()).toEqual(orderBefore);

    // Leaving and reopening resumes the same draft with the same fixed agenda.
    view.unmount();
    const resumed = render(<Harness store={store} />);
    await waitFor(() => expect(unfinished(store.getWorkspace())).toHaveLength(1));
    expect(parentOrder()).toEqual(orderBefore);
    expect(screen.getByTestId('daily-progress')).toHaveTextContent(progressBefore ?? '');
    expect(
      within(screen.getByTestId('daily-analyst-stage')).queryByText('R09 Новая работа'),
    ).toBeNull();

    // The new work is available to the next meeting.
    fireEvent.click(screen.getByTestId('daily-finish'));
    await screen.findByTestId('meeting-snapshot');
    await waitFor(() => {
      expect(store.getWorkspace().meetings.find((m) => m.id === draftId)?.finalSnapshotJson).toBeTruthy();
    });
    resumed.unmount();
    render(<Harness store={store} />);
    // The next meeting starts only by the explicit action of the user (F08).
    fireEvent.click(await screen.findByTestId('daily-start-next'));
    await waitFor(() =>
      expect(store.getWorkspace().meetings.filter((m) => !m.endedAt && !m.finalSnapshotJson)).toHaveLength(1),
    );
    expect(
      within(await screen.findByTestId('daily-analyst-stage')).getByText('R09 Новая работа'),
    ).toBeTruthy();
  });

  it('R09 a meeting started with an empty agenda stays empty after creating a task', async () => {
    const ws = makeDemo(42, '2026-12-09');
    ws.tasks = [];
    ws.atomics = [];
    ws.cycles = [];
    ws.composites = [];
    ws.baselinePeriods = [];
    ws.frozenDays = [];
    ws.dependencies = [];
    ws.events = [];
    ws.trashGroups = [];
    ws.notes = [];
    ws.meetings = [];
    ws.agendaItems = [];
    expect(buildAgenda(ws, '2026-12-09', null).count).toBe(0);

    const { store } = wired(ws);
    const view = render(<Harness store={store} />);
    await waitFor(() => expect(unfinished(store.getWorkspace())).toHaveLength(1));
    expect(screen.getByTestId('daily-analyst-stage')).toHaveTextContent(
      'Нет незакрытых составных задач',
    );
    expect(screen.getByTestId('daily-progress')).toHaveTextContent('Этап 1: 0 из 0');

    fireEvent.click(screen.getByTestId('daily-create'));
    await screen.findByTestId('daily-create-dialog');
    fireEvent.change(screen.getByTestId('quick-title'), { target: { value: 'R09 Пустая повестка' } });
    fireEvent.change(screen.getByTestId('quick-template'), {
      target: { value: store.getWorkspace().templates.find((t) => !t.archivedAt)!.id },
    });
    fireEvent.change(screen.getByTestId('quick-deadline'), { target: { value: '2026-12-20' } });
    fireEvent.click(screen.getByTestId('quick-submit'));
    await waitFor(() => {
      expect(store.getWorkspace().tasks.some((task) => task.title === 'R09 Пустая повестка')).toBe(true);
    });

    // The saved empty composition is not replaced by the fresh agenda.
    expect(screen.getByTestId('daily-progress')).toHaveTextContent('Этап 1: 0 из 0');
    expect(
      within(screen.getByTestId('daily-analyst-stage')).queryByText('R09 Пустая повестка'),
    ).toBeNull();

    // The next meeting builds its agenda from the fresh data.
    fireEvent.click(screen.getByTestId('daily-finish'));
    await screen.findByTestId('meeting-snapshot');
    await waitFor(() => {
      const draftId = unfinished(store.getWorkspace())[0]?.id;
      if (draftId) {
        expect(store.getWorkspace().meetings.find((m) => m.id === draftId)?.finalSnapshotJson).toBeTruthy();
      } else {
        expect(store.getWorkspace().meetings.some((m) => m.endedAt)).toBe(true);
      }
    });
    view.unmount();
    render(<Harness store={store} />);
    fireEvent.click(await screen.findByTestId('daily-start-next'));
    await waitFor(() =>
      expect(store.getWorkspace().meetings.filter((m) => !m.endedAt && !m.finalSnapshotJson)).toHaveLength(1),
    );
    expect(
      within(await screen.findByTestId('daily-analyst-stage')).getByText('R09 Пустая повестка'),
    ).toBeTruthy();
  });

  it('R10 crossing local midnight keeps the meeting day of the opened draft', async () => {
    const ws = makeDemo(42, '2026-12-09');
    const parent = ws.tasks.find((t) => t.jiraKey === 'TT-125')!;
    // The agreed deadline is today: it becomes overdue only on the next day.
    const composite = ws.composites.find((c) => c.taskId === parent.id)!;
    composite.deadline = '2026-12-09';
    composite.initialDeadline = '2026-12-09';
    const day = { current: '2026-12-09' };
    const { adapter, store } = wired(ws, { today: () => day.current });
    const view = render(<Harness store={store} />);
    await waitFor(() => expect(unfinished(store.getWorkspace())).toHaveLength(1));
    const draftId = unfinished(store.getWorkspace())[0].id;
    expect(unfinished(store.getWorkspace())[0].date).toBe('2026-12-09');
    expect(screen.getByTestId('daily-date')).toHaveTextContent('09.12.2026');
    expect(screen.getByTestId('daily-analyst-stage')).toHaveTextContent('Дата встречи: 09.12.2026');
    expect(
      screen.getByTestId('daily-parent-TT-125').querySelector('.daily-deadline')?.className,
    ).not.toContain('is-overdue');

    fireEvent.click(screen.getByTestId('daily-discuss-TT-125'));
    await waitFor(() => {
      expect(
        store.getWorkspace().agendaItems.find(
          (item) => item.meetingId === draftId && Boolean(item.discussedAt),
        ),
      ).toBeTruthy();
    });

    // Midnight passes (Yekaterinburg) and the application wakes up on the next day.
    await moveToDay(adapter, store, day, '2026-12-10');
    await waitFor(() => expect(store.getWorkspace().asOfDay).toBe('2026-12-10'));

    // Both stages and the deadline of the opened meeting keep its own day.
    expect(screen.getByTestId('daily-date')).toHaveTextContent('09.12.2026');
    expect(screen.getByTestId('daily-analyst-stage')).toHaveTextContent('Дата встречи: 09.12.2026');
    expect(
      screen.getByTestId('daily-parent-TT-125').querySelector('.daily-deadline')?.className,
    ).not.toContain('is-overdue');
    fireEvent.click(screen.getByTestId('daily-stage-employee'));
    expect(await screen.findByTestId('daily-employee-stage')).toHaveTextContent('Встреча: 09.12.2026');
    expect(screen.getByTestId('daily-stage-employee')).toHaveAttribute('aria-pressed', 'true');

    // The report and the history use the saved day, not ctx.today or the UTC prefix.
    fireEvent.click(screen.getByTestId('daily-finish'));
    await screen.findByTestId('meeting-snapshot');
    await waitFor(() => {
      expect(store.getWorkspace().meetings.find((m) => m.id === draftId)?.finalSnapshotJson).toBeTruthy();
    });
    const first = store.getWorkspace().meetings.find((m) => m.id === draftId)!;
    expect(first.date).toBe('2026-12-09');
    expect((JSON.parse(first.finalSnapshotJson!) as { date: string }).date).toBe('2026-12-09');
    expect(screen.getByTestId('snapshot-markdown')).toHaveTextContent('# Дейли 09.12.2026');
    fireEvent.click(screen.getByTestId('daily-history'));
    expect(screen.getByTestId('meeting-history')).toHaveTextContent('09.12.2026');
    expect(screen.getByTestId('meeting-history')).not.toHaveTextContent('10.12.2026');

    // The next meeting uses the new day and the exact end of the previous one.
    view.unmount();
    render(<Harness store={store} />);
    fireEvent.click(await screen.findByTestId('daily-start-next'));
    await waitFor(() => expect(unfinished(store.getWorkspace())).toHaveLength(1));
    const next = unfinished(store.getWorkspace())[0];
    expect(next.id).not.toBe(draftId);
    expect(next.date).toBe('2026-12-10');
    expect(next.previousEnd).toBe(first.endedAt);
    expect(screen.getByTestId('daily-date')).toHaveTextContent('10.12.2026');
  });

  it('R10 an old draft without a stored day uses the local day of its start', async () => {
    const ws = makeDemo(42, '2026-12-09');
    const startedAt = '2026-12-08T12:00:00.000Z';
    const localDay = localDateString(new Date(startedAt));
    ws.meetings.push({
      id: 'meeting-legacy',
      startedAt,
      endedAt: null,
      previousEnd: null,
      stage: 1,
      cursorId: null,
      notes: '',
      finalSnapshotJson: null,
    });
    ws.asOfDay = '2026-12-10';
    const { store } = wired(ws);
    render(<Harness store={store} />);
    await waitFor(() =>
      expect(store.getWorkspace().meetings.filter((m) => !m.endedAt && !m.finalSnapshotJson)).toHaveLength(1),
    );
    expect(screen.getByTestId('daily-date')).toHaveTextContent(formatDisplayDate(localDay));

    fireEvent.click(screen.getByTestId('daily-history'));
    expect(await screen.findByTestId('meeting-history-meeting-legacy')).toHaveTextContent(
      formatDisplayDate(localDay),
    );
    fireEvent.click(screen.getByTestId('daily-history'));

    fireEvent.click(screen.getByTestId('daily-finish'));
    await screen.findByTestId('meeting-snapshot');
    await waitFor(() => {
      expect(store.getWorkspace().meetings.find((m) => m.id === 'meeting-legacy')?.finalSnapshotJson).toBeTruthy();
    });
    const finished = store.getWorkspace().meetings.find((m) => m.id === 'meeting-legacy')!;
    expect(finished.date).toBe(localDay);
    expect((JSON.parse(finished.finalSnapshotJson!) as { date: string }).date).toBe(localDay);
  });

  it('R11 a finished meeting blocks every mutation with its old id', async () => {
    const { store } = wired();
    render(<Harness store={store} />);
    await waitFor(() => expect(unfinished(store.getWorkspace())).toHaveLength(1));
    const draftId = unfinished(store.getWorkspace())[0].id;
    fireEvent.click(screen.getByTestId('daily-discuss-TT-125'));
    await waitFor(() => {
      expect(
        store.getWorkspace().agendaItems.find(
          (item) => item.meetingId === draftId && Boolean(item.discussedAt),
        ),
      ).toBeTruthy();
    });
    const notes = screen.getByTestId('daily-notes');
    fireEvent.change(notes, { target: { value: 'ОБЩАЯ-ДО-ФИНИША' } });
    fireEvent.blur(notes);
    await waitFor(() =>
      expect(store.getWorkspace().notes.some((n) => n.body === 'ОБЩАЯ-ДО-ФИНИША')).toBe(true),
    );

    fireEvent.click(screen.getByTestId('daily-finish'));
    await screen.findByTestId('meeting-snapshot');
    await waitFor(() => {
      expect(store.getWorkspace().meetings.find((m) => m.id === draftId)?.finalSnapshotJson).toBeTruthy();
    });
    const eventsBefore = store.getWorkspace().events.filter((e) => e.meetingId === draftId).length;
    const meetingBefore = store.getWorkspace().meetings.find((m) => m.id === draftId)!;

    // All mutation controls are locked and no late event belongs to the old meeting.
    expect(screen.getByTestId('daily-notes')).toBeDisabled();
    expect(screen.getByTestId('daily-stage-employee')).toBeDisabled();
    expect(screen.getByTestId('daily-create')).toBeDisabled();
    expect(screen.getByTestId('daily-discuss-TT-125')).toBeDisabled();

    fireEvent.change(notes, { target: { value: 'ПОЗДНЯЯ-ЗАМЕТКА' } });
    fireEvent.blur(notes);
    fireEvent.click(screen.getByTestId('daily-stage-employee'));
    fireEvent.click(screen.getByTestId('daily-discuss-TT-125'));
    fireEvent.click(screen.getByTestId('daily-create'));
    await act(async () => {
      await Promise.resolve();
    });

    const after = store.getWorkspace();
    expect(screen.getByTestId('daily-notes')).toHaveValue('ОБЩАЯ-ДО-ФИНИША');
    expect(screen.queryByTestId('daily-create-dialog')).toBeNull();
    expect(after.meetings.find((m) => m.id === draftId)?.stage).toBe(meetingBefore.stage);
    expect(after.meetings.find((m) => m.id === draftId)?.notes).toBe('ОБЩАЯ-ДО-ФИНИША');
    expect(after.notes.some((n) => n.body.includes('ПОЗДНЯЯ-ЗАМЕТКА'))).toBe(false);
    expect(after.events.filter((e) => e.meetingId === draftId)).toHaveLength(eventsBefore);
    const tt125 = after.tasks.find((task) => task.jiraKey === 'TT-125')!.id;
    expect(
      after.agendaItems.find((item) => item.meetingId === draftId && item.subjectId === tt125)?.discussedAt,
    ).toBeTruthy();
  });

  it('R11 the next meeting starts explicitly and has its own id and previous end', async () => {
    const { store } = wired();
    render(<Harness store={store} />);
    await waitFor(() => expect(unfinished(store.getWorkspace())).toHaveLength(1));
    const firstId = unfinished(store.getWorkspace())[0].id;
    fireEvent.click(screen.getByTestId('daily-finish'));
    await screen.findByTestId('meeting-snapshot');
    await waitFor(() => {
      expect(store.getWorkspace().meetings.find((m) => m.id === firstId)?.finalSnapshotJson).toBeTruthy();
    });
    const first = store.getWorkspace().meetings.find((m) => m.id === firstId)!;
    const oldEvents = store.getWorkspace().events.filter((e) => e.meetingId === firstId).length;

    fireEvent.click(await screen.findByTestId('daily-start-next'));
    await waitFor(() =>
      expect(store.getWorkspace().meetings.filter((m) => !m.endedAt && !m.finalSnapshotJson)).toHaveLength(1),
    );
    const next = unfinished(store.getWorkspace())[0];
    expect(next.id).not.toBe(firstId);
    expect(next.previousEnd).toBe(first.endedAt);
    expect(store.getWorkspace().meetings.find((m) => m.id === firstId)?.finalSnapshotJson).toBe(
      first.finalSnapshotJson,
    );
    expect(screen.queryByTestId('meeting-snapshot')).toBeNull();
    expect(screen.getByTestId('daily-notes')).not.toBeDisabled();
    expect(screen.getByTestId('daily-stage-analyst')).toHaveAttribute('aria-pressed', 'true');

    // New writes belong to the second meeting; the finished one keeps its event list.
    fireEvent.change(screen.getByTestId('daily-notes'), { target: { value: 'НОВАЯ-ВСТРЕЧА' } });
    fireEvent.blur(screen.getByTestId('daily-notes'));
    await waitFor(() => {
      expect(
        store.getWorkspace().notes.some(
          (n) => n.body === 'НОВАЯ-ВСТРЕЧА' && n.meetingId === next.id,
        ),
      ).toBe(true);
    });
    expect(store.getWorkspace().events.filter((e) => e.meetingId === firstId)).toHaveLength(oldEvents);
  });

  it('R11 a failed finish keeps the editable draft and can be retried', async () => {
    let failed = false;
    const { store } = wired(undefined, {
      hooks: {
        failApply: (_call, input) => {
          const finalizes = input.writes.some(
            (write) =>
              write.entity === 'meeting' &&
              Boolean(
                write.data &&
                  typeof (write.data as Record<string, unknown>).finalSnapshotJson === 'string',
              ),
          );
          if (!failed && finalizes) {
            failed = true;
            return { code: 'APPLY_FAILED', message: 'Сбой завершения встречи', retryable: true };
          }
          return null;
        },
      },
    });
    render(<Harness store={store} />);
    await waitFor(() => expect(unfinished(store.getWorkspace())).toHaveLength(1));
    const draftId = unfinished(store.getWorkspace())[0].id;

    fireEvent.click(screen.getByTestId('daily-finish'));
    expect(await screen.findByTestId('daily-error')).toHaveTextContent('Сбой завершения встречи');
    expect(screen.queryByTestId('meeting-snapshot')).toBeNull();
    expect(screen.getByTestId('daily-finish')).not.toBeDisabled();
    expect(unfinished(store.getWorkspace())).toHaveLength(1);
    expect(store.getWorkspace().meetings.find((m) => m.id === draftId)?.finalSnapshotJson).toBeNull();

    // The draft stays editable after the refusal.
    expect(screen.getByTestId('daily-notes')).not.toBeDisabled();
    fireEvent.change(screen.getByTestId('daily-notes'), { target: { value: 'ПОСЛЕ-ОТКАЗА' } });
    fireEvent.blur(screen.getByTestId('daily-notes'));
    await waitFor(() =>
      expect(store.getWorkspace().notes.some((n) => n.body === 'ПОСЛЕ-ОТКАЗА')).toBe(true),
    );

    fireEvent.click(screen.getByTestId('daily-finish'));
    await screen.findByTestId('meeting-snapshot');
    await waitFor(() => {
      expect(store.getWorkspace().meetings.find((m) => m.id === draftId)?.finalSnapshotJson).toBeTruthy();
    });
    expect(store.getWorkspace().notes.some((n) => n.body === 'ПОСЛЕ-ОТКАЗА')).toBe(true);
  });

  it('R11 finishing waits for the notes save and ignores a double click', async () => {
    const { store } = wired(undefined, { hooks: { delay: () => 20 } });
    render(<Harness store={store} />);
    await waitFor(() => expect(unfinished(store.getWorkspace())).toHaveLength(1));
    const draftId = unfinished(store.getWorkspace())[0].id;

    const notes = screen.getByTestId('daily-notes');
    fireEvent.change(notes, { target: { value: 'ПЕРЕД-ФИНИШЕМ' } });
    fireEvent.blur(notes);
    const finish = screen.getByTestId('daily-finish');
    fireEvent.click(finish);
    fireEvent.click(finish);

    await screen.findByTestId('meeting-snapshot');
    await waitFor(() => {
      expect(store.getWorkspace().meetings.find((m) => m.id === draftId)?.finalSnapshotJson).toBeTruthy();
    });
    const finished = store.getWorkspace().meetings.find((m) => m.id === draftId)!;
    expect(finished.notes).toBe('ПЕРЕД-ФИНИШЕМ');
    const snapshot = JSON.parse(finished.finalSnapshotJson!) as {
      comments: Array<{ body: string }>;
    };
    expect(snapshot.comments.some((c) => c.body === 'ПЕРЕД-ФИНИШЕМ')).toBe(true);
    expect(
      store.getWorkspace().notes.filter((n) => n.body === 'ПЕРЕД-ФИНИШЕМ'),
    ).toHaveLength(1);
    expect(
      store.getWorkspace().events.filter(
        (event) => event.meetingId === draftId && event.type === 'finalized',
      ),
    ).toHaveLength(1);
    expect(store.getWorkspace().meetings.filter((m) => m.id === draftId)).toHaveLength(1);
  });

  it('R12 stage 2 writes a personal note to one employee and keeps it out of shared data', async () => {
    const { store } = wired();
    const scrollSpy = vi.fn();
    const originalScroll = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = scrollSpy;
    try {
      render(<Harness store={store} />);
      await waitFor(() => expect(unfinished(store.getWorkspace())).toHaveLength(1));
      const draftId = unfinished(store.getWorkspace())[0].id;

      fireEvent.click(screen.getByTestId('daily-stage-employee'));
      await screen.findByTestId('daily-employee-stage');
      const groupIds = Array.from(
        screen.getByTestId('daily-employee-stage').querySelectorAll('[data-testid^="daily-group-"]'),
      ).map((node) => node.getAttribute('data-testid')!.replace('daily-group-', ''));
      expect(groupIds.length).toBeGreaterThanOrEqual(2);
      const [firstEmployee, secondEmployee] = groupIds;

      fireEvent.click(await screen.findByTestId(`daily-private-note-${firstEmployee}`));
      await screen.findByTestId('daily-private-notes');
      const firstInput = screen.getByTestId('employee-note-input');
      await waitFor(() => expect(firstInput).toHaveFocus());
      expect(scrollSpy).toHaveBeenCalled();
      fireEvent.change(firstInput, { target: { value: 'ЛИЧНАЯ-Р12-ПЕРВЫЙ' } });

      // Switching the recipient never moves the typed text to another employee.
      fireEvent.click(screen.getByTestId(`daily-private-note-${secondEmployee}`));
      await waitFor(() => expect(screen.getByTestId('employee-note-input')).toHaveValue(''));
      fireEvent.click(screen.getByTestId(`daily-private-note-${firstEmployee}`));
      await waitFor(() =>
        expect(screen.getByTestId('employee-note-input')).toHaveValue('ЛИЧНАЯ-Р12-ПЕРВЫЙ'),
      );

      fireEvent.click(screen.getByTestId('employee-note-save'));
      await waitFor(() => {
        const note = store
          .getWorkspace()
          .notes.find((n) => n.body === 'ЛИЧНАЯ-Р12-ПЕРВЫЙ');
        expect(note?.scope).toBe('employee_private');
        expect(note?.subjectId).toBe(firstEmployee);
        expect(note?.meetingId).toBeNull();
      });
      const firstNote = store
        .getWorkspace()
        .notes.find((n) => n.body === 'ЛИЧНАЯ-Р12-ПЕРВЫЙ')!;
      expect(
        store.getWorkspace().events.find(
          (event) => event.entityKind === 'note' && event.entityId === firstNote.id,
        )?.meetingId,
      ).toBeNull();

      fireEvent.click(screen.getByTestId(`daily-private-note-${secondEmployee}`));
      await waitFor(() => expect(screen.getByTestId('employee-note-input')).toHaveValue(''));
      fireEvent.change(screen.getByTestId('employee-note-input'), {
        target: { value: 'ЛИЧНАЯ-Р12-ВТОРОЙ' },
      });
      fireEvent.click(screen.getByTestId('employee-note-save'));
      await waitFor(() => {
        const note = store
          .getWorkspace()
          .notes.find((n) => n.body === 'ЛИЧНАЯ-Р12-ВТОРОЙ');
        expect(note?.scope).toBe('employee_private');
        expect(note?.subjectId).toBe(secondEmployee);
        expect(note?.meetingId).toBeNull();
      });

      // Each employee sees only their own note; the common notes stay clean.
      fireEvent.click(screen.getByTestId(`daily-private-note-${firstEmployee}`));
      await waitFor(() =>
        expect(screen.getByTestId('daily-private-notes')).toHaveTextContent('ЛИЧНАЯ-Р12-ПЕРВЫЙ'),
      );
      expect(screen.getByTestId('daily-private-notes')).not.toHaveTextContent('ЛИЧНАЯ-Р12-ВТОРОЙ');
      expect(screen.getByTestId('daily-notes')).toHaveValue('');
      expect(
        store.getWorkspace().meetings.find((m) => m.id === draftId)?.notes ?? '',
      ).not.toContain('ЛИЧНАЯ-Р12');

      // Closing the note returns focus and scroll to the employee row.
      scrollSpy.mockClear();
      fireEvent.click(screen.getByTestId('daily-private-note-close'));
      await waitFor(() => expect(screen.queryByTestId('daily-private-notes')).toBeNull());
      await waitFor(() =>
        expect(screen.getByTestId(`daily-private-note-${firstEmployee}`)).toHaveFocus(),
      );
      expect(scrollSpy).toHaveBeenCalled();

      // The finished snapshot and the Markdown never include the personal text.
      fireEvent.click(screen.getByTestId('daily-finish'));
      await screen.findByTestId('meeting-snapshot');
      await waitFor(() => {
        expect(store.getWorkspace().meetings.find((m) => m.id === draftId)?.finalSnapshotJson).toBeTruthy();
      });
      const finished = store.getWorkspace().meetings.find((m) => m.id === draftId)!;
      expect(finished.finalSnapshotJson).not.toContain('ЛИЧНАЯ-Р12');
      expect(screen.getByTestId('snapshot-markdown')).not.toHaveTextContent('ЛИЧНАЯ-Р12');
    } finally {
      Element.prototype.scrollIntoView = originalScroll;
    }
  });

  it('R12 a refused personal note keeps the text and can be retried for the same employee', async () => {
    let failed = false;
    const { store } = wired(undefined, {
      hooks: {
        failApply: (_call, input) => {
          const privateNote = input.writes.some((write) => {
            const data = write.data as Record<string, unknown> | undefined;
            return (
              write.entity === 'note' &&
              data?.scope === 'employee_private' &&
              String(data.body ?? '').includes('ОТКАЗ-Р12')
            );
          });
          if (!failed && privateNote) {
            failed = true;
            return { code: 'APPLY_FAILED', message: 'Сбой записи заметки', retryable: true };
          }
          return null;
        },
      },
    });
    render(<Harness store={store} />);
    await waitFor(() => expect(unfinished(store.getWorkspace())).toHaveLength(1));
    fireEvent.click(screen.getByTestId('daily-stage-employee'));
    await screen.findByTestId('daily-employee-stage');
    const employeeId = screen
      .getByTestId('daily-employee-stage')
      .querySelector('[data-testid^="daily-group-"]')!
      .getAttribute('data-testid')!
      .replace('daily-group-', '');

    fireEvent.click(await screen.findByTestId(`daily-private-note-${employeeId}`));
    await screen.findByTestId('daily-private-notes');
    const input = screen.getByTestId('employee-note-input');
    fireEvent.change(input, { target: { value: 'ОТКАЗ-Р12' } });
    fireEvent.click(screen.getByTestId('employee-note-save'));
    expect(await screen.findByTestId('employee-note-error')).toHaveTextContent('Сбой записи заметки');
    expect(screen.getByTestId('employee-note-input')).toHaveValue('ОТКАЗ-Р12');
    expect(store.getWorkspace().notes.some((n) => n.body === 'ОТКАЗ-Р12')).toBe(false);

    fireEvent.click(screen.getByTestId('employee-note-save'));
    await waitFor(() => {
      const note = store.getWorkspace().notes.find((n) => n.body === 'ОТКАЗ-Р12');
      expect(note?.subjectId).toBe(employeeId);
      expect(note?.meetingId).toBeNull();
    });
    expect(screen.queryByTestId('employee-note-error')).toBeNull();
    await waitFor(() => expect(screen.getByTestId('employee-note-input')).toHaveValue(''));
  });
});
