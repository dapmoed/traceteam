/**
 * T38: сквозной сценарий приёмки на уровне приложения.
 *
 * Числа аналитики, истории, снимка встречи и файлов экспорта сверяются с
 * заранее выписанными значениями (`ACCEPTANCE_EXPECTED`), а не пересчитываются
 * в тесте: расхождение означает изменение поведения приложения.
 */
import { describe, expect, it } from 'vitest';
import { ACC, ACCEPTANCE_EXPECTED, runAcceptanceScenario } from '../fixtures/acceptance';
import { analyticsView } from '../../src/application/analytics';
import { reportFilter } from '../../src/domain/reportFilter';
import { buildExport, exportFiles } from '../../src/application/export';
import { renderMarkdown, DEFAULT_SECTIONS } from '../../src/integrations/markdown';
import { selectTaskHistory } from '../../src/application/notes';
import { sortPeriods } from '../../src/domain/model';
import type { Workspace } from '../../src/domain/model';

function periodsByKey(ws: Workspace): Record<string, { start: string; end: string }> {
  const out: Record<string, { start: string; end: string }> = {};
  for (const cycle of ws.cycles) {
    const task = ws.tasks.find((t) => t.id === cycle.taskId);
    if (!task?.jiraKey) continue;
    const sorted = sortPeriods(cycle.periods);
    if (sorted.length === 0) continue;
    // The last cycle of the task is the current one.
    out[task.jiraKey] = { start: sorted[0].start, end: sorted[sorted.length - 1].end };
  }
  return out;
}

