/**
 * Сценарий приёмки T38: единый источник данных для сквозной проверки.
 *
 * Один и тот же сценарий выполняется дважды:
 * - на уровне приложения (`tests/application/T38.test.ts`) — числа аналитики,
 *   истории, снимка встречи и файлов экспорта сверяются с заранее выписанными
 *   значениями из `ACCEPTANCE_EXPECTED`;
 * - в интерфейсе (`e2e/T38.spec.ts`) — те же шаги выполняются на пустом
 *   тестовом профиле (`?profile=empty`) через настоящие элементы интерфейса.
 *
 * Даты и суммы подобраны так, чтобы числа были проверяемы вручную.
 */
import { makeEmptyWorkspace } from '../../src/dev/empty';
import { createFakeAdapter } from '../../src/dev/fakeAdapter';
import { WorkspaceStore } from '../../src/application/store';
import type { ApplyChangesResult, ChangeSet, Command } from '../../src/application/contracts';
import type { WorkspaceAdapter } from '../../src/application/store';
import type { Result } from '../../src/application/contracts';
import type { Workspace } from '../../src/domain/model';
import { previewReplan } from '../../src/application/calendarChanges';

/** Дата сценария: понедельник. */
export const ACC_TODAY = '2026-01-12';

export const ACC = {
  today: ACC_TODAY,
  /** Команда сценария. */
  employees: [
    { fullName: 'Иванов Илья', roleName: 'Аналитик', color: '#F59799' },
    { fullName: 'Сидоров Алексей', roleName: 'Разработчик', color: '#66C58B' },
    { fullName: 'Соколова Елена', roleName: 'QA', color: '#EDCA5A' },
  ],
  /** Импортированный календарь РФ: 1–8 января — нерабочие дни. */
  calendarImport: {
    year: 2026,
    country: 'ru',
    source: 'xmlcalendar.ru',
    days: [
      { day: '2026-01-01', kind: 'holiday' as const, minutes: 0, label: 'Новогодние каникулы' },
      { day: '2026-01-02', kind: 'holiday' as const, minutes: 0, label: 'Новогодние каникулы' },
      { day: '2026-01-03', kind: 'holiday' as const, minutes: 0, label: 'Новогодние каникулы' },
      { day: '2026-01-04', kind: 'holiday' as const, minutes: 0, label: 'Новогодние каникулы' },
      { day: '2026-01-05', kind: 'holiday' as const, minutes: 0, label: 'Новогодние каникулы' },
      { day: '2026-01-06', kind: 'holiday' as const, minutes: 0, label: 'Новогодние каникулы' },
      { day: '2026-01-07', kind: 'holiday' as const, minutes: 0, label: 'Рождество Христово' },
      { day: '2026-01-08', kind: 'holiday' as const, minutes: 0, label: 'Новогодние каникулы' },
    ],
  },
  /** Ручная поправка поверх импорта: сокращённый день. */
  shortDay: { day: '2026-01-14', kind: 'short' as const, minutes: 360, label: 'Сокращённый день' },
  /** Дерево TT-125. */
  tree: {
    key: 'TT-125',
    title: 'Интеграция с корпоративной почтой',
    description: 'Обмен письмами и календарём между порталом и почтовым сервером заказчика.',
    deadline: '2026-01-23',
    renegotiatedDeadline: '2026-01-30',
    deadlineComment: 'Срок согласован с заказчиком до 30.01',
    lead: 'Иванов Илья',
    children: [
      {
        key: 'TT-126',
        title: 'Согласование требований по почтовому шлюзу',
        workType: 'Аналитика',
        employee: 'Иванов Илья',
        estimateMin: 720,
        days: 3,
        start: '2026-01-07',
      },
      {
        key: 'TT-127',
        title: 'Реализация SMTP-коннектора',
        workType: 'Разработка',
        employee: 'Сидоров Алексей',
        estimateMin: 960,
        days: 3,
        start: '2026-01-12',
      },
      {
        key: 'TT-128',
        title: 'Интеграционное тестирование обмена',
        workType: 'Тестирование',
        employee: 'Соколова Елена',
        estimateMin: 480,
        days: 1,
        start: '2026-01-13',
      },
    ],
  },
  /** Отпуск исполнителя: работа с 13 января недоступна. */
  vacation: {
    employee: 'Сидоров Алексей',
    typeCode: 'vacation',
    start: '2026-01-13',
    end: '2026-01-14',
  },
  /** Работа, которую открывают повторно и закрывают снова. */
  reopenKey: 'TT-127',
  /** Оценка повторного цикла и его начало. */
  reopenEstimateMin: 240,
  reopenStart: '2026-01-20',
  /** Дата закрытия родителя, исправленная после закрытия. */
  closedOn: '2026-01-20',
  /** Период отчёта. */
  reportPeriod: { from: '2026-01-12', to: '2026-01-20' },
  /** Заметка встречи. */
  meetingNotes: 'Согласовали перенос почтового шлюза на конец января.',
} as const;

