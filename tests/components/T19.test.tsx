import { useCallback, useEffect, useState } from 'react';
import { describe, expect, it, beforeEach } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { makeDemo } from '../../src/dev/demo';
import { createFakeAdapter } from '../../src/dev/fakeAdapter';
import { WorkspaceStore } from '../../src/application/store';
import type { Command } from '../../src/application/contracts';
import { filterBacklogItems, selectBacklogItems } from '../../src/application/selectors';
import { Planner } from '../../src/features/planner/Planner';
import { cloneWs, type Workspace } from '../../src/domain/model';

function Harness({ store, today }: { store: WorkspaceStore; today?: string }) {
  const [ws, setWs] = useState(store.getWorkspace());
  useEffect(() => store.subscribe((next) => setWs(next)), [store]);
  const dispatch = useCallback((command: Command) => store.dispatch(command), [store]);
  const getWorkspace = useCallback(() => store.getWorkspace(), [store]);
  return <Planner ws={ws} today={today ?? ws.asOfDay} dispatch={dispatch} getWorkspace={getWorkspace} />;
}

function wired(initial?: Workspace) {
  const ws0 = initial ?? makeDemo(42, '2026-12-09');
  const adapter = createFakeAdapter(ws0);
  const store = new WorkspaceStore(adapter, ws0);
  return { ws0, adapter, store };
}

function barByKey(container: HTMLElement, key: string, start?: string): HTMLElement {
  const selector = start
    ? `.task-bar[data-task-key="${key}"][data-start="${start}"]`
    : `.task-bar[data-task-key="${key}"]`;
  const el = container.querySelector(selector) as HTMLElement | null;
  if (!el) throw new Error(`bar not found: ${selector}`);
  return el;
}

beforeEach(() => {
  localStorage.clear();
  document.documentElement.removeAttribute('data-theme');
});

