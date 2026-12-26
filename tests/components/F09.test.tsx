/**
 * F09, F10 — the phone: the week opens on the selected day and the person is
 * chosen in every mode.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { Phone } from '../../src/app/Phone';
import { makePhoneDemo } from '../../src/dev/phoneDemo';

const TODAY = '2026-12-09';

describe('F09 the week opens on the selected day', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('F09 the week after the choice of a day shows the week of that day', async () => {
    const ws = makePhoneDemo();
    const siderov = ws.employees.find((employee) => employee.fullName === 'Сидоров Алексей')!;
    render(<Phone ws={ws} />);

    // The person and a day of November are chosen in the overview.
    fireEvent.click(screen.getByTestId(`phone-employee-${siderov.id}`));
    fireEvent.click(screen.getByTestId(`phone-day-${siderov.id}-2026-11-18`));
    await waitFor(() => expect(screen.getByTestId('phone-selected')).toHaveTextContent('18 ноября'));

    // The week opens on the chosen day and not on another one (F09).
    fireEvent.click(screen.getByTestId('phone-view-week'));
    await waitFor(() => expect(screen.getByTestId('phone-week')).toBeInTheDocument());
    expect(screen.getByTestId('phone-period-label')).toHaveTextContent('16–22 ноября 2026');
    expect(screen.getByTestId('phone-selected')).toHaveTextContent('18 ноября');
  });

  it('F09 the shift of the period changes only the anchor', async () => {
    const ws = makePhoneDemo();
    const siderov = ws.employees.find((employee) => employee.fullName === 'Сидоров Алексей')!;
    render(<Phone ws={ws} />);
    fireEvent.click(screen.getByTestId(`phone-employee-${siderov.id}`));
    fireEvent.click(screen.getByTestId(`phone-day-${siderov.id}-${TODAY}`));
    fireEvent.click(screen.getByTestId('phone-view-week'));
    await waitFor(() => expect(screen.getByTestId('phone-week')).toBeInTheDocument());

    fireEvent.click(screen.getByTestId('phone-period-next'));
    await waitFor(() =>
      expect(screen.getByTestId('phone-period-label')).toHaveTextContent('14–20 декабря 2026'),
    );
    // The chosen day does not change with the period.
    expect(screen.getByTestId('phone-selected')).toHaveTextContent('9 декабря');
  });
});

describe('F10 the person is chosen in every mode', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('F10 the person can be chosen in the week and in the calendar', async () => {
    const ws = makePhoneDemo();
    const siderov = ws.employees.find((employee) => employee.fullName === 'Сидоров Алексей')!;
    const ivanov = ws.employees.find((employee) => employee.fullName === 'Иванов Илья')!;
    render(<Phone ws={ws} />);

    fireEvent.click(screen.getByTestId('phone-view-week'));
    await waitFor(() => expect(screen.getByTestId('phone-week')).toBeInTheDocument());
    fireEvent.change(screen.getByTestId('phone-person-select'), {
      target: { value: siderov.id },
    });
    await waitFor(() => expect(screen.getByTestId('phone-selected')).toHaveTextContent('Сидоров'));

    fireEvent.click(screen.getByTestId('phone-view-employee'));
    await waitFor(() => expect(screen.getByTestId('phone-calendar')).toBeInTheDocument());
    fireEvent.change(screen.getByTestId('phone-person-select'), {
      target: { value: ivanov.id },
    });
    await waitFor(() => expect(screen.getByTestId('phone-selected')).toHaveTextContent('Иванов'));
    // The day and the period stay.
    expect(screen.getByTestId('phone-selected')).toHaveTextContent('декабря');
  });

  it('F10 the saved person that disappeared is dropped', async () => {
    const ws = makePhoneDemo();
    const siderov = ws.employees.find((employee) => employee.fullName === 'Сидоров Алексей')!;
    const { rerender } = render(<Phone ws={ws} />);
    fireEvent.change(screen.getByTestId('phone-person-select'), {
      target: { value: siderov.id },
    });
    await waitFor(() => expect(screen.getByTestId('phone-selected')).toHaveTextContent('Сидоров'));

    // The person is not in the new snapshot any more.
    const without = { ...ws, employees: ws.employees.filter((e) => e.id !== siderov.id) };
    rerender(<Phone ws={without} />);
    await waitFor(() =>
      expect(screen.getByTestId('phone-selected')).toHaveTextContent('Выберите сотрудника'),
    );
  });
});
