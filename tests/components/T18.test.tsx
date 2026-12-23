import { describe, expect, it } from 'vitest';
import { useEffect, useState } from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { makeDemo } from '../../src/dev/demo';
import { createFakeAdapter } from '../../src/dev/fakeAdapter';
import { WorkspaceStore } from '../../src/application/store';
import { Dependencies } from '../../src/features/task/Dependencies';

function Harness({ store, taskId, readOnly }: { store: WorkspaceStore; taskId: string; readOnly?: boolean }) {
  const [ws, setWs] = useState(store.getWorkspace());
  useEffect(() => store.subscribe((next) => setWs(next)), [store]);
  return <Dependencies ws={ws} taskId={taskId} dispatch={store.dispatch.bind(store)} readOnly={readOnly} />;
}

function wired() {
  const ws0 = makeDemo(42, '2026-12-09');
  const byKey = (key: string) => ws0.tasks.find((t) => t.jiraKey === key)!;
  const adapter = createFakeAdapter(ws0);
  const store = new WorkspaceStore(adapter, ws0);
  return { ws0, byKey, adapter, store };
}

describe('T18 dependencies component', () => {
  it('T18 dependencies tab lists incoming and outgoing links and their warnings', () => {
    const { byKey, store } = wired();
    const tt126 = byKey('TT-126');
    const tt127 = byKey('TT-127');
    const tt128 = byKey('TT-128');

    const { unmount } = render(<Harness store={store} taskId={tt127.id} />);
    const incoming = screen.getByTestId('dependencies-incoming');
    const outgoing = screen.getByTestId('dependencies-outgoing');
    expect(incoming).toHaveTextContent('TT-126');
    expect(outgoing).toHaveTextContent('TT-128');
    // TT-127 → TT-128: successor has no plan → warning with «Нет плана»
    expect(screen.getByTestId('dependencies-warnings')).toHaveTextContent(/Нет плана/);
    expect(screen.getByTestId('dependency-warning-FS_UNDEFINED')).toBeInTheDocument();
    expect(screen.queryByTestId('dependency-warning-DEADLINE_RISK')).toBeNull();
    unmount();

    // TT-126 → TT-127 is clean: no warnings block
    render(<Harness store={store} taskId={tt126.id} />);
    expect(screen.queryByTestId('dependencies-warnings')).toBeNull();
    expect(screen.getByTestId('dependencies-outgoing')).toHaveTextContent('TT-127');
    expect(screen.getByTestId('dependencies-incoming')).toHaveTextContent('Нет предшественников');
    // a link can be removed from the list
    const edge = store.getWorkspace().dependencies.find((d) => d.predecessorId === tt126.id && d.successorId === tt127.id)!;
    expect(screen.getByTestId(`dependency-remove-${edge.id}`)).toBeInTheDocument();
    expect(tt128.id).toBeTruthy();
  });

  it('T18 dependency can be added and removed through the tab', async () => {
    const { byKey, store } = wired();
    const tt126 = byKey('TT-126');
    const tt128 = byKey('TT-128');
    render(<Harness store={store} taskId={tt128.id} />);
    // initial: TT-127 → TT-128, undefined plan warning
    expect(screen.getByTestId(`dependency-in-${byKey('TT-127').id}`)).toBeInTheDocument();
    expect(screen.getByTestId('dependencies-warnings')).toHaveTextContent(/Нет плана/);

    // add TT-126 as another predecessor
    fireEvent.change(screen.getByTestId('dependency-add-predecessor-select'), { target: { value: tt126.id } });
    fireEvent.click(screen.getByTestId('dependency-add-predecessor'));
    await waitFor(() =>
      expect(
        store.getWorkspace().dependencies.some((d) => d.predecessorId === tt126.id && d.successorId === tt128.id),
      ).toBe(true),
    );
    await waitFor(() => expect(screen.getByTestId(`dependency-in-${tt126.id}`)).toBeInTheDocument());
    const added = store.getWorkspace().dependencies.find((d) => d.predecessorId === tt126.id && d.successorId === tt128.id)!;

    // remove the added link
    fireEvent.click(screen.getByTestId(`dependency-remove-${added.id}`));
    await waitFor(() =>
      expect(
        store.getWorkspace().dependencies.some((d) => d.predecessorId === tt126.id && d.successorId === tt128.id),
      ).toBe(false),
    );
    await waitFor(() => expect(screen.queryByTestId(`dependency-in-${tt126.id}`)).toBeNull());
    // the original link stays
    expect(screen.getByTestId(`dependency-in-${byKey('TT-127').id}`)).toBeInTheDocument();
  });

  it('T18 forbidden cycle shows the reason and leaves the graph unchanged', async () => {
    const { byKey, store } = wired();
    const tt126 = byKey('TT-126');
    const tt128 = byKey('TT-128');
    const depsBefore = JSON.stringify(store.getWorkspace().dependencies);
    render(<Harness store={store} taskId={tt126.id} />);
    // TT-128 → TT-126 would close the cycle TT-126 → TT-127 → TT-128
    fireEvent.change(screen.getByTestId('dependency-add-predecessor-select'), { target: { value: tt128.id } });
    fireEvent.click(screen.getByTestId('dependency-add-predecessor'));
    await waitFor(() => expect(screen.getByTestId('dependencies-error')).toHaveTextContent(/цикл/i));
    expect(JSON.stringify(store.getWorkspace().dependencies)).toBe(depsBefore);
    expect(screen.queryByTestId(`dependency-in-${tt128.id}`)).toBeNull();
  });

  it('T18 read-only mode shows links and warnings without editing controls', () => {
    const { byKey, store } = wired();
    const tt127 = byKey('TT-127');
    render(<Harness store={store} taskId={tt127.id} readOnly />);
    expect(screen.getByTestId('dependencies-incoming')).toHaveTextContent('TT-126');
    expect(screen.getByTestId('dependencies-outgoing')).toHaveTextContent('TT-128');
    expect(screen.getByTestId('dependencies-warnings')).toHaveTextContent(/Нет плана/);
    expect(screen.queryByTestId('dependency-add-predecessor')).toBeNull();
    expect(screen.queryByTestId('dependency-add-successor')).toBeNull();
    expect(screen.queryByTestId('dependency-add-predecessor-select')).toBeNull();
    expect(screen.queryByTestId('dependency-add-successor-select')).toBeNull();
    expect(screen.queryAllByTestId(/^dependency-remove-/)).toHaveLength(0);
  });
});
