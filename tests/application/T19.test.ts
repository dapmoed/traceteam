import { describe, expect, it } from 'vitest';
import { makeDemo } from '../../src/dev/demo';
import { createFakeAdapter } from '../../src/dev/fakeAdapter';
import { WorkspaceStore } from '../../src/application/store';
import {
  filterBacklogItems,
  groupBacklogItems,
  selectBacklogItems,
  selectPlannerBars,
  selectPlannerData,
  selectPlannerUtilization,
  selectPlannerWarnings,
} from '../../src/application/selectors';
import {
  applyDragToCell,
  applyDragToPanel,
  beginDrag,
  cancelDrag,
  commandForDrag,
  committedCycle,
} from '../../src/features/planner/gestures';
import { barLabel, barTooltip, statusColorVars, displayKey } from '../../src/features/planner/TaskBar';
import { effectiveCalendar } from '../../src/domain/calendar';
import { utilization } from '../../src/domain/allocation';
import type { Atomic, Task, WorkType, Workspace } from '../../src/domain/model';

function setup() {
  const ws0 = makeDemo(42, '2026-12-09');
  const byKey = (ws: Workspace, key: string): Task => ws.tasks.find((t) => t.jiraKey === key)!;
  const emp = (ws: Workspace, prefix: string) => ws.employees.find((e) => e.fullName.startsWith(prefix))!;
  const adapter = createFakeAdapter(ws0);
  const store = new WorkspaceStore(adapter, ws0);
  return { ws0, byKey, emp, adapter, store };
}

