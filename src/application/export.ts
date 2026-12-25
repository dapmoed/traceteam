/**
 * The export book of the workspace (T32).
 *
 * The sheets are built from the same selectors as the report of the analytics,
 * so the export and the screen always show the same numbers. The personal
 * notes of the employees never reach the export: neither the rows of the
 * sheets nor the service data of the files.
 */
import type { DateOnly, ID, Workspace } from '../domain/model';
import { eachDay, formatRu } from '../domain/model';
import { collectAllocations } from '../domain/allocation';
import { effectiveCalendar } from '../domain/calendar';
import { statusesAt } from '../domain/reportState';
import {
  assigneeOf,
  atomicOf,
  compositeOf,
  currentCycleOf,
  reportFilter,
  selectAtomicTasks,
  selectUpperTasks,
  type ReportFilter,
} from '../domain/reportFilter';
import type { AnalyticsView } from './analytics';
import { fileNameOf, toCsv } from '../integrations/csv';

export interface ExportSheet {
  /** Name of the sheet and of the file of a CSV export. */
  name: string;
  columns: string[];
  rows: Array<Array<string | number | null>>;
}

export interface ExportBook {
  title: string;
  from: DateOnly;
  to: DateOnly;
  sheets: ExportSheet[];
}

export type ExportFormat = 'csv' | 'xlsx';

export interface ExportFile {
  name: string;
  format: ExportFormat;
  /** The text of a CSV file. */
  content?: string;
  /** The sheets of an XLSX file. */
  sheets?: ExportSheet[];
}

/** Sheets of the CSV export: the register, the load, the directory and the absences. */
export const CSV_SHEETS = ['Реестр задач', 'Загрузка сотрудников', 'Справочник сотрудников', 'График отпусков'];

function hoursText(minutes: number): string {
  const value = minutes / 60;
  return (Number.isInteger(value) ? String(value) : value.toFixed(1)).replace('.', ',');
}

function statusText(status: string): string {
  switch (status) {
    case 'open':
      return 'Открыто';
    case 'active':
      return 'В работе';
    case 'paused':
      return 'На паузе';
    case 'closed':
      return 'Закрыто';
    default:
      return status;
  }
}

/** Name of the employee, its role and its colour. */
function employeeOf(ws: Workspace, employeeId: ID | null) {
  if (!employeeId) return { name: '—', role: '—', color: '—' };
  const employee = ws.employees.find((e) => e.id === employeeId);
  const role = ws.roles.find((r) => r.id === employee?.roleId);
  return {
    name: employee?.fullName ?? '—',
    role: role?.name ?? '—',
    color: employee?.color ?? '—',
  };
}

/** Planned minutes of every task of the filtered selection of the period. */
function minutesByTask(ws: Workspace, filter: ReportFilter): Map<ID, number> {
  const cal = effectiveCalendar(ws);
  const statuses = statusesAt(ws, filter.to);
  const map = new Map<ID, number>();
  for (const allocation of collectAllocations(ws, cal, filter, statuses)) {
    if (allocation.day < filter.from || allocation.day > filter.to) continue;
    map.set(allocation.taskId, (map.get(allocation.taskId) ?? 0) + allocation.minutes);
  }
  return map;
}

/** Range of a plan: "07.12.2026 — 08.12.2026", a single day or «Нет плана». */
function planRangeText(start: DateOnly | null, end: DateOnly | null): string {
  if (!start || !end) return 'Нет плана';
  if (start === end) return formatRu(start);
  return `${formatRu(start)} — ${formatRu(end)}`;
}

/** Shift of the current plan against the initial one in calendar days. */
function shiftDaysText(shiftDays: number | null): string {
  if (shiftDays === null) return '—';
  return `${shiftDays > 0 ? '+' : ''}${shiftDays} дн.`;
}

/** Sheet of the register: both levels of the selection. */
function registerSheet(ws: Workspace, filter: ReportFilter): ExportSheet {
  const minutes = minutesByTask(ws, filter);
  const rows: Array<Array<string | number | null>> = [];
  const upper = selectUpperTasks(ws, filter);
  const atomic = selectAtomicTasks(ws, filter);
  const levels: Array<{ id: string; title: string; tasks: typeof upper }> = [
    { id: 'upper', title: 'Верхний уровень', tasks: upper },
    { id: 'atomic', title: 'Атомарные задачи', tasks: atomic },
  ];
  for (const level of levels) {
    for (const task of level.tasks) {
      const cycle = currentCycleOf(ws, task.id);
      const atomicTask = atomicOf(ws, task.id);
      const composite = compositeOf(ws, task.id);
      const parent = task.parentId ? ws.tasks.find((t) => t.id === task.parentId) : null;
      const employee = employeeOf(ws, assigneeOf(ws, task.id));
      const workType = ws.workTypes.find((w) => w.id === atomicTask?.workTypeId)?.name ?? '—';
      const status = atomicTask ? statusText(atomicTask.status) : composite ? 'Составная' : '—';
      const start = cycle?.periods.length ? cycle.periods[0].start : null;
      const end = cycle?.periods.length ? cycle.periods[cycle.periods.length - 1].end : null;
      const workDays = cycle ? cycle.periods.reduce((sum, p) => sum + p.workDays, 0) : 0;
      rows.push([
        level.title,
        task.jiraKey ?? '',
        task.title,
        parent?.jiraKey ?? parent?.title ?? '',
        employee.name,
        workType,
        status,
        start ? formatRu(start) : '—',
        end ? formatRu(end) : '—',
        cycle?.estimateMin === null || cycle?.estimateMin === undefined ? '—' : hoursText(cycle.estimateMin),
        hoursText(minutes.get(task.id) ?? 0),
        workDays,
        composite ? formatRu(composite.deadline) : '—',
        composite?.closedOn ? formatRu(composite.closedOn) : '—',
      ]);
    }
  }
  return {
    name: 'Реестр задач',
    columns: [
      'Уровень учёта',
      'Ключ',
      'Название',
      'Родитель',
      'Исполнитель',
      'Тип работы',
      'Статус',
      'Начало',
      'Конец',
      'Оценка ч',
      'Плановые часы за период',
      'Дней задач',
      'Согласованный срок',
      'Дата закрытия',
    ],
    rows,
  };
}

