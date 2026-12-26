/**
 * F17 — the failure of the first read shows the reason and the retry in every
 * section of the shell.
 */
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { Desktop } from '../../src/app/Desktop';
import { makeDemo } from '../../src/dev/demo';

const readWorkspace = vi.fn();

vi.mock('../../src/platform/tauri', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../src/platform/tauri')>();
  return {
    ...original,
    createTauriAdapter: () => ({
      readWorkspace: () => readWorkspace(),
      applyChanges: async () => ({ ok: true, value: { rev: 1 } }),
      subscribe: () => () => {},
    }),
  };
});

const SECTION_IDS = ['planner', 'register', 'daily', 'team', 'analytics', 'settings'];

describe('F17 the failure of the first read', () => {
  beforeEach(() => {
    localStorage.clear();
    readWorkspace.mockReset();
  });

  it('F17 every section shows the reason and the retry', async () => {
    readWorkspace.mockResolvedValue({
      ok: false,
      error: { code: 'DB_CLOSED', message: 'База данных закрыта на обслуживание', retryable: true },
    });
    render(<Desktop />);
    await waitFor(() => expect(screen.getByTestId('workspace-load-error')).toBeInTheDocument());
    expect(screen.getByTestId('workspace-load-error')).toHaveTextContent(
      'База данных закрыта на обслуживание',
    );
    expect(screen.getByTestId('workspace-retry')).toBeInTheDocument();

    // The route of the shell stays, and every section shows the same screen.
    for (const section of SECTION_IDS) {
      fireEvent.click(screen.getByTestId(`nav-${section}`));
      await waitFor(() =>
        expect(screen.getByTestId('workspace-load-error')).toBeInTheDocument(),
      );
      expect(screen.getByTestId('workspace-retry')).toBeInTheDocument();
    }
  });

  it('F17 the retry repeats the read and opens the chosen section', async () => {
    readWorkspace.mockResolvedValue({
      ok: false,
      error: { code: 'DB_CLOSED', message: 'База данных закрыта', retryable: true },
    });
    render(<Desktop />);
    await waitFor(() => expect(screen.getByTestId('workspace-retry')).toBeInTheDocument());
    fireEvent.click(screen.getByTestId('nav-analytics'));

    readWorkspace.mockResolvedValue({ ok: true, value: makeDemo(42, '2026-12-09') });
    fireEvent.click(screen.getByTestId('workspace-retry'));
    await waitFor(() => expect(readWorkspace).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByTestId('workspace-loading')).not.toBeInTheDocument());
    // The chosen section is open after the successful read (F17).
    expect(screen.getByTestId('nav-analytics')).toHaveAttribute('aria-current', 'page');
  });

  it('F17 a repeated failure keeps the reason on the screen', async () => {
    readWorkspace.mockResolvedValue({
      ok: false,
      error: { code: 'DB_CLOSED', message: 'База данных закрыта', retryable: true },
    });
    render(<Desktop />);
    await waitFor(() => expect(screen.getByTestId('workspace-retry')).toBeInTheDocument());
    fireEvent.click(screen.getByTestId('workspace-retry'));
    await waitFor(() => expect(readWorkspace).toHaveBeenCalledTimes(2));
    expect(screen.getByTestId('workspace-load-error')).toHaveTextContent('База данных закрыта');
  });
});