export interface AcceptanceIds {
  employees: Record<string, string>;
  tasks: Record<string, string>;
  parentId: string;
}

export interface RecordingAdapter extends WorkspaceAdapter {
  calls: ChangeSet[];
}

export interface AcceptanceRun {
  ws: Workspace;
  ids: AcceptanceIds;
  adapter: RecordingAdapter;
  /** Количество применённых команд — «потерянных» и «двойных» быть не должно. */
  ops: number;
  /** Состояние сразу после назначения работ: три периода пересекаются. */
  afterPlacement: Workspace;
}

/**
 * Выполняет сценарий приёмки через прикладной слой (те же команды, что и интерфейс).
 */
export async function runAcceptanceScenario(adapterOverride?: WorkspaceAdapter): Promise<AcceptanceRun> {
  let initial: Workspace;
  if (adapterOverride) {
    const read = await adapterOverride.readWorkspace();
    if (!read.ok) throw new Error(`Не удалось прочитать начальное состояние: ${read.error.message}`);
    initial = read.value;
  } else {
    initial = makeEmptyWorkspace(ACC_TODAY);
  }
  const base = adapterOverride ?? createFakeAdapter(initial);
  const calls: ChangeSet[] = [];
  const adapter: RecordingAdapter = {
    calls,
    readWorkspace: () => base.readWorkspace(),
    applyChanges: (input: ChangeSet): Promise<Result<ApplyChangesResult>> => {
      calls.push(input);
      return base.applyChanges(input);
    },
  };
  const store = new WorkspaceStore(adapter, initial);
  let minute = 0;
  const dispatch = async (command: Command): Promise<void> => {
    minute += 5;
    const now = `${ACC_TODAY}T${String(8 + Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}:00.000Z`;
    const res = await store.dispatch(command, { context: { now, today: ACC_TODAY } });
    if (!res.ok) throw new Error(`Команда ${command.type} отклонена: ${res.error.message}`);
  };

  const roleId = (name: string): string => {
    const role = initial.roles.find((r) => r.name === name);
    if (!role) throw new Error(`Нет роли ${name}`);
    return role.id;
  };
  const workTypeId = (name: string): string => {
    const wt = initial.workTypes.find((w) => w.name === name);
    if (!wt) throw new Error(`Нет типа работы ${name}`);
    return wt.id;
  };
  const absenceTypeId = (code: string): string => {
    const at = initial.absenceTypes.find((a) => a.code === code);
    if (!at) throw new Error(`Нет вида отсутствия ${code}`);
    return at.id;
  };

  // 1. Команда.
  const employees: Record<string, string> = {};
  for (const person of ACC.employees) {
    await dispatch({
      type: 'createEmployee',
      fullName: person.fullName,
      roleId: roleId(person.roleName),
      color: person.color,
    });
    const created = store.getWorkspace().employees.find((e) => e.fullName === person.fullName);
    if (!created) throw new Error(`Сотрудник ${person.fullName} не создан`);
    employees[person.fullName] = created.id;
  }

  // 2. Календарь: импорт года РФ и ручная поправка поверх импорта.
  await dispatch({
    type: 'importCalendar',
    year: ACC.calendarImport.year,
    country: ACC.calendarImport.country,
    source: ACC.calendarImport.source,
    importedAt: `${ACC_TODAY}T08:05:00.000Z`,
    days: ACC.calendarImport.days.map((d) => ({ ...d })),
  });
  await dispatch({
    type: 'setCalendarDay',
    day: ACC.shortDay.day,
    layer: 'override',
    kind: ACC.shortDay.kind,
    minutes: ACC.shortDay.minutes,
    label: ACC.shortDay.label,
  });

  // 3. Дерево TT-125 с тремя детьми и связями FS.
  await dispatch({
    type: 'createTaskTree',
    input: {
      title: ACC.tree.title,
      jiraKey: ACC.tree.key,
      description: ACC.tree.description,
      deadline: ACC.tree.deadline,
      leadAnalystId: employees[ACC.tree.lead],
      children: ACC.tree.children.map((child) => ({
        title: child.title,
        jiraKey: child.key,
        workTypeId: workTypeId(child.workType),
        employeeId: employees[child.employee],
        estimateMin: child.estimateMin,
        requestedDays: child.days,
      })),
      dependencies: [
        { predecessorIndex: 0, successorIndex: 1 },
        { predecessorIndex: 1, successorIndex: 2 },
      ],
    },
  });

  const tasks: Record<string, string> = {};
  for (const task of store.getWorkspace().tasks) {
    if (task.jiraKey) tasks[task.jiraKey] = task.id;
  }
  const parentId = tasks[ACC.tree.key];

  // 4. Назначение работ: три периода пересекаются 13 января.
  for (const child of ACC.tree.children) {
    await dispatch({
      type: 'placeCycle',
      taskId: tasks[child.key],
      employeeId: employees[child.employee],
      start: child.start,
    });
  }
  // Снимок состояния сразу после назначения: три периода пересекаются.
  const afterPlacement = store.getWorkspace();

  // 5. Отпуск и выборочный перенос: работа исполнителя в отпуске переносится,
  //    остальные работы остаются на месте.
  const changes = [
    {
      employeeId: employees[ACC.vacation.employee],
      typeId: absenceTypeId(ACC.vacation.typeCode),
      start: ACC.vacation.start,
      end: ACC.vacation.end,
      comment: null,
    },
  ];
  const plan = previewReplan(store.getWorkspace(), changes);
  await dispatch({
    type: 'applyAbsences',
    absences: changes.map((c) => ({
      employeeId: c.employeeId,
      typeId: c.typeId,
      start: c.start,
      end: c.end,
      comment: c.comment,
    })),
    moves: plan.moves.map((m) => ({
      taskId: m.taskId,
      employeeId: m.employeeId,
      grabbedDay: m.grabbedDay,
      to: m.to,
      targetDay: m.targetDay,
    })),
  });

  // 6. Согласованный срок родителя меняется один раз.
  await dispatch({
    type: 'renegotiateDeadline',
    taskId: parentId,
    day: ACC.tree.renegotiatedDeadline,
    comment: ACC.tree.deadlineComment,
  });

  // 7. Работа начинается, дейли проводится в двух этапах.
  await dispatch({ type: 'changeStatus', taskId: tasks[ACC.reopenKey], to: 'active' });
  await dispatch({
    type: 'finalizeMeeting',
    meetingId: 'meeting-1',
    discussed: [parentId],
    notes: ACC.meetingNotes,
    startedAt: `${ACC_TODAY}T09:00:00.000Z`,
  });

  // 8. Разработка закрывается, открывается повторно, назначается заново и
  //    закрывается снова. Прежние часы остаются у прежнего исполнителя.
  await dispatch({ type: 'changeStatus', taskId: tasks[ACC.reopenKey], to: 'closed' });
  await dispatch({ type: 'changeStatus', taskId: tasks[ACC.reopenKey], to: 'open' });
  const reopenedCycle = store
    .getWorkspace()
    .cycles.filter((c) => c.taskId === tasks[ACC.reopenKey])
    .sort((a, b) => b.sequence - a.sequence)[0];
  await dispatch({
    type: 'setField',
    entity: 'cycle',
    id: reopenedCycle.id,
    field: 'estimateMin',
    value: ACC.reopenEstimateMin,
  });
  await dispatch({
    type: 'placeCycle',
    taskId: tasks[ACC.reopenKey],
    employeeId: employees[ACC.vacation.employee],
    start: ACC.reopenStart,
  });
  await dispatch({ type: 'changeStatus', taskId: tasks[ACC.reopenKey], to: 'closed' });

  // 9. Остальные работы закрываются, родитель закрывается сам.
  await dispatch({ type: 'changeStatus', taskId: tasks['TT-126'], to: 'closed' });
  await dispatch({ type: 'changeStatus', taskId: tasks['TT-128'], to: 'closed' });

  // 10. Фактическая дата закрытия родителя исправляется.
  await dispatch({ type: 'correctClosedOn', taskId: parentId, day: ACC.closedOn });

  return {
    ws: store.getWorkspace(),
    ids: { employees, tasks, parentId },
    adapter,
    ops: adapter.calls.length,
    afterPlacement,
  };
}

