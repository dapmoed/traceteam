/**
 * F08 — the return to the daily does not create the next meeting by itself.
 *
 * The scenario of the review 60393c3: the daily is finished, the user goes to
 * another section and comes back. The next meeting must start only by the
 * explicit action of the user.
 */
import { useCallback, useEffect, useState } from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { makeDemo } from '../../src/dev/demo';
import { createFakeAdapter } from '../../src/dev/fakeAdapter';
import { WorkspaceStore, type DispatchOptions } from '../../src/application/store';
import type { Command } from '../../src/application/contracts';
import { Daily } from '../../src/features/daily/Daily';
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

function wired() {
  const ws0 = makeDemo(42, '2026-12-09');
  const adapter = createFakeAdapter(ws0);
  const store = new WorkspaceStore(adapter, ws0);
  return { ws0, store };
}

const unfinished = (ws: Workspace): StoredMeeting[] =>
  ws.meetings.filter((m) => !m.endedAt && !m.finalSnapshotJson);

describe('F08 the next meeting starts only by the explicit action', () => {
  it('F08 the return to the daily shows the last result and creates no meeting', async () => {
    const { store } = wired();
    const view = render(<Harness store={store} />);
    await waitFor(() => expect(unfinished(store.getWorkspace())).toHaveLength(1));
    const firstId = unfinished(store.getWorkspace())[0].id;

    fireEvent.click(screen.getByTestId('daily-finish'));
    await screen.findByTestId('meeting-snapshot');
    await waitFor(() =>
      expect(store.getWorkspace().meetings.filter((m) => m.endedAt)).toHaveLength(1),
    );

    // The user goes to another section and comes back.
    view.unmount();
    render(<Harness store={store} />);

    expect(await screen.findByTestId('daily-start-next')).toBeInTheDocument();
    expect(unfinished(store.getWorkspace())).toHaveLength(0);
    expect(store.getWorkspace().meetings.filter((m) => m.endedAt)).toHaveLength(1);
    expect(store.getWorkspace().meetings.every((m) => m.id === firstId)).toBe(true);
  });

  it('F08 the explicit start creates one meeting with a new id', async () => {
    const { store } = wired();
    const view = render(<Harness store={store} />);
    await waitFor(() => expect(unfinished(store.getWorkspace())).toHaveLength(1));
    const firstId = unfinished(store.getWorkspace())[0].id;
    fireEvent.click(screen.getByTestId('daily-finish'));
    await screen.findByTestId('meeting-snapshot');
    view.unmount();
    render(<Harness store={store} />);

    const start = await screen.findByTestId('daily-start-next');
    fireEvent.click(start);
    await waitFor(() => expect(unfinished(store.getWorkspace())).toHaveLength(1));
    const secondId = unfinished(store.getWorkspace())[0].id;
    expect(secondId).not.toBe(firstId);
    // The finished meeting is not changed by the next one.
    expect(store.getWorkspace().meetings.filter((m) => m.endedAt)).toHaveLength(1);
  });

  it('F08 a repeated start does not create a second meeting', async () => {
    const { store } = wired();
    const view = render(<Harness store={store} />);
    await waitFor(() => expect(unfinished(store.getWorkspace())).toHaveLength(1));
    fireEvent.click(screen.getByTestId('daily-finish'));
    await screen.findByTestId('meeting-snapshot');
    view.unmount();
    render(<Harness store={store} />);

    const start = await screen.findByTestId('daily-start-next');
    fireEvent.click(start);
    fireEvent.click(start);
    await waitFor(() => expect(unfinished(store.getWorkspace())).toHaveLength(1));
    expect(store.getWorkspace().meetings).toHaveLength(2);
  });
});