describe('T19 planner component', () => {
  it('T19 backlog shows free children under the partially planned parent and hides closed works', () => {
    const { ws0, store } = wired();
    const parent = ws0.tasks.find((t) => t.jiraKey === 'TT-125')!;
    const tt126 = ws0.tasks.find((t) => t.jiraKey === 'TT-126')!;
    const tt127 = ws0.tasks.find((t) => t.jiraKey === 'TT-127')!;
    const tt128 = ws0.tasks.find((t) => t.jiraKey === 'TT-128')!;
    const closed = ws0.tasks.find((t) => t.jiraKey === 'TT-230')!;
    render(<Harness store={store} />);
    expect(screen.getByTestId(`backlog-item-${tt128.id}`)).toBeInTheDocument();
    expect(screen.queryByTestId(`backlog-item-${tt126.id}`)).toBeNull();
    expect(screen.queryByTestId(`backlog-item-${tt127.id}`)).toBeNull();
    expect(screen.queryByTestId(`backlog-item-${closed.id}`)).toBeNull();
    const group = screen.getByTestId(`backlog-group-${parent.id}`);
    expect(within(group).getByText(/TT-125 Интеграция с корпоративной почтой/)).toBeInTheDocument();
    expect(within(group).getAllByRole('button')).toHaveLength(1);
    expect(within(group).getByTestId(`backlog-item-${tt128.id}`)).toBeInTheDocument();
    const standaloneGroup = screen.getByTestId('backlog-group-standalone');
    expect(within(standaloneGroup).getByText('Без подзадач')).toBeInTheDocument();
    expect(screen.getByTestId('backlog').querySelector('.backlog-count')?.textContent).toBe(
      String(selectBacklogItems(ws0).length),
    );
  });

  it('T19 bar tooltip shows parent description and child details on hover and focus', () => {
    const { store } = wired();
    const { container } = render(<Harness store={store} />);
    const tt127 = barByKey(container, 'TT-127');
    expect(tt127.getAttribute('title')).toContain('Описание родителя: Обмен письмами и календарём');
    expect(screen.queryByTestId('bar-tooltip')).toBeNull();
    fireEvent.mouseEnter(tt127);
    const tooltip = screen.getByTestId('bar-tooltip');
    expect(tooltip).toHaveTextContent('TT-127 Реализация SMTP-коннектора');
    expect(tooltip).toHaveTextContent('Родитель: TT-125 Интеграция с корпоративной почтой');
    expect(tooltip).toHaveTextContent('Описание родителя: Обмен письмами и календарём между порталом и почтовым сервером заказчика.');
    expect(tooltip).toHaveTextContent('Тип работы: Разработка');
    expect(tooltip).toHaveTextContent('Статус: В работе');
    expect(tooltip).toHaveTextContent('Оценка: 16 ч');
    expect(tooltip).toHaveTextContent('Период: 09.12.2026–11.12.2026 (3 раб. дн.)');
    fireEvent.mouseLeave(tt127);
    expect(screen.queryByTestId('bar-tooltip')).toBeNull();
    fireEvent.focus(tt127);
    expect(screen.getByTestId('bar-tooltip')).toBeInTheDocument();
    fireEvent.blur(tt127);
    expect(screen.queryByTestId('bar-tooltip')).toBeNull();

    // standalone work tooltip contains its own description
    const tt132 = barByKey(container, 'TT-132');
    fireEvent.mouseEnter(tt132);
    expect(screen.getByTestId('bar-tooltip')).toHaveTextContent('Описание: Два разрывных периода.');
  });

  it('T19 bar colours use status for closed/paused/open and directory work type for active', () => {
    const { store } = wired();
    const { container } = render(<Harness store={store} />);
    const closed = barByKey(container, 'TT-230');
    const paused = barByKey(container, 'TT-133');
    const open = barByKey(container, 'TT-131');
    const active = barByKey(container, 'TT-126');
    const styleText = (el: HTMLElement) => `${el.style.background} ${el.getAttribute('style') ?? ''}`;
    expect(closed.getAttribute('data-status')).toBe('closed');
    expect(styleText(closed)).toContain('--status-closed-bg');
    expect(paused.getAttribute('data-status')).toBe('paused');
    expect(styleText(paused)).toContain('--status-paused-bg');
    expect(open.getAttribute('data-status')).toBe('open');
    expect(styleText(open)).toContain('--status-open-bg');
    expect(active.getAttribute('data-status')).toBe('active');
    expect(styleText(active)).toMatch(/#f59799|245,\s*151,\s*153/i);
  });

  it('T19 closed bar cannot be dragged and the reason is shown', () => {
    const { store } = wired();
    const { container } = render(<Harness store={store} />);
    const closed = barByKey(container, 'TT-230');
    fireEvent.pointerDown(closed, { pointerId: 1, button: 0, pointerType: 'mouse' });
    expect(screen.getByTestId('planner-error')).toHaveTextContent('Закрытую задачу нельзя планировать');
    fireEvent.click(screen.getByTestId('planner-notice-dismiss'));
    expect(screen.queryByTestId('planner-notice')).toBeNull();
  });

  it('T19 today, period and scale controls navigate and persist selected range', () => {
    const { store } = wired();
    const first = render(<Harness store={store} />);
    expect(screen.getByTestId('planner-title')).toHaveTextContent('Ноябрь — декабрь 2026');
    expect(screen.getAllByTestId('day-column')).toHaveLength(61);
    fireEvent.click(screen.getByTestId('btn-next'));
    expect(screen.getByTestId('planner-title')).toHaveTextContent('Декабрь 2026 — январь 2027');
    fireEvent.click(screen.getByTestId('btn-prev'));
    fireEvent.click(screen.getByTestId('btn-prev'));
    expect(screen.getByTestId('planner-title')).toHaveTextContent('Октябрь — ноябрь 2026');
    fireEvent.click(screen.getByTestId('btn-today'));
    expect(screen.getByTestId('planner-title')).toHaveTextContent('Ноябрь — декабрь 2026');
    fireEvent.change(screen.getByTestId('planner-scale'), { target: { value: '1' } });
    expect(screen.getByTestId('planner-title')).toHaveTextContent('Декабрь 2026');
    expect(screen.getAllByTestId('day-column')).toHaveLength(31);
    first.unmount();

    render(<Harness store={store} />);
    expect(screen.getByTestId('planner-title')).toHaveTextContent('Декабрь 2026');
    expect(screen.getByTestId('planner-scale')).toHaveValue('1');
    expect(screen.getAllByTestId('day-column')).toHaveLength(31);
    // «Сегодня» works again after restoring the one-month scale
    fireEvent.click(screen.getByTestId('btn-today'));
    expect(screen.getByTestId('planner-title')).toHaveTextContent('Декабрь 2026');
  });

  it('T19 panel position, size and collapse are switchable and restored after restart', () => {
    const { store } = wired();
    const first = render(<Harness store={store} />);
    const backlog = () => screen.getByTestId('backlog');
    expect(screen.getByTestId('planner-body')).toHaveClass('panel-bottom');
    expect(backlog()).toHaveAttribute('data-panel-position', 'bottom');
    expect(backlog().style.height).toBe('200px');

    fireEvent.click(screen.getByTestId('backlog-position-toggle'));
    expect(screen.getByTestId('planner-body')).toHaveClass('panel-side');
    expect(backlog()).toHaveAttribute('data-panel-position', 'side');
    expect(backlog().style.width).toBe('320px');
    const resizer = screen.getByTestId('panel-resizer');
    expect(resizer).toHaveAttribute('aria-orientation', 'vertical');
    fireEvent.keyDown(resizer, { key: 'ArrowLeft' });
    expect(backlog().style.width).toBe('340px');

    fireEvent.click(screen.getByTestId('backlog-collapse'));
    expect(backlog()).toHaveClass('backlog-collapsed');
    expect(screen.queryByTestId('backlog-scroll')).toBeNull();
    expect(backlog().style.width).toBe('40px');
    first.unmount();

    render(<Harness store={store} />);
    expect(screen.getByTestId('planner-body')).toHaveClass('panel-side');
    expect(backlog()).toHaveClass('backlog-collapsed');
    expect(screen.queryByTestId('backlog-scroll')).toBeNull();
    fireEvent.click(screen.getByTestId('backlog-collapse'));
    expect(backlog().style.width).toBe('340px');

    fireEvent.click(screen.getByTestId('backlog-position-toggle'));
    expect(screen.getByTestId('planner-body')).toHaveClass('panel-bottom');
    const bottomResizer = screen.getByTestId('panel-resizer');
    expect(bottomResizer).toHaveAttribute('aria-orientation', 'horizontal');
    expect(backlog().style.height).toBe('200px');
    fireEvent.keyDown(bottomResizer, { key: 'ArrowUp' });
    expect(backlog().style.height).toBe('220px');
  });

  it('T19 panel search and filters narrow the backlog items', () => {
    const { ws0, store } = wired();
    const tt128 = ws0.tasks.find((t) => t.jiraKey === 'TT-128')!;
    const qa = ws0.workTypes.find((w) => w.name === 'Тестирование')!;
    const sokolova = ws0.employees.find((e) => e.fullName.startsWith('Соколова'))!;
    const { container } = render(<Harness store={store} />);
    fireEvent.click(screen.getByTestId('btn-filters'));
    expect(screen.getByTestId('backlog-filters')).toBeInTheDocument();
    fireEvent.change(screen.getByTestId('backlog-search'), { target: { value: 'Интеграционное' } });
    expect(container.querySelectorAll('.backlog-item')).toHaveLength(1);
    expect(screen.getByTestId(`backlog-item-${tt128.id}`)).toBeInTheDocument();
    fireEvent.change(screen.getByTestId('backlog-search'), { target: { value: '' } });

    fireEvent.change(screen.getByTestId('backlog-filter-worktype'), { target: { value: qa.id } });
    const expectedType = filterBacklogItems(selectBacklogItems(ws0), { workTypeId: qa.id });
    expect(container.querySelectorAll('.backlog-item')).toHaveLength(expectedType.length);
    for (const item of expectedType) {
      expect(screen.getByTestId(`backlog-item-${item.taskId}`)).toBeInTheDocument();
    }
    fireEvent.change(screen.getByTestId('backlog-filter-employee'), { target: { value: sokolova.id } });
    const expectedBoth = filterBacklogItems(selectBacklogItems(ws0), { workTypeId: qa.id, employeeId: sokolova.id });
    expect(container.querySelectorAll('.backlog-item')).toHaveLength(expectedBoth.length);
    expect(screen.getByTestId(`backlog-item-${tt128.id}`)).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('btn-filters'));
    expect(screen.queryByTestId('backlog-filters')).toBeNull();
  });

  it('T19 holidays, weekends, absences, today and the legend are rendered', () => {
    const ws = cloneWs(makeDemo(42, '2026-12-09'));
    ws.calendar.overrides['2026-12-10'] = { day: '2026-12-10', kind: 'holiday', minutes: 0, label: 'День тестирования' };
    ws.calendar.overrides['2026-12-09'] = { day: '2026-12-09', kind: 'holiday', minutes: 0, label: 'Праздник сегодня' };
    const { store } = wired(ws);
    const { container } = render(<Harness store={store} />);
    const holiday = container.querySelector('.date-cell[data-day="2026-12-10"]') as HTMLElement;
    expect(holiday).toHaveClass('day-holiday');
    expect(holiday).toHaveAttribute('title', 'День тестирования');
    const weekend = container.querySelector('.date-cell[data-day="2026-12-12"]') as HTMLElement;
    expect(weekend).toHaveClass('day-weekend');
    // today on a non-working day keeps the day kind and adds the today marker
    const today = container.querySelector('.date-cell[data-day="2026-12-09"]') as HTMLElement;
    expect(today).toHaveClass('day-today');
    expect(today).toHaveClass('day-holiday');
    const employeeDay = (employeeId: string, day: string) =>
      container.querySelector(`.employee-track .day-col[data-employee="${employeeId}"][data-day="${day}"]`) as HTMLElement;
    const siderov = ws.employees.find((e) => e.fullName.startsWith('Сидоров'))!;
    const vacationDay = employeeDay(siderov.id, '2026-12-21');
    expect(vacationDay).toHaveClass('day-absence');
    const todayCol = employeeDay(siderov.id, '2026-12-09');
    expect(todayCol).toHaveClass('day-today');
    expect(todayCol).toHaveClass('day-holiday');
    expect(screen.getByTestId('planner-legend')).toHaveTextContent('Открыта');
    expect(screen.getByTestId('planner-legend')).toHaveTextContent('Закрыта');
    expect(screen.getByTestId('planner-legend')).toHaveTextContent('Отсутствие');
    expect(screen.getByTestId('planner-legend')).toHaveTextContent('Выходной');
    expect(screen.getByTestId('planner-legend')).toHaveTextContent('Праздник');
    expect(screen.getByTestId('planner-legend')).toHaveTextContent('Сегодня, 9 декабря');
  });
});