/**
 * Заранее выписанные числа сценария (T38). Значения зафиксированы по итогам
 * первого согласованного прогона и проверяются без пересчёта на лету.
 */
export const ACCEPTANCE_EXPECTED = {
  /** Планы сразу после назначения: три периода пересекаются 13 января. */
  periodsAfterPlacement: {
    'TT-126': { start: '2026-01-09', end: '2026-01-13' },
    'TT-127': { start: '2026-01-12', end: '2026-01-14' },
    'TT-128': { start: '2026-01-13', end: '2026-01-13' },
  },
  /** День, в который пересекаются все три периода. */
  overlappingDay: '2026-01-13',
  /** План после переноса: работа в отпуске переехала за 15 января. */
  movedPeriod: { taskKey: 'TT-127', start: '2026-01-15', end: '2026-01-19' },
  /** Планы остальных работ не изменились. */
  keptPeriods: {
    'TT-126': { start: '2026-01-09', end: '2026-01-13' },
    'TT-128': { start: '2026-01-13', end: '2026-01-13' },
  },
  /** Аналитика за период 12–20 января. */
  load: {
    minutes: 1920,
    availableMin: 8880,
    percent: 22,
    days: 7,
    availableDays: 19,
    dayPercent: 37,
    aboveNorm: 0,
    employees: 3,
    peak: { day: '2026-01-15', minutes: 480 },
  },
  /** Загрузка по сотрудникам. */
  loadByEmployee: {
    'Иванов Илья': { minutes: 240, percent: 7, days: 2 },
    'Сидоров Алексей': { minutes: 1200, percent: 50, days: 4 },
    'Соколова Елена': { minutes: 480, percent: 15, days: 1 },
  },
  /** Сроки: один перенос, средний сдвиг в рабочих днях. */
  deadlines: {
    current: '2026-01-30',
    initial: '2026-01-23',
    effectiveClose: '2026-01-20',
    changes: 1,
    meanShiftWorkdays: 5,
    shiftWorkdays: 5,
    closedCount: 1,
    onTimeCurrent: 1,
    onTimeInitial: 1,
    overdue: 0,
    atRisk: 0,
  },
  /** Снимок встречи. */
  meeting: {
    parents: 1,
    totalChildren: 3,
    closedChildren: 0,
    percent: 0,
    discussed: 1,
    employees: 3,
    decisions: 1,
  },
  /** Повторный цикл разработки: прежние часы остались у прежнего человека. */
  reopen: {
    cycles: 2,
    firstCycleMinutes: 960,
    secondCycleMinutes: 240,
    secondCycleDay: '2026-01-20',
    employee: 'Сидоров Алексей',
  },
  /** Экспорт. */
  export: {
    sheets: ['Реестр задач', 'Загрузка сотрудников', 'Справочник сотрудников', 'График отпусков', 'Планировщик', 'Аналитика'],
    rows: { 'Реестр задач': 4, 'Загрузка сотрудников': 3, 'Справочник сотрудников': 3, 'График отпусков': 1, 'Планировщик': 3, 'Аналитика': 6 },
    csvFiles: ['Реестр задач.csv', 'Загрузка сотрудников.csv', 'Справочник сотрудников.csv', 'График отпусков.csv'],
    xlsxFile: 'TraceTeam-2026-01-12_2026-01-20.xlsx',
    /** Строка реестра по TT-126 в CSV. */
    registerRow126:
      'Атомарные задачи;TT-126;Согласование требований по почтовому шлюзу;TT-125;Иванов Илья;Аналитика;Закрыто;09.01.2026;13.01.2026;12;4;3;—;—',
    /** Строка загрузки по Сидорову в CSV. */
    loadRowSidorov: 'Сидоров Алексей;Разработчик;20;40;50;4;5;80;15.01.2026 (8)',
  },
  /** Markdown снимка встречи. */
  markdown: {
    heading: '# Дейли 12.01.2026',
    stage1: '## Этап 1 — ведущие аналитики',
    stage2: '## Этап 2 — команда',
    decision: '- Обсудили: TT-125 Интеграция с корпоративной почтой',
    statistics: ['- Составных задач: 1', '- Закрыто подзадач: 0 из 3 (0%)', '- Обсуждено задач: 1', '- Сотрудников в отчёте: 3'],
  },
} as const;