/** Sheet of the load of the employees. */
function workloadSheet(ws: Workspace, view: AnalyticsView): ExportSheet {
  const rows = view.report.utilization.map((load) => {
    const employee = employeeOf(ws, load.employeeId);
    return [
      employee.name,
      employee.role,
      hoursText(load.allocatedMin),
      hoursText(load.availableMin),
      load.minutesPercent ?? '',
      load.plannedDays,
      load.availableDays,
      load.durationPercent ?? '',
      load.peak ? `${formatRu(load.peak.day)} (${hoursText(load.peak.minutes)})` : '—',
    ];
  });
  return {
    name: 'Загрузка сотрудников',
    columns: [
      'Сотрудник',
      'Роль',
      'Плановые часы',
      'Доступно ч',
      'Загрузка по часам, %',
      'Дней задач',
      'Доступно дней',
      'Загрузка по длительности, %',
      'Пик плана',
    ],
    rows,
  };
}

/** Sheet of the directory of the employees. */
function directorySheet(ws: Workspace): ExportSheet {
  return {
    name: 'Справочник сотрудников',
    columns: ['Сотрудник', 'Роль', 'Цвет', 'В архиве'],
    rows: ws.employees.map((employee) => [
      employee.fullName,
      ws.roles.find((r) => r.id === employee.roleId)?.name ?? '—',
      employee.color,
      employee.archivedAt ? 'да' : 'нет',
    ]),
  };
}

/**
 * Sheet of the graph of the absences. The format is the format of the import
 * (T25), so the exported file can be loaded again without a conversion.
 */
function absencesSheet(ws: Workspace, filter: ReportFilter): ExportSheet {
  const rows = ws.absences
    .filter((absence) => absence.end >= filter.from && absence.start <= filter.to)
    .map((absence) => [
      employeeOf(ws, absence.employeeId).name,
      absence.start,
      absence.end,
      ws.absenceTypes.find((t) => t.id === absence.typeId)?.code ?? 'vacation',
      absence.comment ?? '',
    ]);
  return {
    name: 'График отпусков',
    columns: ['employee', 'start_date', 'end_date', 'type', 'comment'],
    rows,
  };
}

/** Sheet of the planner: the days of the period, the bars of the work and the plan-fact. */
function plannerSheet(ws: Workspace, filter: ReportFilter, view: AnalyticsView): ExportSheet {
  const cal = effectiveCalendar(ws);
  const statuses = statusesAt(ws, filter.to);
  const days: DateOnly[] = eachDay(filter.from, filter.to);
  const perTask = new Map<ID, Map<DateOnly, number>>();
  for (const allocation of collectAllocations(ws, cal, filter, statuses)) {
    if (allocation.day < filter.from || allocation.day > filter.to) continue;
    const map = perTask.get(allocation.taskId) ?? new Map<DateOnly, number>();
    map.set(allocation.day, (map.get(allocation.day) ?? 0) + allocation.minutes);
    perTask.set(allocation.taskId, map);
  }
  const planFactById = new Map(view.report.planFact.map((row) => [row.taskId, row]));
  const tasks = selectAtomicTasks(ws, filter).filter((task) => perTask.has(task.id));
  const rows = tasks.map((task) => {
    const map = perTask.get(task.id) as Map<DateOnly, number>;
    const total = [...map.values()].reduce((sum, value) => sum + value, 0);
    const bar = '█'.repeat(Math.min(40, Math.round(total / 60)));
    const fact = planFactById.get(task.id);
    return [
      task.jiraKey ?? '',
      task.title,
      employeeOf(ws, assigneeOf(ws, task.id)).name,
      ...days.map((day) => (map.has(day) ? hoursText(map.get(day) as number) : '')),
      bar,
      fact ? planRangeText(fact.initialStart, fact.initialEnd) : '—',
      fact ? planRangeText(fact.currentStart, fact.currentEnd) : '—',
      fact ? (fact.actualStart ? formatRu(fact.actualStart) : 'Неизвестно') : '—',
      fact ? (fact.actualClose ? formatRu(fact.actualClose) : '—') : '—',
      fact ? shiftDaysText(fact.shiftDays) : '—',
    ];
  });
  return {
    name: 'Планировщик',
    columns: [
      'Ключ',
      'Название',
      'Исполнитель',
      ...days.map((day) => formatRu(day)),
      'Полоса',
      'Исходный план',
      'Текущий план',
      'Фактическое начало',
      'Фактическое закрытие',
      'Сдвиг, дн',
    ],
    rows,
  };
}

