import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { makeDemo } from '../../src/dev/demo';
import { Profile } from '../../src/features/team/Profile';

// The profile must not run the full report while notes or absences are open.
const analyticsCalls = vi.hoisted(() => ({ count: 0 }));

vi.mock('../../src/application/analytics', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/application/analytics')>();
  return {
    ...actual,
    analyticsView: (...args: Parameters<typeof actual.analyticsView>) => {
      analyticsCalls.count += 1;
      return actual.analyticsView(...args);
    },
  };
});

describe('E1 profile analytics on demand', () => {
  beforeEach(() => {
    analyticsCalls.count = 0;
  });

  it('E1 calculates the profile analytics only when its tab is open', () => {
    const ws = makeDemo(42, '2026-12-09');
    const first = ws.employees[0];
    const second = ws.employees[1];
    const range = { start: '2026-12-07', end: '2026-12-13' };

    const { rerender } = render(
      <Profile ws={ws} employeeId={first.id} range={range} />,
    );
    expect(screen.getByTestId('profile-overview')).toBeInTheDocument();
    expect(analyticsCalls.count).toBe(0);

    fireEvent.click(screen.getByTestId('profile-tab-notes'));
    expect(screen.getByTestId('profile-notes-tab')).toBeInTheDocument();
    expect(analyticsCalls.count).toBe(0);

    // Switching the employee with the notes tab open does not calculate the analytics.
    rerender(<Profile ws={ws} employeeId={second.id} range={range} />);
    expect(screen.getByTestId('profile-notes-tab')).toBeInTheDocument();
    expect(analyticsCalls.count).toBe(0);

    fireEvent.click(screen.getByTestId('profile-tab-analytics'));
    expect(screen.getByTestId('profile-analytics-tab')).toBeInTheDocument();
    expect(analyticsCalls.count).toBe(1);

    // Returning to notes and switching the employee again keeps the calculation off.
    fireEvent.click(screen.getByTestId('profile-tab-notes'));
    rerender(<Profile ws={ws} employeeId={first.id} range={range} />);
    expect(analyticsCalls.count).toBe(1);
  });
});
