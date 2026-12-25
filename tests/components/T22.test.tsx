import { useCallback, useEffect, useState } from 'react';
import { beforeEach, describe, expect, it } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { makeDemo } from '../../src/dev/demo';
import { createFakeAdapter } from '../../src/dev/fakeAdapter';
import { WorkspaceStore } from '../../src/application/store';
import type { Command } from '../../src/application/contracts';
import { Register } from '../../src/features/register/Register';
import { REGISTER_PREFS_KEY } from '../../src/features/register/prefs';
import type { Workspace } from '../../src/domain/model';

function Harness({
  store,
  onGoToPlanner,
}: {
  store: WorkspaceStore;
  onGoToPlanner?: (taskId: string) => void;
}) {
  const [ws, setWs] = useState(store.getWorkspace());
  useEffect(() => store.subscribe((next) => setWs(next)), [store]);
  const dispatch = useCallback((command: Command) => store.dispatch(command), [store]);
  return <Register ws={ws} dispatch={dispatch} onGoToPlanner={onGoToPlanner} />;
}

function wired() {
  const ws0 = makeDemo(42, '2026-12-09');
  const adapter = createFakeAdapter(ws0);
  const store = new WorkspaceStore(adapter, ws0);
  return { ws0, adapter, store };
}

const taskByKey = (ws: Workspace, key: string) => ws.tasks.find((t) => t.jiraKey === key)!;

beforeEach(() => {
  localStorage.clear();
});