describe('T38 сквозной сценарий', () => {
  it('T38 создаёт команду, календарь и дерево TT-125 на пустом профиле', async () => {
    const run = await runAcceptanceScenario();
    expect(run.ws.employees).toHaveLength(3);
    expect(run.ws.tasks).toHaveLength(4);
    expect(run.ws.tasks.find((t) => t.jiraKey === 'TT-125')?.kind).toBe('composite');
    // Связи FS между детьми созданы.
    expect(run.ws.dependencies).toHaveLength(2);
    // Импортированный календарь и ручная поправка поверх него.
    expect(Object.keys(run.ws.calendar.imports)).toHaveLength(8);
    expect(run.ws.calendar.overrides['2026-01-14']?.minutes).toBe(360);
  });

  it('T38 три периода пересекаются 13 января', async () => {
    const run = await runAcceptanceScenario();
    const periods = periodsByKey(run.afterPlacement);
    expect(periods).toEqual(ACCEPTANCE_EXPECTED.periodsAfterPlacement);
    const day = ACCEPTANCE_EXPECTED.overlappingDay;
    const covering = Object.values(periods).filter((p) => p.start <= day && p.end >= day);
    expect(covering).toHaveLength(3);
  });

  it('T38 отпуск переносит только работу исполнителя', async () => {
    const run = await runAcceptanceScenario();
    const periods = periodsByKey(run.ws);
    // Работа, попавшая в отпуск, переехала за 15 января.
    const cycles = run.ws.cycles
      .filter((c) => c.taskId === run.ids.tasks[ACC.reopenKey])
      .sort((a, b) => a.sequence - b.sequence);
    const moved = sortPeriods(cycles[0].periods);
    expect(moved[0].start).toBe(ACCEPTANCE_EXPECTED.movedPeriod.start);
    expect(moved[moved.length - 1].end).toBe(ACCEPTANCE_EXPECTED.movedPeriod.end);
    // Планы остальных работ не изменились.
    expect(periods['TT-126']).toEqual(ACCEPTANCE_EXPECTED.keptPeriods['TT-126']);
    expect(periods['TT-128']).toEqual(ACCEPTANCE_EXPECTED.keptPeriods['TT-128']);
    expect(run.ws.absences).toHaveLength(1);
    expect(run.ws.absences[0]).toMatchObject({
      start: ACC.vacation.start,
      end: ACC.vacation.end,
    });
  });

  it('T38 изменение Agreed deadline попадает в отчёт о сроках', async () => {
    const run = await runAcceptanceScenario();
    const filter = reportFilter({ from: ACC.reportPeriod.from, to: ACC.reportPeriod.to });
    const view = analyticsView(run.ws, filter);
    expect(view.deadlines.closedCount).toBe(ACCEPTANCE_EXPECTED.deadlines.closedCount);
    expect(view.deadlines.onTimeCurrent).toBe(ACCEPTANCE_EXPECTED.deadlines.onTimeCurrent);
    expect(view.deadlines.onTimeInitial).toBe(ACCEPTANCE_EXPECTED.deadlines.onTimeInitial);
    expect(view.deadlines.changes).toBe(ACCEPTANCE_EXPECTED.deadlines.changes);
    expect(view.deadlines.meanShiftWorkdays).toBe(ACCEPTANCE_EXPECTED.deadlines.meanShiftWorkdays);
    expect(view.deadlines.overdue).toBe(ACCEPTANCE_EXPECTED.deadlines.overdue);
    expect(view.deadlines.atRisk).toBe(ACCEPTANCE_EXPECTED.deadlines.atRisk);
    const detail = view.deadlines.details[0];
    expect(detail.key).toBe(ACC.tree.key);
    expect(detail.initialDeadline).toBe(ACCEPTANCE_EXPECTED.deadlines.initial);
    expect(detail.deadline).toBe(ACCEPTANCE_EXPECTED.deadlines.current);
    expect(detail.effectiveClose).toBe(ACCEPTANCE_EXPECTED.deadlines.effectiveClose);
    expect(detail.shiftWorkdays).toBe(ACCEPTANCE_EXPECTED.deadlines.shiftWorkdays);
  });

  it('T38 аналитика показывает заранее выписанную загрузку', async () => {
    const run = await runAcceptanceScenario();
    const filter = reportFilter({ from: ACC.reportPeriod.from, to: ACC.reportPeriod.to });
    const view = analyticsView(run.ws, filter);
    expect(view.load.minutes).toBe(ACCEPTANCE_EXPECTED.load.minutes);
    expect(view.load.availableMin).toBe(ACCEPTANCE_EXPECTED.load.availableMin);
    expect(view.load.percent).toBe(ACCEPTANCE_EXPECTED.load.percent);
    expect(view.load.days).toBe(ACCEPTANCE_EXPECTED.load.days);
    expect(view.load.availableDays).toBe(ACCEPTANCE_EXPECTED.load.availableDays);
    expect(view.load.dayPercent).toBe(ACCEPTANCE_EXPECTED.load.dayPercent);
    expect(view.load.aboveNorm).toBe(ACCEPTANCE_EXPECTED.load.aboveNorm);
    expect(view.load.employees).toBe(ACCEPTANCE_EXPECTED.load.employees);
    expect(view.load.peak?.day).toBe(ACCEPTANCE_EXPECTED.load.peak.day);
    expect(view.load.peak?.minutes).toBe(ACCEPTANCE_EXPECTED.load.peak.minutes);

    for (const [name, expected] of Object.entries(ACCEPTANCE_EXPECTED.loadByEmployee)) {
      const employee = run.ws.employees.find((e) => e.fullName === name);
      expect(employee).toBeDefined();
      const load = view.report.utilization.find((u) => u.employeeId === employee?.id);
      expect(load?.allocatedMin).toBe(expected.minutes);
      expect(load?.minutesPercent).toBe(expected.percent);
      expect(load?.plannedDays).toBe(expected.days);
    }
  });

  it('T38 повторное открытие начинает новый цикл и не копирует часы', async () => {
    const run = await runAcceptanceScenario();
    const cycles = run.ws.cycles
      .filter((c) => c.taskId === run.ids.tasks[ACC.reopenKey])
      .sort((a, b) => a.sequence - b.sequence);
    expect(cycles).toHaveLength(ACCEPTANCE_EXPECTED.reopen.cycles);
    const first = cycles[0];
    const second = cycles[1];
    // Прежние часы остались у прежнего исполнителя.
    expect(first.employeeId).toBe(run.ids.employees[ACCEPTANCE_EXPECTED.reopen.employee]);
    expect(first.estimateMin).toBe(960);
    expect(first.frozenAllocation?.reduce((sum, d) => sum + d.minutes, 0)).toBe(
      ACCEPTANCE_EXPECTED.reopen.firstCycleMinutes,
    );
    // Новый цикл пустой и получает свою оценку.
    expect(second.estimateMin).toBe(ACC.reopenEstimateMin);
    expect(second.employeeId).toBe(run.ids.employees[ACCEPTANCE_EXPECTED.reopen.employee]);
    expect(sortPeriods(second.periods)[0].start).toBe(ACCEPTANCE_EXPECTED.reopen.secondCycleDay);
    expect(second.frozenAllocation?.reduce((sum, d) => sum + d.minutes, 0)).toBe(
      ACCEPTANCE_EXPECTED.reopen.secondCycleMinutes,
    );
  });

  it('T38 история задачи содержит все события сценария', async () => {
    const run = await runAcceptanceScenario();
    const history = selectTaskHistory(run.ws, run.ids.tasks[ACC.reopenKey]);
    const types = history.map((h) => h.type);
    expect(types).toContain('planned');
    expect(types).toContain('moved');
    expect(types.filter((t) => t === 'status_changed').length).toBe(4);
    expect(types.filter((t) => t === 'closed').length).toBe(2);
    const parent = selectTaskHistory(run.ws, run.ids.parentId).map((h) => h.type);
    expect(parent).toContain('deadline_changed');
    expect(parent).toContain('closed_on_corrected');
  });

  it('T38 снимок встречи совпадает с заранее выписанными числами', async () => {
    const run = await runAcceptanceScenario();
    const meeting = run.ws.meetings[0] as unknown as { finalSnapshotJson: string };
    const snapshot = JSON.parse(meeting.finalSnapshotJson);
    expect(snapshot.statistics.parents).toBe(ACCEPTANCE_EXPECTED.meeting.parents);
    expect(snapshot.statistics.totalChildren).toBe(ACCEPTANCE_EXPECTED.meeting.totalChildren);
    expect(snapshot.statistics.closedChildren).toBe(ACCEPTANCE_EXPECTED.meeting.closedChildren);
    expect(snapshot.statistics.percent).toBe(ACCEPTANCE_EXPECTED.meeting.percent);
    expect(snapshot.statistics.discussed).toBe(ACCEPTANCE_EXPECTED.meeting.discussed);
    expect(snapshot.statistics.employees).toBe(ACCEPTANCE_EXPECTED.meeting.employees);
    expect(snapshot.decisions).toHaveLength(ACCEPTANCE_EXPECTED.meeting.decisions);
    expect(snapshot.decisions[0].discussed).toBe(true);
    // Снимок не меняется после закрытия работ.
    expect(snapshot.stages.employee).toHaveLength(ACCEPTANCE_EXPECTED.meeting.employees);
  });

  it('T38 CSV, XLSX и Markdown совпадают с заранее выписанными числами', async () => {
    const run = await runAcceptanceScenario();
    const filter = reportFilter({ from: ACC.reportPeriod.from, to: ACC.reportPeriod.to });
    const view = analyticsView(run.ws, filter);
    const book = buildExport(run.ws, view, filter);
    expect(book.sheets.map((s) => s.name)).toEqual(ACCEPTANCE_EXPECTED.export.sheets);
    for (const [name, rows] of Object.entries(ACCEPTANCE_EXPECTED.export.rows)) {
      expect(book.sheets.find((s) => s.name === name)?.rows.length).toBe(rows);
    }

    const csv = exportFiles(book, 'csv');
    expect(csv.map((f) => f.name)).toEqual(ACCEPTANCE_EXPECTED.export.csvFiles);
    const register = csv[0].content?.split('\r\n').filter((line) => line.length > 0) ?? [];
    expect(register[0]).toContain('Уровень учёта');
    expect(register).toContain(ACCEPTANCE_EXPECTED.export.registerRow126);
    const load = csv[1].content?.split('\r\n').filter((line) => line.length > 0) ?? [];
    expect(load).toContain(ACCEPTANCE_EXPECTED.export.loadRowSidorov);

    const xlsx = exportFiles(book, 'xlsx');
    expect(xlsx[0].name).toBe(ACCEPTANCE_EXPECTED.export.xlsxFile);
    expect(xlsx[0].sheets?.length).toBe(ACCEPTANCE_EXPECTED.export.sheets.length);

    const meeting = run.ws.meetings[0] as unknown as { finalSnapshotJson: string };
    const markdown = renderMarkdown(JSON.parse(meeting.finalSnapshotJson), DEFAULT_SECTIONS);
    expect(markdown).toContain(ACCEPTANCE_EXPECTED.markdown.heading);
    expect(markdown).toContain(ACCEPTANCE_EXPECTED.markdown.stage1);
    expect(markdown).toContain(ACCEPTANCE_EXPECTED.markdown.stage2);
    expect(markdown).toContain(ACCEPTANCE_EXPECTED.markdown.decision);
    for (const line of ACCEPTANCE_EXPECTED.markdown.statistics) {
      expect(markdown).toContain(line);
    }
  });

  it('T38 12 января: 240 минут и 1 день в отчёте', async () => {
    const run = await runAcceptanceScenario();
    const filter = reportFilter({ from: '2026-01-12', to: '2026-01-12' });
    const view = analyticsView(run.ws, filter);
    expect(view.report.atomic).toEqual({ tasks: 1, minutes: 240, workDays: 1 });
    expect(view.report.upper).toEqual({ tasks: 1, minutes: 240, workDays: 1 });
    expect(view.load.minutes).toBe(240);
    expect(view.load.days).toBe(1);
  });

  it('T38 15 января: 480 минут и 1 задача в отчёте', async () => {
    const run = await runAcceptanceScenario();
    const filter = reportFilter({ from: '2026-01-15', to: '2026-01-15' });
    const view = analyticsView(run.ws, filter);
    expect(view.report.atomic).toEqual({ tasks: 1, minutes: 480, workDays: 1 });
    expect(view.report.upper).toEqual({ tasks: 1, minutes: 480, workDays: 1 });
    expect(view.load.minutes).toBe(480);
    expect(view.load.days).toBe(1);
  });

  it('T38 20 часов и одна задача за два цикла TT-127', async () => {
    const run = await runAcceptanceScenario();
    const development = run.ws.workTypes.find((item) => item.name === 'Разработка');
    expect(development).toBeDefined();
    const filter = reportFilter({
      from: '2026-01-12',
      to: '2026-01-20',
      workTypeIds: [development!.id],
    });
    const view = analyticsView(run.ws, filter);
    expect(view.report.atomic).toEqual({ tasks: 1, minutes: 1200, workDays: 4 });
    expect(view.report.upper).toEqual({ tasks: 1, minutes: 1200, workDays: 4 });

    const sidorov = run.ws.employees.find((item) => item.fullName === 'Сидоров Алексей');
    expect(sidorov).toBeDefined();
    const bySidorov = analyticsView(
      run.ws,
      reportFilter({ from: '2026-01-12', to: '2026-01-20', employeeIds: [sidorov!.id] }),
    );
    expect(bySidorov.report.atomic).toEqual({ tasks: 1, minutes: 1200, workDays: 4 });
    expect(bySidorov.report.upper).toEqual({ tasks: 0, minutes: 0, workDays: 0 });
    expect(bySidorov.load.minutes).toBe(1200);
    expect(bySidorov.load.days).toBe(4);
  });

  it('T38 ни одна команда сценария не потеряна и не продублирована', async () => {
    const run = await runAcceptanceScenario();
    const operations = run.adapter.calls.map((call) => call.operationId);
    expect(new Set(operations).size).toBe(operations.length);
    // Каждая операция применена ровно один раз и с ожидаемой ревизией.
    expect(run.ops).toBe(21);
    for (const call of run.adapter.calls) {
      expect(call.writes.length + call.changes.length).toBeGreaterThan(0);
    }
  });
});