describe('T19 planner selectors', () => {
  it('T19 planner data and bars are cached per workspace snapshot', () => {
    const { ws0, byKey } = setup();
    const d1 = selectPlannerData(ws0);
    const d2 = selectPlannerData(ws0);
    expect(d1).toBe(d2);
    expect(d1.employees).toHaveLength(10);
    expect(d1.calendar.absences).toHaveLength(2);
    expect(selectPlannerBars(ws0)).toBe(d1.bars);
    const tt127 = byKey(ws0, 'TT-127');
    const cycle127 = d1.currentCycleByTask.get(tt127.id)!;
    expect(cycle127.id).toBe(d1.atomicById.get(tt127.id)!.latestCycleId);
    expect(d1.bars.filter((b) => b.taskId === tt127.id).map((b) => [b.period.start, b.period.end])).toEqual([
      ['2026-12-09', '2026-12-11'],
    ]);
    // closed current cycles stay on the calendar as history
    const closed = byKey(ws0, 'TT-230');
    expect(d1.atomicById.get(closed.id)!.status).toBe('closed');
    expect(d1.bars.some((b) => b.taskId === closed.id)).toBe(true);
    // a new immutable workspace snapshot gets a fresh cache entry
    const next: Workspace = { ...ws0, rev: ws0.rev + 1 };
    expect(selectPlannerData(next)).not.toBe(d1);
    expect(d1.employees.map((e) => e.fullName)).toContain('Иванов Илья');
  });

  it('T19 partially planned parent shows only free children and closed works are never in the panel', () => {
    const { ws0, byKey, emp } = setup();
    const parent = byKey(ws0, 'TT-125');
    const tt126 = byKey(ws0, 'TT-126');
    const tt127 = byKey(ws0, 'TT-127');
    const tt128 = byKey(ws0, 'TT-128');
    const closed = byKey(ws0, 'TT-230');
    const items = selectBacklogItems(ws0);
    const ids = items.map((i) => i.taskId);
    expect(ids).toContain(tt128.id);
    expect(ids).not.toContain(tt126.id);
    expect(ids).not.toContain(tt127.id);
    expect(ids).not.toContain(closed.id);
    expect(new Set(ids).size).toBe(ids.length);

    const groups = groupBacklogItems(ws0, items);
    const parentGroup = groups.find((g) => g.parentId === parent.id)!;
    expect(parentGroup.label).toBe('TT-125 Интеграция с корпоративной почтой');
    expect(parentGroup.items.map((i) => i.taskId)).toEqual([tt128.id]);
    expect(parentGroup.items[0].parentKey).toBe('TT-125');
    const standalone = groups.find((g) => g.parentId === null)!;
    expect(standalone.label).toBe('Без подзадач');
    expect(groups[groups.length - 1]).toBe(standalone);

    // search and filters of the panel
    expect(filterBacklogItems(items, { query: 'Интеграционное' }).map((i) => i.taskId)).toEqual([tt128.id]);
    expect(filterBacklogItems(items, { query: 'TT-127' })).toHaveLength(0);
    const sokolova = emp(ws0, 'Соколова');
    const byEmployee = filterBacklogItems(items, { employeeId: sokolova.id });
    expect(byEmployee.some((i) => i.taskId === tt128.id)).toBe(true);
    expect(byEmployee.every((i) => i.employeeId === sokolova.id)).toBe(true);
    const qa = ws0.workTypes.find((w) => w.name === 'Тестирование')!;
    const byType = filterBacklogItems(items, { workTypeId: qa.id });
    expect(byType.some((i) => i.taskId === tt128.id)).toBe(true);
    expect(byType.every((i) => i.workTypeId === qa.id)).toBe(true);
  });

  it('T19 placing the last free child removes the parent group and unplanning returns exactly one entry', async () => {
    const { ws0, byKey, emp, store } = setup();
    const parent = byKey(ws0, 'TT-125');
    const tt128 = byKey(ws0, 'TT-128');
    const sokolova = emp(ws0, 'Соколова');

    const placed = await store.dispatch({
      type: 'placeCycle',
      taskId: tt128.id,
      employeeId: sokolova.id,
      start: '2026-12-14',
    });
    expect(placed.ok).toBe(true);
    const ws1 = store.getWorkspace();
    expect(selectBacklogItems(ws1).some((i) => i.taskId === tt128.id)).toBe(false);
    expect(groupBacklogItems(ws1, selectBacklogItems(ws1)).some((g) => g.parentId === parent.id)).toBe(false);
    const bars = selectPlannerBars(ws1).filter((b) => b.taskId === tt128.id);
    expect(bars).toHaveLength(1);
    expect(bars[0].employeeId).toBe(sokolova.id);
    expect([bars[0].period.start, bars[0].period.end, bars[0].period.workDays]).toEqual(['2026-12-14', '2026-12-14', 1]);
    // no duplicate bars or backlog rows after the command reload
    expect(selectPlannerBars(ws1).filter((b) => b.taskId === tt128.id)).toHaveLength(1);
    expect(selectBacklogItems(ws1).filter((i) => i.taskId === tt128.id)).toHaveLength(0);

    const unplanned = await store.dispatch({ type: 'unplanTask', taskId: tt128.id });
    expect(unplanned.ok).toBe(true);
    const ws2 = store.getWorkspace();
    const returned = selectBacklogItems(ws2).filter((i) => i.taskId === tt128.id);
    expect(returned).toHaveLength(1);
    const groupAfter = groupBacklogItems(ws2, selectBacklogItems(ws2)).find((g) => g.parentId === parent.id)!;
    expect(groupAfter.items.map((i) => i.taskId)).toEqual([tt128.id]);
    expect(selectPlannerBars(ws2).some((b) => b.taskId === tt128.id)).toBe(false);
    // closing TT-128 afterwards keeps it out of the panel too
    const closed = await store.dispatch({ type: 'changeStatus', taskId: tt128.id, to: 'closed' });
    expect(closed.ok).toBe(true);
    expect(selectBacklogItems(store.getWorkspace() as Workspace).some((i) => i.taskId === tt128.id)).toBe(false);
  });

  it('T19 one command per drop for placement, move, resize, panel return and cancel', () => {
    const { ws0, byKey, emp } = setup();
    const cal = effectiveCalendar(ws0);
    const tt128 = byKey(ws0, 'TT-128');
    const tt134 = byKey(ws0, 'TT-134');
    const tt131 = byKey(ws0, 'TT-131');
    const data = selectPlannerData(ws0);
    const smirnov = emp(ws0, 'Смирнов');
    const orlova = emp(ws0, 'Орлова');
    const siderov = emp(ws0, 'Сидоров');

    // backlog item dropped onto the grid → placeCycle with the directory standard day length
    const cycle128 = data.currentCycleByTask.get(tt128.id)!;
    let place = beginDrag({ kind: 'move', taskId: tt128.id, cycleId: cycle128.id, periodId: null, cell: null, cycle: cycle128, source: 'backlog' });
    place = applyDragToCell(place, { employeeId: smirnov.id, day: '2026-12-14' }, cal, ws0.settings.standardWorkdayMinutes);
    expect(place.preview.periods.map((p) => [p.start, p.end])).toEqual([['2026-12-14', '2026-12-14']]);
    expect(commandForDrag(place)).toEqual({ type: 'placeCycle', taskId: tt128.id, employeeId: smirnov.id, start: '2026-12-14' });
    // placed on a weekend: nearest next working day is shown in the preview
    const weekend = applyDragToCell(
      beginDrag({ kind: 'move', taskId: tt128.id, cycleId: cycle128.id, periodId: null, cell: null, cycle: cycle128, source: 'backlog' }),
      { employeeId: smirnov.id, day: '2026-12-12' },
      cal,
      ws0.settings.standardWorkdayMinutes,
    );
    expect(weekend.preview.periods[0].start).toBe('2026-12-14');
    expect(committedCycle(weekend)).not.toBeNull();
    // C5.1 uses the provided standard day minutes
    const longEstimate = { ...cycle128, estimateMin: 960 };
    const withStandard = applyDragToCell(
      beginDrag({ kind: 'move', taskId: tt128.id, cycleId: cycle128.id, periodId: null, cell: null, cycle: longEstimate, source: 'backlog' }),
      { employeeId: smirnov.id, day: '2026-12-14' },
      cal,
      480,
    );
    expect(withStandard.preview.periods[0].end).toBe('2026-12-15');
    const withShortStandard = applyDragToCell(
      beginDrag({ kind: 'move', taskId: tt128.id, cycleId: cycle128.id, periodId: null, cell: null, cycle: longEstimate, source: 'backlog' }),
      { employeeId: smirnov.id, day: '2026-12-14' },
      cal,
      240,
    );
    expect(withShortStandard.preview.periods[0].end).toBe('2026-12-17');

    // moving the second part shifts every period with its working gap
    const cycle134 = data.currentCycleByTask.get(tt134.id)!;
    let moveSession = beginDrag({
      kind: 'move',
      taskId: tt134.id,
      cycleId: cycle134.id,
      periodId: cycle134.periods[1].id,
      grabbedDay: '2026-12-09',
      cell: { employeeId: orlova.id, day: '2026-12-09' },
      cycle: cycle134,
    });
    moveSession = applyDragToCell(moveSession, { employeeId: orlova.id, day: '2026-12-10' }, cal);
    expect(commandForDrag(moveSession)).toEqual({
      type: 'moveCycle',
      taskId: tt134.id,
      grabbedDay: '2026-12-09',
      targetDay: '2026-12-10',
      targetEmployeeId: orlova.id,
    });

    // resize changes only the selected edge
    let resizeSession = beginDrag({
      kind: 'end',
      taskId: tt134.id,
      cycleId: cycle134.id,
      periodId: cycle134.periods[0].id,
      grabbedDay: '2026-12-07',
      cell: { employeeId: orlova.id, day: '2026-12-07' },
      cycle: cycle134,
    });
    resizeSession = applyDragToCell(resizeSession, { employeeId: orlova.id, day: '2026-12-08' }, cal);
    expect(commandForDrag(resizeSession)).toEqual({
      type: 'resizePeriod',
      taskId: tt134.id,
      periodId: cycle134.periods[0].id,
      edge: 'end',
      day: '2026-12-08',
    });

    // dropping a bar onto «Без плана» unplans the current cycle
    const cycle131 = data.currentCycleByTask.get(tt131.id)!;
    let panelSession = beginDrag({
      kind: 'move',
      taskId: tt131.id,
      cycleId: cycle131.id,
      periodId: cycle131.periods[0].id,
      grabbedDay: '2026-12-11',
      cell: { employeeId: siderov.id, day: '2026-12-11' },
      cycle: cycle131,
    });
    panelSession = applyDragToPanel(panelSession);
    expect(panelSession.overPanel).toBe(true);
    expect(panelSession.preview.periods).toEqual([]);
    expect(panelSession.preview.employeeId).toBeNull();
    expect(commandForDrag(panelSession)).toEqual({ type: 'unplanTask', taskId: tt131.id });

    // Escape / cancel produces no command
    const cancelled = cancelDrag(moveSession);
    expect(commandForDrag(cancelled)).toBeNull();
    expect(cancelled.preview).toEqual(cycle134);
    // invalid drop keeps the error reason and produces no command
    const invalid = applyDragToCell(
      beginDrag({
        kind: 'end',
        taskId: tt134.id,
        cycleId: cycle134.id,
        periodId: cycle134.periods[0].id,
        grabbedDay: '2026-12-07',
        cell: { employeeId: orlova.id, day: '2026-12-07' },
        cycle: cycle134,
      }),
      { employeeId: orlova.id, day: '2026-12-09' },
      cal,
    );
    expect(invalid.error).toBeTruthy();
    expect(commandForDrag(invalid)).toBeNull();
  });

  it('T19 warnings selector explains FS conflicts and composite deadline risk', async () => {
    const { ws0, byKey, emp, store } = setup();
    const tt125 = byKey(ws0, 'TT-125');
    const tt126 = byKey(ws0, 'TT-126');
    const tt127 = byKey(ws0, 'TT-127');
    const tt128 = byKey(ws0, 'TT-128');
    expect(selectPlannerWarnings(ws0, tt126.id)).toEqual([]);

    const moved = await store.dispatch({
      type: 'moveCycle',
      taskId: tt127.id,
      grabbedDay: '2026-12-10',
      targetDay: '2026-12-03',
      targetEmployeeId: null,
    });
    expect(moved.ok).toBe(true);
    const ws1 = store.getWorkspace();
    // start moved to 02.12, the same day TT-126 ends → FS conflict is reported with dates
    expect(selectPlannerData(ws1).currentCycleByTask.get(tt127.id)!.periods[0].start).toBe('2026-12-02');
    const own = selectPlannerWarnings(ws1, tt127.id);
    expect(own.some((w) => w.code === 'FS_VIOLATION' && w.message.includes('TT-126 → TT-127'))).toBe(true);
    expect(own.some((w) => w.code === 'FS_VIOLATION' && w.message.includes('2026-12-02'))).toBe(true);
    // the predecessor sees the same reason
    expect(selectPlannerWarnings(ws1, tt126.id).some((w) => w.code === 'FS_VIOLATION')).toBe(true);

    // placing TT-128 after the parent's Agreed deadline reports DEADLINE_RISK, not a changed deadline
    const sokolova = emp(ws0, 'Соколова');
    const placed = await store.dispatch({
      type: 'placeCycle',
      taskId: tt128.id,
      employeeId: sokolova.id,
      start: '2026-12-21',
    });
    expect(placed.ok).toBe(true);
    const ws2 = store.getWorkspace();
    const warnings = selectPlannerWarnings(ws2, tt128.id);
    const risk = warnings.find((w) => w.code === 'DEADLINE_RISK');
    expect(risk?.message).toContain('Плановый конец 2026-12-21 позже Agreed deadline 2026-12-18');
    expect(ws2.composites.find((c) => c.taskId === tt125.id)!.deadline).toBe('2026-12-18');
  });

  it('T19 bar colours follow status and directory work types', () => {
    const { ws0, byKey } = setup();
    const analyst = ws0.workTypes.find((w) => w.name === 'Аналитика')!;
    const dev = ws0.workTypes.find((w) => w.name === 'Разработка')!;
    const closedAtomic: Atomic = { taskId: 'x', workTypeId: dev.id, status: 'closed', firstStartedOn: null, firstPlan: null, latestCycleId: null };
    const pausedAtomic: Atomic = { ...closedAtomic, status: 'paused' };
    const openAtomic: Atomic = { ...closedAtomic, status: 'open' };
    const activeAtomic: Atomic = { ...closedAtomic, status: 'active' };
    expect(statusColorVars(closedAtomic, dev)).toEqual({ bg: 'var(--status-closed-bg)', fg: 'var(--status-closed-fg)' });
    expect(statusColorVars(pausedAtomic, analyst)).toEqual({ bg: 'var(--status-paused-bg)', fg: 'var(--status-paused-fg)' });
    expect(statusColorVars(openAtomic, dev)).toEqual({ bg: 'var(--status-open-bg)', fg: 'var(--status-open-fg)' });
    expect(statusColorVars(activeAtomic, analyst)).toEqual({ bg: '#F59799', fg: '#431223' });
    expect(statusColorVars(activeAtomic, dev)).toEqual({ bg: '#66C58B', fg: '#082e1b' });
    const custom: WorkType = { id: 'wt-custom', name: 'Дизайн', color: '#123456', archivedAt: null };
    expect(statusColorVars(activeAtomic, custom)).toEqual({ bg: '#123456', fg: '#FFFFFF' });
    expect(statusColorVars(activeAtomic, undefined)).toEqual({ bg: 'var(--status-open-bg)', fg: 'var(--status-open-fg)' });
    // demo paused work is dev-coloured, yet shows paused orange
    const tt133 = byKey(ws0, 'TT-133');
    const atomic133 = ws0.atomics.find((a) => a.taskId === tt133.id)!;
    expect(statusColorVars(atomic133, dev).bg).toBe('var(--status-paused-bg)');
  });

  it('T19 tooltip shows parent description and child details, label prefers own key', () => {
    const { ws0, byKey } = setup();
    const data = selectPlannerData(ws0);
    const parent = byKey(ws0, 'TT-125');
    const child = byKey(ws0, 'TT-127');
    const atomic = data.atomicById.get(child.id)!;
    const cycle = data.currentCycleByTask.get(child.id)!;
    const period = cycle.periods[0];
    const workType = data.workTypeById.get(atomic.workTypeId!)!;
    const employeeName = ws0.employees.find((e) => e.id === cycle.employeeId)!.fullName;
    const tooltip = barTooltip({ task: child, parent, atomic, workType, cycle, period, employeeName });
    expect(tooltip).toContain('TT-127 Реализация SMTP-коннектора');
    expect(tooltip).toContain('Родитель: TT-125 Интеграция с корпоративной почтой');
    expect(tooltip).toContain('Описание родителя: Обмен письмами и календарём между порталом и почтовым сервером заказчика.');
    expect(tooltip).toContain('Тип работы: Разработка');
    expect(tooltip).toContain('Статус: В работе');
    expect(tooltip).toContain('Оценка: 16 ч');
    expect(tooltip).toContain('Период: 09.12.2026–11.12.2026 (3 раб. дн.)');
    expect(tooltip).toContain('Исполнитель: Сидоров Алексей');

    // standalone work shows its own description
    const standalone = byKey(ws0, 'TT-132');
    const a132 = data.atomicById.get(standalone.id)!;
    const c132 = data.currentCycleByTask.get(standalone.id)!;
    const standaloneTip = barTooltip({
      task: standalone,
      parent: undefined,
      atomic: a132,
      workType: data.workTypeById.get(a132.workTypeId!)!,
      cycle: c132,
      period: c132.periods[0],
    });
    expect(standaloneTip).toContain('Описание: Два разрывных периода.');
    expect(standaloneTip).toContain('TT-132 Миграция справочника контактов');

    // own key wins; without own key the parent key is only used for display
    expect(displayKey(child, parent)).toBe('TT-127');
    expect(barLabel(child, parent, 200)).toBe('TT-127 Реализация SMTP-коннектора');
    expect(barLabel(child, parent, 80)).toBe('TT-127');
    expect(barLabel(child, parent, 30)).toBe('127');
    expect(barLabel(child, parent, 10)).toBe('');
    const keyless: Task = { ...child, jiraKey: null };
    expect(displayKey(keyless, parent)).toBe('TT-125');
    expect(barLabel(keyless, parent, 200)).toBe('TT-125 Реализация SMTP-коннектора');
    expect(barLabel({ ...child, jiraKey: null, parentId: null } as Task, undefined, 200)).toBe(child.title);
  });

  it('T19 utilization selector exposes overload for the visible range', () => {
    const { ws0, emp } = setup();
    const week = { start: '2026-12-07', end: '2026-12-11' };
    const map = selectPlannerUtilization(ws0, week);
    expect(selectPlannerUtilization(ws0, { start: '2026-12-07', end: '2026-12-11' })).toBe(map);
    const siderov = emp(ws0, 'Сидоров');
    const util = map.get(siderov.id)!;
    // Same calculation as the domain C5.4 function, including effective absences.
    const filter = { from: week.start, to: week.end, employeeIds: [], roleIds: [], workTypeIds: [], statuses: [] };
    const expected = utilization(ws0, filter, effectiveCalendar(ws0)).find((r) => r.employeeId === siderov.id)!;
    expect(util).toEqual(expected);
    expect(util.availableMin).toBe(2400);
    expect(util.allocatedMin).toBeGreaterThan(2400);
    expect(util.minutesPercent).toBeGreaterThan(100);
    expect(util.overloadMin).toBeGreaterThan(0);
    expect(util.peak).toBeDefined();
    // Vacation of Сидоров 21–25.12 leaves no available minutes in that week.
    const vacation = selectPlannerUtilization(ws0, { start: '2026-12-21', end: '2026-12-25' }).get(siderov.id)!;
    expect(vacation.availableMin).toBe(0);
    expect(vacation.minutesPercent).toBeNull();
  });
});
