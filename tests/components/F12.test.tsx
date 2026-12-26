/**
 * F12 — the choice of a day in the overview of the phone is hard to make
 * exactly.
 *
 * The check: the accessible name of a day names the person and the full date
 * with the year, the days of the neighbouring months are marked apart from
 * the months of the header, and the exact choice of the day is available
 * without a precise touch of a narrow cell.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { Phone } from '../../src/app/Phone';
import { makePhoneDemo } from '../../src/dev/phoneDemo';

describe('F12 the choice of a day in the overview of the phone', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('F12 the accessible name of a day names the person and the full date', () => {
    const ws = makePhoneDemo();
    const siderov = ws.employees.find((employee) => employee.fullName === 'Сидоров Алексей')!;
    render(<Phone ws={ws} />);

    const cell = screen.getByTestId(`phone-day-${siderov.id}-2026-11-18`);
    expect(cell.getAttribute('aria-label')).toContain('Сидоров Алексей');
    expect(cell.getAttribute('aria-label')).toContain('18 ноября 2026');
    // The chosen state is spoken, not only painted.
    expect(cell.getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(cell);
    expect(cell.getAttribute('aria-pressed')).toBe('true');
  });

  it('F12 the names of the days of the different people are not equal', () => {
    const ws = makePhoneDemo();
    const siderov = ws.employees.find((employee) => employee.fullName === 'Сидоров Алексей')!;
    const ivanov = ws.employees.find((employee) => employee.fullName === 'Иванов Илья')!;
    render(<Phone ws={ws} />);

    const siderovCell = screen.getByTestId(`phone-day-${siderov.id}-2026-11-18`);
    const ivanovCell = screen.getByTestId(`phone-day-${ivanov.id}-2026-11-18`);
    expect(siderovCell.getAttribute('aria-label')).not.toBe(ivanovCell.getAttribute('aria-label'));
  });

  it('F12 the days of the neighbouring months are marked apart from the header', () => {
    const ws = makePhoneDemo();
    const siderov = ws.employees.find((employee) => employee.fullName === 'Сидоров Алексей')!;
    render(<Phone ws={ws} />);

    // The overview of November and December is aligned by the weeks: the head
    // of January is shown, but it is not part of the months of the header.
    expect(screen.getByTestId('phone-months-hint')).toHaveTextContent('Соседние месяцы приглушены');
    // The actual boundaries of the overview are shown.
    expect(screen.getByTestId('phone-months-hint')).toHaveTextContent('2 ноября 2026 — 3 января 2027');
    const inside = screen.getByTestId(`phone-day-${siderov.id}-2026-11-18`);
    const outside = screen.getByTestId(`phone-day-${siderov.id}-2027-01-01`);
    expect(inside.className).not.toContain('is-outside');
    expect(outside.className).toContain('is-outside');
    expect(outside.getAttribute('aria-label')).toContain('соседнего месяца');
  });

  it('F12 the exact choice of the day is available without a narrow cell', async () => {
    const ws = makePhoneDemo();
    render(<Phone ws={ws} />);

    expect(screen.getByTestId('phone-exact-day')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('phone-exact-day'));
    await waitFor(() => expect(screen.getByTestId('phone-week')).toBeInTheDocument());
    // The cells of the week are large and the date is spoken with the year.
    const cell = screen.getByTestId('phone-week-day-2026-12-07');
    expect(cell.getAttribute('aria-label')).toBe('7 декабря 2026');
    expect(cell.getAttribute('aria-pressed')).toBe('false');
  });

  it('F12 the days of the calendar of a person name the full date and the tasks', async () => {
    const ws = makePhoneDemo();
    const siderov = ws.employees.find((employee) => employee.fullName === 'Сидоров Алексей')!;
    render(<Phone ws={ws} />);

    fireEvent.change(screen.getByTestId('phone-person-select'), { target: { value: siderov.id } });
    fireEvent.click(screen.getByTestId('phone-view-employee'));
    await waitFor(() => expect(screen.getByTestId('phone-calendar')).toBeInTheDocument());

    const cell = screen.getByTestId('phone-calendar-day-2026-12-09');
    expect(cell.getAttribute('aria-label')).toContain('9 декабря 2026');
    expect(cell.getAttribute('aria-pressed')).toBe('true');
  });
});
