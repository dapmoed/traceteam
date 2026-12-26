/**
 * F15: the menus of the filters of the analytics cover each other.
 *
 * The check: only one list of the filters is open at a time, Escape closes it
 * and returns the focus to the initiator, a click outside closes it and does
 * not take the focus away from the place of the click.
 */
import { describe, expect, it } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { Filters } from '../../src/features/analytics/Filters.tsx';
import type { ReportFilter } from '../../src/domain/reportFilter.ts';
import type { Workspace } from '../../src/domain/model.ts';

function makeWorkspace(): Workspace {
  const roles = [
    { id: 'role-dev', name: 'Разработчик', color: null, archivedAt: null },
    { id: 'role-qa', name: 'Тестировщик', color: null, archivedAt: null },
  ];
  const employees = [
    { id: 'emp-1', roleId: 'role-dev', fullName: 'Иванов Илья', color: '#111111', archivedAt: null },
    { id: 'emp-2', roleId: 'role-qa', fullName: 'Сидоров Алексей', color: '#222222', archivedAt: null },
    { id: 'emp-3', roleId: 'role-dev', fullName: 'Петров Сергей', color: '#333333', archivedAt: '2026-12-01T00:00:00Z' },
  ];
  const workTypes = [
    { id: 'wt-dev', name: 'Разработка', color: '#444444', archivedAt: null },
    { id: 'wt-qa', name: 'Тестирование', color: '#555555', archivedAt: null },
  ];
  return { roles, employees, workTypes } as unknown as Workspace;
}

const emptyFilter: ReportFilter = {
  from: '2026-12-07',
  to: '2026-12-13',
  employeeIds: [],
  roleIds: [],
  workTypeIds: [],
  statuses: [],
};

/** The filters are controlled: the parent keeps the state of the selection. */
function ControlledFilters({ onChange }: { onChange?: (filter: ReportFilter) => void }) {
  const [filter, setFilter] = useState<ReportFilter>(emptyFilter);
  return (
    <Filters
      ws={makeWorkspace()}
      filter={filter}
      onChange={(next) => {
        setFilter(next);
        onChange?.(next);
      }}
    />
  );
}

function renderFilters(onChange?: (filter: ReportFilter) => void) {
  render(<ControlledFilters onChange={onChange} />);
}

const openMenus = () =>
  Array.from(document.querySelectorAll('.an-filter-menu')).filter((m) => !m.hasAttribute('hidden'));

const menuOf = (testid: string) =>
  screen.getByTestId(testid).querySelector('.an-filter-menu') as HTMLElement;

describe('F15: the menus of the filters do not cover each other', () => {
  it('F15 at most one list of the filters is open at a time', () => {
    renderFilters();
    const roles = screen.getByTestId('analytics-filter-roles-summary');
    const employees = screen.getByTestId('analytics-filter-employees-summary');

    fireEvent.click(roles);
    expect(roles.getAttribute('aria-expanded')).toBe('true');
    expect(menuOf('analytics-filter-roles').hasAttribute('hidden')).toBe(false);

    fireEvent.click(employees);
    expect(employees.getAttribute('aria-expanded')).toBe('true');
    expect(roles.getAttribute('aria-expanded')).toBe('false');
    expect(menuOf('analytics-filter-roles').hasAttribute('hidden')).toBe(true);
    expect(openMenus()).toHaveLength(1);
  });

  it('F15 the panel of the statuses also closes the open list', () => {
    renderFilters();
    fireEvent.click(screen.getByTestId('analytics-filter-roles-summary'));
    fireEvent.click(screen.getByTestId('analytics-filter-toggle'));
    expect(menuOf('analytics-filter-roles').hasAttribute('hidden')).toBe(true);
    expect(menuOf('analytics-filter-panel').hasAttribute('hidden')).toBe(false);
    expect(openMenus()).toHaveLength(1);
  });

  it('F15 Escape closes the list and returns the focus to the initiator', () => {
    renderFilters();
    const summary = screen.getByTestId('analytics-filter-roles-summary') as HTMLElement;
    fireEvent.click(summary);
    expect(menuOf('analytics-filter-roles').hasAttribute('hidden')).toBe(false);

    fireEvent.keyDown(screen.getByTestId('analytics-filter-roles'), { key: 'Escape' });
    expect(menuOf('analytics-filter-roles').hasAttribute('hidden')).toBe(true);
    expect(document.activeElement).toBe(summary);
  });

  it('F15 a click outside closes the list and keeps the focus at the place of the click', () => {
    renderFilters();
    fireEvent.click(screen.getByTestId('analytics-filter-roles-summary'));
    expect(menuOf('analytics-filter-roles').hasAttribute('hidden')).toBe(false);

    const outside = document.createElement('button');
    outside.textContent = 'Вне';
    document.body.appendChild(outside);
    outside.focus();
    fireEvent.mouseDown(outside);
    expect(menuOf('analytics-filter-roles').hasAttribute('hidden')).toBe(true);
    expect(document.activeElement).toBe(outside);
    outside.remove();
  });

  it('F15 the selection of several values and the reset keep working', () => {
    const calls: ReportFilter[] = [];
    renderFilters((next) => calls.push(next));
    fireEvent.click(screen.getByTestId('analytics-filter-employees-summary'));
    fireEvent.click(screen.getByTestId('analytics-filter-employees-Иванов Илья'));
    expect(calls[0]).toEqual(expect.objectContaining({ employeeIds: ['emp-1'] }));
    expect(menuOf('analytics-filter-employees').hasAttribute('hidden')).toBe(false);

    fireEvent.click(screen.getByTestId('analytics-filter-employees-reset'));
    expect(calls[1]).toEqual(expect.objectContaining({ employeeIds: [] }));
  });
});
