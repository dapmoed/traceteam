/**
 * T27 (review #14, #15, #16): the unfinished daily keeps one draft with its
 * stage, position, discussion marks and last note; finishing is blocked on a
 * repeat and the next meeting gets a new id.
 */
import { useCallback, useEffect, useState } from 'react';
import { beforeEach, describe, expect, it } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { makeDemo } from '../../src/dev/demo';
import { createFakeAdapter } from '../../src/dev/fakeAdapter';
import { WorkspaceStore, type DispatchOptions } from '../../src/application/store';
import type { Command } from '../../src/application/contracts';
import { Daily } from '../../src/features/daily/Daily';
import { buildAgenda } from '../../src/domain/agenda';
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

function wired(initial?: Workspace) {
  const ws0 = initial ?? makeDemo(42, '2026-12-09');
  const adapter = createFakeAdapter(ws0);
  const store = new WorkspaceStore(adapter, ws0);
  return { ws0, adapter, store };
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

    // The next meeting of the same day is a new draft with its own id.
    view.unmount();
    render(<Harness store={store} />);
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
    await waitFor(() => expect(unfinished(store.getWorkspace())).toHaveLength(1));

    fireEvent.click(screen.getByTestId('daily-history'));
    fireEvent.click(await screen.findByTestId('meeting-history-meeting-old'));
    expect(await screen.findByTestId('meeting-snapshot')).toBeInTheDocument();
    expect(screen.getByTestId('snapshot-save')).toBeEnabled();
    expect(screen.getByTestId('snapshot-copy')).toBeEnabled();

    const markdown = screen.getByTestId('snapshot-markdown').textContent;
    const stage2 = screen.getByTestId('snapshot-section-stage2');
    fireEvent.click(stage2);
    expect(screen.getByTestId('snapshot-section-stage2')).not.toBeChecked();
    fireEvent.click(screen.getByTestId('snapshot-section-stage2'));
    expect(screen.getByTestId('snapshot-section-stage2')).toBeChecked();
    expect(screen.getByTestId('snapshot-markdown').textContent).toBe(markdown);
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
    await waitFor(() => expect(unfinished(store.getWorkspace())).toHaveLength(1));
    expect(unfinished(store.getWorkspace())[0].id).not.toBe('meeting-old');
    // The finished meeting is not the unfinished draft.
    expect(store.getWorkspace().meetings).toHaveLength(2);

    fireEvent.click(screen.getByTestId('daily-history'));
    fireEvent.click(await screen.findByTestId('meeting-history-meeting-old'));
    expect(await screen.findByTestId('meeting-snapshot')).toBeInTheDocument();
    expect(screen.getByTestId('snapshot-markdown')).toHaveTextContent('# Дейли 08.12.2026');
  });
});
