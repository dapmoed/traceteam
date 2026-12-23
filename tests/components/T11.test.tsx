import { describe, expect, it } from 'vitest';
import { useEffect, useState } from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { makeDemo } from '../../src/dev/demo';
import { createFakeAdapter } from '../../src/dev/fakeAdapter';
import { WorkspaceStore } from '../../src/application/store';
import { Templates } from '../../src/features/settings/Templates';

function Harness({ store }: { store: WorkspaceStore }) {
  const [ws, setWs] = useState(store.getWorkspace());
  useEffect(() => store.subscribe((next) => setWs(next)), [store]);
  return <Templates ws={ws} dispatch={store.dispatch.bind(store)} />;
}

function wired() {
  const ws0 = makeDemo(42, '2026-12-09');
  const adapter = createFakeAdapter(ws0);
  const store = new WorkspaceStore(adapter, ws0);
  return { store };
}

describe('T11 templates settings screen', () => {
  it('T11 templates can be created, edited, rows repeated and edges added without touching tasks', async () => {
    const { store } = wired();
    const tasksBefore = store.getWorkspace().tasks.map((t) => t.id);
    render(<Harness store={store} />);
    expect(screen.queryByTestId('template-item-demo-new')).toBeNull();

    fireEvent.change(screen.getByTestId('new-template-name'), { target: { value: 'Фича' } });
    fireEvent.click(screen.getByTestId('create-template'));
    await waitFor(() => expect(store.getWorkspace().templates.some((t) => t.name === 'Фича')).toBe(true));
    const tpl = store.getWorkspace().templates.find((t) => t.name === 'Фича')!;

    // add two rows
    fireEvent.change(screen.getByTestId('new-row-title'), { target: { value: 'Аналитика' } });
    fireEvent.change(screen.getByTestId('new-row-duration'), { target: { value: '2' } });
    fireEvent.change(screen.getByTestId('new-row-estimate'), { target: { value: '960' } });
    fireEvent.click(screen.getByTestId('add-row'));
    await waitFor(() => expect(store.getWorkspace().templateRows.filter((r) => r.templateId === tpl.id)).toHaveLength(1));

    fireEvent.change(screen.getByTestId('new-row-title'), { target: { value: 'Разработка' } });
    fireEvent.change(screen.getByTestId('new-row-duration'), { target: { value: '4' } });
    fireEvent.click(screen.getByTestId('add-row'));
    await waitFor(() => expect(store.getWorkspace().templateRows.filter((r) => r.templateId === tpl.id)).toHaveLength(2));

    const rows = () => store.getWorkspace().templateRows.filter((r) => r.templateId === tpl.id).sort((a, b) => a.position - b.position);
    const firstRow = rows()[0];

    // repeat a row copies values
    fireEvent.click(screen.getByTestId(`row-repeat-${firstRow.id}`));
    await waitFor(() => expect(rows()).toHaveLength(3));
    const repeated = rows().find((r) => r.title === 'Аналитика' && r.id !== firstRow.id)!;
    expect(repeated).toBeTruthy();
    expect(repeated.durationDays).toBe(2);
    expect(repeated.estimateMin).toBe(960);

    // create an edge between rows, self-edge is rejected
    const nowRows = rows();
    fireEvent.change(screen.getByTestId('edge-pred'), { target: { value: nowRows[0].id } });
    fireEvent.change(screen.getByTestId('edge-succ'), { target: { value: nowRows[1].id } });
    fireEvent.click(screen.getByTestId('add-edge'));
    await waitFor(() => expect(store.getWorkspace().templateEdges.filter((e) => e.templateId === tpl.id)).toHaveLength(1));
    expect(screen.getByTestId(`template-edge-${nowRows[0].id}-${nowRows[1].id}`)).toBeInTheDocument();

    fireEvent.change(screen.getByTestId('edge-pred'), { target: { value: nowRows[0].id } });
    fireEvent.change(screen.getByTestId('edge-succ'), { target: { value: nowRows[0].id } });
    fireEvent.click(screen.getByTestId('add-edge'));
    await waitFor(() => expect(screen.getByTestId('templates-error')).toHaveTextContent(/себя/i));
    expect(store.getWorkspace().templateEdges.filter((e) => e.templateId === tpl.id)).toHaveLength(1);

    // rename template
    fireEvent.blur(screen.getByTestId(`template-name-${tpl.id}`), { target: { value: 'Фича v2' } });
    await waitFor(() => expect(store.getWorkspace().templates.find((t) => t.id === tpl.id)?.name).toBe('Фича v2'));

    // removing a row removes its edge
    fireEvent.click(screen.getByTestId(`row-remove-${nowRows[0].id}`));
    await waitFor(() => expect(store.getWorkspace().templateEdges.filter((e) => e.templateId === tpl.id)).toHaveLength(0));
    expect(rows()).toHaveLength(2);

    // deleting the template keeps existing tasks intact
    fireEvent.click(screen.getByTestId(`template-delete-${tpl.id}`));
    await waitFor(() => expect(store.getWorkspace().templates.find((t) => t.id === tpl.id)?.archivedAt).toBeTruthy());
    expect(store.getWorkspace().tasks.map((t) => t.id)).toEqual(tasksBefore);
    await waitFor(() => expect(screen.queryByTestId(`template-item-${tpl.id}`)).toBeNull());
    expect(store.getWorkspace().templates.every((t) => t.id !== tpl.id || t.archivedAt)).toBe(true);
  });

  it('T11 empty template name and empty row title are rejected', async () => {
    const { store } = wired();
    const initialActive = store.getWorkspace().templates.filter((t) => !t.archivedAt).length;
    render(<Harness store={store} />);
    fireEvent.click(screen.getByTestId('create-template'));
    await waitFor(() => expect(screen.getByTestId('templates-error')).toHaveTextContent(/пустым/i));
    expect(store.getWorkspace().templates.filter((t) => !t.archivedAt)).toHaveLength(initialActive);

    fireEvent.change(screen.getByTestId('new-template-name'), { target: { value: 'Шаблон' } });
    fireEvent.click(screen.getByTestId('create-template'));
    await waitFor(() => expect(store.getWorkspace().templates.some((t) => t.name === 'Шаблон')).toBe(true));
    fireEvent.click(screen.getByTestId('add-row'));
    await waitFor(() => expect(screen.getByTestId('templates-error')).toHaveTextContent(/пустым/i));

    fireEvent.change(screen.getByTestId('new-row-title'), { target: { value: 'Строка' } });
    fireEvent.change(screen.getByTestId('new-row-duration'), { target: { value: 'abc' } });
    fireEvent.click(screen.getByTestId('add-row'));
    await waitFor(() => expect(screen.getByTestId('templates-error')).toHaveTextContent(/целыми/i));
  });
});
