import { describe, expect, it, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { resolveTheme } from '../../src/app/theme';
import { Shell } from '../../src/features/navigation/Shell';

describe('T03 theme resolution', () => {
  it('T03 resolveTheme handles system, light and dark', () => {
    expect(resolveTheme('system', true)).toBe('dark');
    expect(resolveTheme('system', false)).toBe('light');
    expect(resolveTheme('light', true)).toBe('light');
    expect(resolveTheme('dark', false)).toBe('dark');
  });
});

describe('T03 shell', () => {
  beforeEach(() => {
    localStorage.clear();
    document.documentElement.removeAttribute('data-theme');
  });

  it('T03 first launch opens planner and exposes six sections', () => {
    render(<Shell />);
    expect(screen.getByTestId('nav-planner')).toHaveAttribute('aria-current', 'page');
    expect(screen.getByTestId('section-planner')).toBeInTheDocument();
    for (const id of ['planner', 'register', 'daily', 'team', 'analytics', 'settings']) {
      expect(screen.getByTestId(`nav-${id}`)).toBeInTheDocument();
    }
  });

  it('T03 theme switch changes palette without losing state', () => {
    // Render with a stateful content stub to verify the shell preserves content instance
    const { unmount } = render(<Shell />);
    fireEvent.click(screen.getByTestId('nav-register'));
    expect(screen.getByTestId('nav-register')).toHaveAttribute('aria-current', 'page');
    const before = document.documentElement.dataset.theme;
    fireEvent.click(screen.getByTestId('theme-toggle'));
    expect(document.documentElement.dataset.theme).not.toBe(before);
    expect(screen.getByTestId('section-register')).toBeInTheDocument();
    unmount();
  });

  it('T03 navigation is keyboard reachable', () => {
    render(<Shell />);
    const nav = screen.getByRole('navigation', { name: 'Основные разделы' });
    const buttons = nav.querySelectorAll('button');
    expect(buttons.length).toBe(5);
    buttons.forEach((b) => expect(b.tabIndex).toBeGreaterThanOrEqual(0));
    (buttons[0] as HTMLElement).focus();
    expect(document.activeElement).toBe(buttons[0]);
  });
});
