import { describe, expect, it } from 'vitest';
import { useEffect, useState } from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { makeDemo } from '../../src/dev/demo';
import { createFakeAdapter } from '../../src/dev/fakeAdapter';
import { WorkspaceStore } from '../../src/application/store';
import { Jira } from '../../src/features/settings/Jira';

function Harness({ store }: { store: WorkspaceStore }) {
  const [ws, setWs] = useState(store.getWorkspace());
  useEffect(() => store.subscribe((next) => setWs(next)), [store]);
  return <Jira ws={ws} dispatch={store.dispatch.bind(store)} />;
}

function wired() {
  const ws0 = makeDemo(42, '2026-12-09');
  const adapter = createFakeAdapter(ws0);
  const store = new WorkspaceStore(adapter, ws0);
  return { store };
}

describe('T12 Jira settings screen', () => {
  it('T12 saves a normalized base URL with deployment path and previews a rebuilt link', async () => {
    const { store } = wired();
    render(<Harness store={store} />);
    expect(screen.getByTestId('jira-preview')).toHaveTextContent('https://jira.example.org/browse/ABC-125');
    expect(screen.getByTestId('jira-no-api')).toHaveTextContent(/API-запросы.*не выполняются/i);

    fireEvent.change(screen.getByTestId('jira-base-url'), { target: { value: 'https://jira.example.org/jira/' } });
    fireEvent.click(screen.getByTestId('jira-save'));
    await waitFor(() => expect(store.getWorkspace().settings.jiraBaseUrl).toBe('https://jira.example.org/jira'));
    await waitFor(() =>
      expect(screen.getByTestId('jira-preview')).toHaveTextContent('https://jira.example.org/jira/browse/ABC-125'),
    );
    expect(screen.getByTestId('jira-saved')).toHaveTextContent('https://jira.example.org/jira');
  });

  it('T12 rejects unsafe base URLs and keeps the stored value', async () => {
    const { store } = wired();
    render(<Harness store={store} />);
    const before = store.getWorkspace().settings.jiraBaseUrl;
    fireEvent.change(screen.getByTestId('jira-base-url'), { target: { value: 'ftp://jira.example.org' } });
    fireEvent.click(screen.getByTestId('jira-save'));
    await waitFor(() => expect(screen.getByTestId('jira-error')).toHaveTextContent(/http/i));
    expect(store.getWorkspace().settings.jiraBaseUrl).toBe(before);

    fireEvent.change(screen.getByTestId('jira-base-url'), { target: { value: 'https://user:pass@jira.example.org' } });
    fireEvent.click(screen.getByTestId('jira-save'));
    await waitFor(() => expect(screen.getByTestId('jira-error')).toHaveTextContent(/логин или пароль/i));
    expect(store.getWorkspace().settings.jiraBaseUrl).toBe(before);
  });

  it('T12 clearing the base disables links and deferred extensions are not shown as working', async () => {
    const { store } = wired();
    render(<Harness store={store} />);
    fireEvent.change(screen.getByTestId('jira-base-url'), { target: { value: '' } });
    fireEvent.click(screen.getByTestId('jira-save'));
    await waitFor(() => expect(store.getWorkspace().settings.jiraBaseUrl).toBe(''));
    await waitFor(() => expect(screen.getByTestId('jira-empty')).toBeInTheDocument());
    expect(screen.queryByTestId('jira-preview')).toBeNull();
    expect(screen.getByTestId('extension-jira-link')).toBeInTheDocument();
    expect(screen.getByTestId('extension-tempo-sync')).toHaveTextContent(/не зарегистрирован/i);
    expect(screen.getByTestId('extension-jira-sync')).toHaveTextContent(/не выполняются/i);
  });
});