/** Sheet of the analytics: the blocks, the slices and the deadlines. */
function analyticsSheet(view: AnalyticsView): ExportSheet {
  const rows: Array<Array<string | number | null>> = [];
  const level = view.report.levels;
  rows.push([
    'Итоги',
    'Верхний уровень',
    view.report.upper.tasks,
    view.report.upper.minutes / 60,
    view.report.upper.workDays,
    level.upper.open,
    level.upper.active,
    level.upper.paused,
    level.upper.closed,
    level.upper.created,
    level.upper.closedInPeriod,
  ]);
  rows.push([
    'Итоги',
    'Атомарные задачи',
    view.report.atomic.tasks,
    view.report.atomic.minutes / 60,
    view.report.atomic.workDays,
    level.atomic.open,
    level.atomic.active,
    level.atomic.paused,
    level.atomic.closed,
    level.atomic.created,
    level.atomic.closedInPeriod,
  ]);
  for (const type of view.report.workTypes) {
    rows.push(['Срез', type.name, type.tasks, type.minutes / 60, '', '', '', '', '', '', '']);
  }
  for (const detail of view.deadlines.details) {
    rows.push([
      'Сроки',
      detail.key ?? detail.title,
      detail.closed ? 'Закрыта' : 'Открыта',
      detail.initialDeadline,
      detail.deadline,
      detail.effectiveClose ?? '',
      detail.changes,
      detail.shiftWorkdays ?? '',
      detail.overdue ? 'просрочена' : detail.atRisk ? 'в зоне риска' : '',
      '',
      '',
    ]);
  }
  return {
    name: 'Аналитика',
    columns: [
      'Блок',
      'Значение',
      'Задач',
      'Часы',
      'Дней задач',
      'Открыто',
      'В работе',
      'На паузе',
      'Закрыто',
      'Создано за период',
      'Закрыто за период',
    ],
    rows,
  };
}

/** Sheet of the comparison: the difference in hours and percent, «Нет базы» at zero. */
function comparisonSheet(view: AnalyticsView): ExportSheet {
  const comparison = view.comparison as NonNullable<AnalyticsView['comparison']>;
  return {
    name: 'Сравнение периодов',
    columns: ['Уровень', 'Текущий с', 'Текущий по', 'База с', 'База по', 'Разница, ч', 'Разница, %'],
    rows: [
      [
        'Верхний уровень',
        comparison.from,
        comparison.to,
        comparison.baseFrom,
        comparison.baseTo,
        comparison.upperHoursDelta,
        comparison.upperMinutesPercent ?? 'Нет базы',
      ],
      [
        'Атомарные задачи',
        comparison.from,
        comparison.to,
        comparison.baseFrom,
        comparison.baseTo,
        comparison.atomicHoursDelta,
        comparison.atomicMinutesPercent ?? 'Нет базы',
      ],
    ],
  };
}

/**
 * The book of the export: the typed sheets of the current selection. The
 * personal notes of the employees are not part of the book.
 */
export function buildExport(ws: Workspace, view: AnalyticsView, filter: ReportFilter): ExportBook {
  return {
    title: `TraceTeam ${filter.from} — ${filter.to}`,
    from: filter.from,
    to: filter.to,
    sheets: [
      registerSheet(ws, filter),
      workloadSheet(ws, view),
      directorySheet(ws),
      absencesSheet(ws, filter),
      plannerSheet(ws, filter, view),
      analyticsSheet(view),
      ...(view.comparison ? [comparisonSheet(view)] : []),
    ],
  };
}

/** The files of the export: one file per CSV sheet or one XLSX file with all the sheets. */
export function exportFiles(book: ExportBook, format: ExportFormat): ExportFile[] {
  if (format === 'csv') {
    return book.sheets
      .filter((sheet) => CSV_SHEETS.includes(sheet.name))
      .map((sheet) => ({
        name: fileNameOf(sheet.name, 'csv'),
        format: 'csv' as const,
        content: toCsv(sheet),
      }));
  }
  return [
    {
      name: `TraceTeam-${book.from}_${book.to}.xlsx`,
      format: 'xlsx',
      sheets: book.sheets,
    },
  ];
}

/** The export of the section with the given filters. */
export function exportOf(ws: Workspace, view: AnalyticsView, filter: ReportFilter): ExportBook {
  return buildExport(ws, view, filter);
}

export { reportFilter };