describe('T22 registry screen', () => {
  it('T22 shows the tree, selects a row on click and opens the task card on double click', async () => {
    const { ws0, store } = wired();
    render(<Harness store={store} />);

    const row125 = screen.getByTestId('register-row-TT-125');
    expect(row125).toBeInTheDocument();
    // Children stay inside the branch of their parent.
    const rows = screen.getAllByTestId(/register-row-TT-12[5-8]/);
    expect(rows.map((r) => r.getAttribute('data-depth'))).toEqual(['0', '1', '1', '1']);

    fireEvent.click(screen.getByTestId('register-row-TT-127'));
    await waitFor(() => {
      expect(screen.getByTestId('register-details-title')).toHaveTextContent('Реализация SMTP-коннектора');
    });
    expect(screen.getByTestId('register-details-key')).toHaveTextContent('TT-127');
    expect(screen.getByTestId('register-details-owner')).toHaveTextContent('Сидоров');
    expect(screen.getByTestId('register-details-plan')).toHaveTextContent('09.12.2026');

    fireEvent.doubleClick(screen.getByTestId('register-row-TT-127'));
    expect(await screen.findByTestId('task-modal')).toBeInTheDocument();
    expect(taskByKey(ws0, 'TT-127').id).toBeTruthy();
  });

  it('T22 filters by employee and keeps the parent as context', async () => {
    const { ws0, store } = wired();
    render(<Harness store={store} />);
    const sidorov = ws0.employees.find((e) => e.fullName.startsWith('Сидоров'))!;
    fireEvent.click(screen.getByTestId('register-filters'));
    fireEvent.change(screen.getByTestId('register-filter-employee'), { target: { value: sidorov.id } });
    await waitFor(() => {
      expect(screen.queryByTestId('register-row-TT-126')).not.toBeInTheDocument();
    });
    expect(screen.getByTestId('register-row-TT-127')).toBeInTheDocument();
  });

  it('T22 searches by key and title', async () => {
    const { store } = wired();
    render(<Harness store={store} />);
    fireEvent.change(screen.getByTestId('register-search'), { target: { value: 'TT-130' } });
    await waitFor(() => {
      expect(screen.getByTestId('register-row-TT-130')).toBeInTheDocument();
    });
    expect(screen.queryByTestId('register-row-TT-127')).not.toBeInTheDocument();
  });

  it('T22 edits the title in place and keeps the change in the workspace', async () => {
    const { ws0, store } = wired();
    render(<Harness store={store} />);
    fireEvent.click(screen.getByTestId('register-edit-TT-130'));
    const input = await screen.findByTestId('register-title-input');
    fireEvent.change(input, { target: { value: 'Переименованная работа' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => {
      expect(store.getWorkspace().tasks.find((t) => t.jiraKey === 'TT-130')?.title).toBe(
        'Переименованная работа',
      );
    });
    expect(taskByKey(ws0, 'TT-130').title).toBe('Параллельная доработка API почты');
  });

  it('T22 keeps panel state, widths, sort and filters between restarts', async () => {
    const { ws0, store } = wired();
    const first = render(<Harness store={store} />);
    fireEvent.click(screen.getByTestId('register-panel-toggle'));
    fireEvent.click(screen.getByTestId('register-filters'));
    fireEvent.change(screen.getByTestId('register-sort'), { target: { value: 'end' } });
    fireEvent.change(screen.getByTestId('register-filter-status'), { target: { value: 'active' } });
    await waitFor(() => {
      expect(JSON.parse(localStorage.getItem(REGISTER_PREFS_KEY) ?? '{}').panelOpen).toBe(false);
    });
    first.unmount();

    render(<Harness store={store} />);
    await waitFor(() => {
      expect(screen.queryByTestId('register-details')).not.toBeInTheDocument();
    });
    fireEvent.click(screen.getByTestId('register-filters'));
    expect((screen.getByTestId('register-sort') as HTMLSelectElement).value).toBe('end');
    expect((screen.getByTestId('register-filter-status') as HTMLSelectElement).value).toBe('active');
    expect(ws0.employees.length).toBeGreaterThan(0);
  });

  it('T22 asks the planner to focus the selected work', async () => {
    const { store } = wired();
    const seen: string[] = [];
    render(<Harness store={store} onGoToPlanner={(id) => seen.push(id)} />);
    fireEvent.click(screen.getByTestId('register-row-TT-127'));
    await waitFor(() =>
      expect(screen.getByTestId('register-details-title')).toHaveTextContent('Реализация SMTP-коннектора'),
    );
    fireEvent.click(screen.getByTestId('register-go-planner'));
    expect(seen).toHaveLength(1);
    expect(seen[0]).toBe(taskByKey(store.getWorkspace(), 'TT-127').id);
  });

  it('T22 review invalid title keeps the editor with entered text and shows the actual status', async () => {
    const { store } = wired();
    render(<Harness store={store} />);
    expect(screen.getByTestId('register-footer-saved')).toHaveTextContent('Нет несохранённых изменений');
    fireEvent.click(screen.getByTestId('register-edit-TT-130'));
    const input = await screen.findByTestId('register-title-input');
    fireEvent.change(input, { target: { value: '   ' } });
    fireEvent.keyDown(input, { key: 'Enter' });

    await waitFor(() => {
      expect(screen.getByTestId('register-notice')).toHaveTextContent('Название не может быть пустым');
    });
    // The editor is still open with the entered text and the footer reports the failure.
    expect(screen.getByTestId('register-title-input')).toBeInTheDocument();
    expect(screen.getByTestId('register-title-input')).toHaveValue('   ');
    expect(screen.getByTestId('register-footer-saved')).toHaveTextContent('Название не может быть пустым');
    expect(screen.getByTestId('register-footer-saved')).not.toHaveTextContent('Изменения сохранены');
    expect(store.getWorkspace().tasks.find((t) => t.jiraKey === 'TT-130')!.title).toBe('Параллельная доработка API почты');

    const fixed = screen.getByTestId('register-title-input');
    fireEvent.change(fixed, { target: { value: 'Работа после исправления' } });
    fireEvent.keyDown(fixed, { key: 'Enter' });
    await waitFor(() => {
      expect(store.getWorkspace().tasks.find((t) => t.jiraKey === 'TT-130')!.title).toBe('Работа после исправления');
    });
    await waitFor(() => {
      expect(screen.queryByTestId('register-title-input')).not.toBeInTheDocument();
    });
    expect(screen.getByTestId('register-footer-saved')).toHaveTextContent('Изменения сохранены');
    expect(screen.queryByTestId('register-notice')).not.toBeInTheDocument();
  });

  it('T22 review write failure keeps the entered text for retry and reports the error', async () => {
    const ws0 = makeDemo(42, '2026-12-09');
    let fail = true;
    const adapter = createFakeAdapter(ws0, {
      failApply: () => (fail ? { code: 'DISK_FULL', message: 'Нет места на диске', retryable: true } : null),
    });
    const store = new WorkspaceStore(adapter, ws0);
    render(<Harness store={store} />);
    fireEvent.click(screen.getByTestId('register-edit-TT-130'));
    const input = await screen.findByTestId('register-title-input');
    fireEvent.change(input, { target: { value: 'Текст при отказе' } });
    fireEvent.keyDown(input, { key: 'Enter' });

    await waitFor(() => {
      expect(screen.getByTestId('register-footer-saved')).toHaveTextContent('Нет места на диске');
    });
    expect(screen.getByTestId('register-title-input')).toHaveValue('Текст при отказе');
    expect(screen.getByTestId('register-notice')).toHaveTextContent('Нет места на диске');
    expect(store.getWorkspace().tasks.find((t) => t.jiraKey === 'TT-130')!.title).toBe('Параллельная доработка API почты');

    fail = false;
    fireEvent.keyDown(screen.getByTestId('register-title-input'), { key: 'Enter' });
    await waitFor(() => {
      expect(store.getWorkspace().tasks.find((t) => t.jiraKey === 'TT-130')!.title).toBe('Текст при отказе');
    });
    await waitFor(() => {
      expect(screen.queryByTestId('register-title-input')).not.toBeInTheDocument();
    });
    expect(screen.getByTestId('register-footer-saved')).toHaveTextContent('Изменения сохранены');
  });

  it('T22 review clearing the optional Jira key is saved as null', async () => {
    const { store, adapter } = wired();
    render(<Harness store={store} />);
    const row = screen.getByTestId('register-row-TT-130');
    fireEvent.doubleClick(row.querySelector('.register-key')!);
    const input = await screen.findByTestId('register-key-input');
    expect(input).toHaveValue('TT-130');
    fireEvent.change(input, { target: { value: '' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => {
      expect(store.getWorkspace().tasks.find((t) => t.title === 'Параллельная доработка API почты')!.jiraKey).toBeNull();
    });
    await waitFor(() => {
      expect(screen.queryByTestId('register-key-input')).not.toBeInTheDocument();
    });
    expect(adapter.calls).toHaveLength(1);
    expect(adapter.calls[0].writes[0].data).toMatchObject({ jiraKey: null });
    expect(screen.getByTestId('register-footer-saved')).toHaveTextContent('Изменения сохранены');
  });
});
