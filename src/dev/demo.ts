/**
 * Deterministic synthetic demo workspace (T02).
 * Dev/test only: never imported by production entry points.
 */
import type {
  Absence,
  Atomic,
  BaselinePeriod,
  Composite,
  Cycle,
  DateOnly,
  DeadlineChange,
  Dependency,
  Employee,
  ID,
  Note,
  Period,
  Role,
  Task,
  TaskEvent,
  Template,
  TemplateEdge,
  TemplateRow,
  WorkCalendar,
  WorkType,
  AbsenceType,
  Workspace,
  WorkspaceSettings,
} from '../domain/model';
import { addDays, sortPeriods } from '../domain/model';

/** mulberry32 deterministic PRNG. */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function fixedId(n: number): ID {
  const hex = n.toString(16).padStart(12, '0');
  return `00000000-0000-4000-8000-${hex}`;
}

const ROLES: Role[] = [
  { id: fixedId(1), name: 'Тимлид', color: '#8b5cf6', archivedAt: null },
  { id: fixedId(2), name: 'Аналитик', color: '#f59799', archivedAt: null },
  { id: fixedId(3), name: 'Разработчик', color: '#66c58b', archivedAt: null },
  { id: fixedId(4), name: 'QA', color: '#edca5a', archivedAt: null },
];

const WORK_TYPES: WorkType[] = [
  { id: fixedId(11), name: 'Аналитика', color: '#F59799', archivedAt: null },
  { id: fixedId(12), name: 'Разработка', color: '#66C58B', archivedAt: null },
  { id: fixedId(13), name: 'Тестирование', color: '#EDCA5A', archivedAt: null },
  { id: fixedId(14), name: 'Ревью', color: '#356AB3', archivedAt: null },
  { id: fixedId(15), name: 'Прочее', color: '#98A6B6', archivedAt: null },
];

const ABSENCE_TYPES: AbsenceType[] = [
  { id: fixedId(21), code: 'vacation', name: 'Отпуск', unavailable: true, archivedAt: null },
  { id: fixedId(22), code: 'sick_leave', name: 'Больничный', unavailable: true, archivedAt: null },
  { id: fixedId(23), code: 'day_off', name: 'Отгул', unavailable: true, archivedAt: null },
  { id: fixedId(24), code: 'trip', name: 'Командировка', unavailable: true, archivedAt: null },
  { id: fixedId(25), code: 'other', name: 'Другое', unavailable: false, archivedAt: null },
];

export const DEMO_PEOPLE: Array<{ name: string; role: number; color: string }> = [
  { name: 'Иванов Илья', role: 2, color: '#F59799' },
  { name: 'Волкова Анна', role: 2, color: '#E8A0A2' },
  { name: 'Петров Сергей', role: 1, color: '#A78BFA' },
  { name: 'Сидоров Алексей', role: 3, color: '#66C58B' },
  { name: 'Смирнов Дмитрий', role: 3, color: '#7BD09C' },
  { name: 'Кузнецов Павел', role: 3, color: '#57B67C' },
  { name: 'Орлова Мария', role: 3, color: '#8ADBA8' },
  { name: 'Соколова Елена', role: 4, color: '#EDCA5A' },
  { name: 'Морозов Игорь', role: 4, color: '#F2D67E' },
  { name: 'Лебедева Ольга', role: 4, color: '#E4BE49' },
];

function period(id: ID, start: DateOnly, end: DateOnly, workDays: number, gapBefore = 0): Period {
  return { id, start, end, workDays, gapBefore };
}

export function makeDemo(seed = 42, today: DateOnly = '2026-12-09'): Workspace {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(today)) throw new Error('today must be DateOnly');
  const rand = rng(seed);

  const employees: Employee[] = DEMO_PEOPLE.map((p, i) => ({
    id: fixedId(100 + i),
    roleId: fixedId(p.role),
    fullName: p.name,
    color: p.color,
    archivedAt: null,
  }));
  const byName = (name: string) => employees.find((e) => e.fullName.startsWith(name))!.id;
  const ivanov = byName('Иванов');
  const volkova = byName('Волкова');
  const siderov = byName('Сидоров');
  const smirnov = byName('Смирнов');
  const kuznetsov = byName('Кузнецов');
  const orlova = byName('Орлова');
  const sokolova = byName('Соколова');
  const morozov = byName('Морозов');
  const lebedeva = byName('Лебедева');
  const petrov = byName('Петров');

  const tasks: Task[] = [];
  const atomics: Atomic[] = [];
  const composites: Composite[] = [];
  const cycles: Cycle[] = [];
  const baselinePeriods: BaselinePeriod[] = [];
  const events: TaskEvent[] = [];
  const dependencies: Dependency[] = [];
  let eventSeq = 1;

  const pushEvent = (
    entityKind: string,
    entityId: ID,
    type: string,
    day: DateOnly,
    before: unknown | null,
    after: unknown | null,
    comment: string | null = null,
  ) => {
    events.push({
      id: fixedId(900000 + eventSeq),
      operationId: fixedId(800000 + eventSeq),
      rev: 1,
      ordinal: eventSeq,
      at: `${day}T08:30:00.000Z`,
      day,
      entityKind,
      entityId,
      type,
      before,
      after,
      meetingId: null,
      comment,
    });
    eventSeq++;
  };

  // ---- Composite TT-125 with children TT-126, TT-127, TT-128 ----
  const parentId = fixedId(200001);
  tasks.push({
    id: parentId,
    kind: 'composite',
    parentId: null,
    title: 'Интеграция с корпоративной почтой',
    description: 'Обмен письмами и календарём между порталом и почтовым сервером заказчика.',
    jiraKey: 'TT-125',
    position: 0,
    createdAt: '2026-11-16T09:00:00.000Z',
    trashGroupId: null,
  });
  composites.push({
    taskId: parentId,
    leadAnalystId: ivanov,
    initialDeadline: '2026-12-18',
    deadline: '2026-12-18',
    closedOn: null,
    correctedClosedOn: null,
    deadlineAtClose: null,
  });

  type ChildSpec = {
    n: number;
    key: string;
    title: string;
    workType: ID;
    employee: ID | null;
    status: Atomic['status'];
    estimateMin: number | null;
    periods: Period[];
    jiraKey?: string | null;
  };
  const childSpecs: ChildSpec[] = [
    {
      n: 202601,
      key: 'TT-126',
      title: 'Согласование требований по почтовому шлюзу',
      workType: fixedId(11),
      employee: ivanov,
      status: 'active',
      estimateMin: 720,
      periods: [period(fixedId(301001), '2026-11-30', '2026-12-02', 3, 0)],
    },
    {
      n: 202602,
      key: 'TT-127',
      title: 'Реализация SMTP-коннектора',
      workType: fixedId(12),
      employee: siderov,
      status: 'active',
      estimateMin: 960,
      periods: [period(fixedId(301002), '2026-12-09', '2026-12-11', 3, 0)],
    },
    {
      n: 202603,
      key: 'TT-128',
      title: 'Интеграционное тестирование обмена',
      workType: fixedId(13),
      employee: sokolova,
      status: 'open',
      estimateMin: 480,
      periods: [],
    },
  ];
  for (const c of childSpecs) {
    const id = fixedId(c.n);
    tasks.push({
      id,
      kind: 'atomic',
      parentId,
      title: c.title,
      description:
        c.key === 'TT-127'
          ? 'Подключение к SMTP, повторные отправки и журналирование ошибок.'
          : c.key === 'TT-126'
            ? 'Сбор требований и согласование форматов писем.'
            : 'Проверка сценариев обмена и вложений.',
      jiraKey: c.key,
      position: tasks.filter((t) => t.parentId === parentId).length,
      createdAt: '2026-11-16T09:05:00.000Z',
      trashGroupId: null,
    });
    const cycleId = fixedId(400000 + c.n);
    const placed = c.periods.length > 0;
    atomics.push({
      taskId: id,
      workTypeId: c.workType,
      status: c.status,
      firstStartedOn: c.status === 'active' ? '2026-12-09' : null,
      firstPlan: placed ? c.periods.map((p) => ({ ...p })) : null,
      latestCycleId: cycleId,
    });
    cycles.push({
      id: cycleId,
      taskId: id,
      sequence: 1,
      employeeId: c.employee,
      estimateMin: c.estimateMin,
      requestedDays: null,
      periods: c.periods,
      openedOn: c.key === 'TT-127' ? '2026-12-09' : '2026-11-16',
      closedOn: null,
      frozenAllocation: null,
    });
    if (placed && c.employee) {
      for (const p of c.periods) {
        baselinePeriods.push({
          taskId: id,
          employeeId: c.employee,
          start: p.start,
          end: p.end,
          workDays: p.workDays,
          gapBefore: p.gapBefore,
        });
      }
    }
    pushEvent('task', id, 'created', '2026-11-16', null, { title: c.title, jiraKey: c.key });
    if (c.status === 'active') pushEvent('atomic', id, 'status_changed', '2026-12-09', { status: 'open' }, { status: 'active' });
  }

  // ---- 97 more standalone + placed active atomics (total active = 100) ----
  const workTypeIds = [fixedId(11), fixedId(12), fixedId(13), fixedId(14), fixedId(15)];
  const devEmployees = [siderov, smirnov, kuznetsov, orlova];
  const qaEmployees = [sokolova, morozov, lebedeva];
  const analysts = [ivanov, volkova];
  const allAssignable = [ivanov, volkova, siderov, smirnov, kuznetsov, orlova, sokolova, morozov, lebedeva, petrov];
  const estimateChoices = [240, 480, 720, 960, 1440, 1920];

  const standaloneTitles = [
    'Ревью схемы данных',
    'Исправление ошибок авторизации',
    'Настройка журналирования',
    'Подготовка тестовых данных',
    'Оптимизация запроса отчёта',
    'Регрессионная проверка релиза',
    'Документирование API',
    'Разбор инцидента',
  ];

  for (let i = 0; i < 97; i++) {
    const taskId = fixedId(210000 + i);
    const cycleId = fixedId(410000 + i);
    const key = `TT-${130 + i}`;
    let workType = workTypeIds[Math.floor(rand() * workTypeIds.length)];
    const r = rand();
    const status: Atomic['status'] = r < 0.35 ? 'open' : r < 0.8 ? 'active' : 'paused';
    const employeePool =
      workType === fixedId(13) ? qaEmployees : workType === fixedId(11) ? analysts : workType === fixedId(12) || workType === fixedId(14) ? [...devEmployees, petrov] : allAssignable;
    let employee: ID | null = employeePool[Math.floor(rand() * employeePool.length)];
    // Explicit overlap cluster on 2026-12-10 for Сидоров: TT-127 + two parallel tasks.
    let periods: Period[] = [];
    let estimateMin: number | null = estimateChoices[Math.floor(rand() * estimateChoices.length)];
    let unplanned = rand() < 0.32;
    const requestedDays: number | null = null;
    let fixedPeriods = false;

    const startOffset = Math.floor(rand() * 30);
    const start = addDays(today, startOffset - 5);

    if (i === 0) {
      employee = siderov;
      workType = fixedId(12);
      estimateMin = 960;
      periods = [period(fixedId(310000 + i), '2026-12-10', '2026-12-14', 3, 0)];
      unplanned = false;
      tasks.push({ id: taskId, kind: 'atomic', parentId: null, title: 'Параллельная доработка API почты', description: 'Пересекается с TT-127 10–11 декабря.', jiraKey: key, position: i, createdAt: '2026-11-20T09:00:00.000Z', trashGroupId: null });
      atomics.push({ taskId, workTypeId: workType, status: 'active', firstStartedOn: '2026-12-10', firstPlan: periods.map((p) => ({ ...p })), latestCycleId: cycleId });
      cycles.push({ id: cycleId, taskId, sequence: 1, employeeId: employee, estimateMin, requestedDays: null, periods, openedOn: '2026-12-10', closedOn: null, frozenAllocation: null });
      baselinePeriods.push({ taskId, employeeId: employee, start: periods[0].start, end: periods[0].end, workDays: periods[0].workDays, gapBefore: 0 });
      pushEvent('task', taskId, 'created', '2026-11-20', null, { title: 'Параллельная доработка API почты', jiraKey: key });
      continue;
    }
    if (i === 1) {
      employee = siderov;
      workType = fixedId(14);
      estimateMin = 240;
      periods = [period(fixedId(310000 + i), '2026-12-11', '2026-12-11', 1, 0)];
      unplanned = false;
      tasks.push({ id: taskId, kind: 'atomic', parentId: null, title: 'Ревью SMTP-коннектора', description: 'Третья параллельная работа Сидорова 11 декабря.', jiraKey: key, position: i, createdAt: '2026-12-01T09:00:00.000Z', trashGroupId: null });
      atomics.push({ taskId, workTypeId: workType, status: 'open', firstStartedOn: null, firstPlan: periods.map((p) => ({ ...p })), latestCycleId: cycleId });
      cycles.push({ id: cycleId, taskId, sequence: 1, employeeId: employee, estimateMin, requestedDays: null, periods, openedOn: '2026-12-01', closedOn: null, frozenAllocation: null });
      baselinePeriods.push({ taskId, employeeId: employee, start: periods[0].start, end: periods[0].end, workDays: 1, gapBefore: 0 });
      pushEvent('task', taskId, 'created', '2026-12-01', null, { title: 'Ревью SMTP-коннектора', jiraKey: key });
      continue;
    }
    if (i === 2) {
      // Two split periods with a working-day gap (Mon + Thu with two working days between).
      employee = smirnov;
      workType = fixedId(12);
      estimateMin = 720;
      periods = [period(fixedId(310000 + i), '2026-11-23', '2026-11-23', 1, 0), period(fixedId(311000 + i), '2026-11-26', '2026-11-27', 2, 2)];
      unplanned = false;
      tasks.push({ id: taskId, kind: 'atomic', parentId: null, title: 'Миграция справочника контактов', description: 'Два разрывных периода.', jiraKey: key, position: i, createdAt: '2026-11-18T09:00:00.000Z', trashGroupId: null });
      atomics.push({ taskId, workTypeId: workType, status: 'active', firstStartedOn: '2026-11-23', firstPlan: periods.map((p) => ({ ...p })), latestCycleId: cycleId });
      cycles.push({ id: cycleId, taskId, sequence: 1, employeeId: employee, estimateMin, requestedDays: null, periods, openedOn: '2026-11-18', closedOn: null, frozenAllocation: null });
      for (const p of periods) baselinePeriods.push({ taskId, employeeId: employee, start: p.start, end: p.end, workDays: p.workDays, gapBefore: p.gapBefore });
      pushEvent('task', taskId, 'created', '2026-11-18', null, { title: 'Миграция справочника контактов', jiraKey: key });
      continue;
    }
    if (i === 3) {
      // Paused task with pause comment
      employee = kuznetsov;
      workType = fixedId(12);
      estimateMin = 480;
      periods = [period(fixedId(310000 + i), '2026-12-07', '2026-12-08', 2, 0)];
      unplanned = false;
      tasks.push({ id: taskId, kind: 'atomic', parentId: null, title: 'Настройка вебхуков оплаты', description: 'Приостановлено до ответа заказчика.', jiraKey: key, position: i, createdAt: '2026-12-02T09:00:00.000Z', trashGroupId: null });
      atomics.push({ taskId, workTypeId: workType, status: 'paused', firstStartedOn: '2026-12-07', firstPlan: periods.map((p) => ({ ...p })), latestCycleId: cycleId });
      cycles.push({ id: cycleId, taskId, sequence: 1, employeeId: employee, estimateMin, requestedDays: null, periods, openedOn: '2026-12-02', closedOn: null, frozenAllocation: null });
      baselinePeriods.push({ taskId, employeeId: employee, start: periods[0].start, end: periods[0].end, workDays: 2, gapBefore: 0 });
      pushEvent('task', taskId, 'created', '2026-12-02', null, { title: 'Настройка вебхуков оплаты', jiraKey: key });
      pushEvent('atomic', taskId, 'status_changed', '2026-12-08', { status: 'active' }, { status: 'paused' }, 'Ждём ответ заказчика');
      continue;
    }

    if (i === 4) {
      // Two split periods with one working gap day: Monday + Wednesday (Tue gap)
      employee = orlova;
      workType = fixedId(12);
      estimateMin = 480;
      periods = [period(fixedId(310000 + i), '2026-12-07', '2026-12-07', 1, 0), period(fixedId(311000 + i), '2026-12-09', '2026-12-09', 1, 1)];
      unplanned = false;
      fixedPeriods = true;
    }

    const titleBase = standaloneTitles[i % standaloneTitles.length];
    const title = `${titleBase} №${i + 1}`;
    tasks.push({
      id: taskId,
      kind: 'atomic',
      parentId: null,
      title,
      description: i % 3 === 0 ? `Синтетическое описание работы «${title}».` : null,
      jiraKey: key,
      position: i,
      createdAt: '2026-11-10T09:00:00.000Z',
      trashGroupId: null,
    });

    if (unplanned) {
      employee = rand() < 0.5 ? employee : null;
      periods = [];
    } else if (!fixedPeriods) {
      const workDays = 1 + Math.floor(rand() * 4);
      const end = addDays(start, workDays + (workDays > 2 ? 1 : 0));
      periods = [period(fixedId(310000 + i), start, end, workDays, 0)];
      if (rand() < 0.12) {
        const secondStart = addDays(end, 3);
        const secondEnd = addDays(secondStart, 1);
        periods.push(period(fixedId(311000 + i), secondStart, secondEnd, 2, 1));
      }
    }

    const placed = periods.length > 0 && employee !== null;
    atomics.push({
      taskId,
      workTypeId: workType,
      status,
      firstStartedOn: status === 'active' && placed ? periods[0].start : null,
      firstPlan: placed ? periods.map((p) => ({ ...p })) : null,
      latestCycleId: cycleId,
    });
    cycles.push({
      id: cycleId,
      taskId,
      sequence: 1,
      employeeId: employee,
      estimateMin,
      requestedDays,
      periods,
      openedOn: '2026-11-10',
      closedOn: null,
      frozenAllocation: null,
    });
    if (placed && employee) {
      for (const p of periods) {
        baselinePeriods.push({ taskId, employeeId: employee, start: p.start, end: p.end, workDays: p.workDays, gapBefore: p.gapBefore });
      }
    }
    pushEvent('task', taskId, 'created', '2026-11-10', null, { title, jiraKey: key });
  }

  // ---- Closed history (12 atomic works) for analytics and register ----
  for (let i = 0; i < 12; i++) {
    const taskId = fixedId(220000 + i);
    const cycleId = fixedId(420000 + i);
    const key = `TT-${230 + i}`;
    const emp = allAssignable[i % allAssignable.length];
    const workType = i % 3 === 0 ? fixedId(13) : fixedId(12);
    const estimateMin = estimateChoices[i % estimateChoices.length];
    const start = addDays('2026-11-02', i * 2);
    const end = addDays(start, (i % 3) + 1);
    const periods = [period(fixedId(320000 + i), start, end, (i % 3) + 1, 0)];
    const closedOn = addDays(end, 1);
    tasks.push({
      id: taskId,
      kind: 'atomic',
      parentId: null,
      title: `${standaloneTitles[(i + 2) % standaloneTitles.length]} (закрыта №${i + 1})`,
      description: null,
      jiraKey: key,
      position: 100 + i,
      createdAt: '2026-10-28T09:00:00.000Z',
      trashGroupId: null,
    });
    atomics.push({
      taskId,
      workTypeId: workType,
      status: 'closed',
      firstStartedOn: start,
      firstPlan: periods.map((p) => ({ ...p })),
      latestCycleId: cycleId,
    });
    cycles.push({
      id: cycleId,
      taskId,
      sequence: 1,
      employeeId: emp,
      estimateMin,
      requestedDays: null,
      periods,
      openedOn: start,
      closedOn,
      frozenAllocation: null,
    });
    baselinePeriods.push({ taskId, employeeId: emp, start: periods[0].start, end: periods[0].end, workDays: periods[0].workDays, gapBefore: 0 });
    pushEvent('task', taskId, 'created', '2026-10-28', null, { title: `Закрытая работа №${i + 1}`, jiraKey: key });
    pushEvent('atomic', taskId, 'status_changed', closedOn, { status: 'active' }, { status: 'closed' });
  }

  // ---- Absences: vacation for Сидоров 21–25 Dec 2026 ----
  const absences: Absence[] = [
    {
      id: fixedId(500001),
      employeeId: siderov,
      typeId: fixedId(21),
      start: '2026-12-21',
      end: '2026-12-25',
      comment: 'Плановый отпуск',
    },
    {
      id: fixedId(500002),
      employeeId: volkova,
      typeId: fixedId(23),
      start: today,
      end: today,
      comment: 'Отгул',
    },
  ];

  const weeklyMinutes = [480, 480, 480, 480, 480, 0, 0];
  const calendar: WorkCalendar = {
    weeklyMinutes,
    imports: {},
    overrides: {},
    absences: absences.map((a) => ({ ...a })),
  };

  // ---- Templates ----
  const templateId = fixedId(600001);
  const templates: Template[] = [{ id: templateId, name: 'Стандартная задача разработки', description: 'Аналитика → разработка → тестирование', archivedAt: null }];
  const rowA = fixedId(610001);
  const rowD = fixedId(610002);
  const rowT = fixedId(610003);
  const templateRows: TemplateRow[] = [
    { id: rowA, templateId, position: 0, title: 'Аналитика', workTypeId: fixedId(11), durationDays: null, estimateMin: 480 },
    { id: rowD, templateId, position: 1, title: 'Разработка', workTypeId: fixedId(12), durationDays: null, estimateMin: 960 },
    { id: rowT, templateId, position: 2, title: 'Тестирование', workTypeId: fixedId(13), durationDays: null, estimateMin: 480 },
  ];
  const templateEdges: TemplateEdge[] = [
    { templateId, predecessorRowId: rowA, successorRowId: rowD },
    { templateId, predecessorRowId: rowD, successorRowId: rowT },
  ];

  // ---- Dependencies: TT-126 → TT-127 → TT-128 ----
  dependencies.push(
    { id: fixedId(700001), predecessorId: fixedId(202601), successorId: fixedId(202602) },
    { id: fixedId(700002), predecessorId: fixedId(202602), successorId: fixedId(202603) },
  );

  // ---- Notes sample ----
  const notes: Note[] = [
    {
      id: fixedId(750001),
      scope: 'task',
      subjectId: fixedId(202602),
      meetingId: null,
      body: 'Согласовать с заказчиком поведение при повторной отправке.',
      createdAt: '2026-12-08T10:00:00.000Z',
      updatedAt: '2026-12-08T10:00:00.000Z',
    },
    {
      id: fixedId(750002),
      scope: 'employee_private',
      subjectId: siderov,
      meetingId: null,
      body: 'Сильная сторона — сетевые протоколы; стоит дать задачу на ревью.',
      createdAt: '2026-12-05T12:00:00.000Z',
      updatedAt: '2026-12-05T12:00:00.000Z',
    },
  ];

  // ---- Deadline changes sample (TT-125 renegotiated) ----
  const deadlineChanges: DeadlineChange[] = [];

  const settings: WorkspaceSettings = {
    jiraBaseUrl: 'https://jira.example.org',
    trashRetentionDays: 30,
    standardWorkdayMinutes: 480,
    hideChildrenOfDiscussed: true,
  };

  return {
    schemaVersion: 1,
    datasetId: fixedId(42),
    generationId: fixedId(43),
    rev: 1,
    asOfDay: today,
    calendar,
    settings,
    roles: ROLES.map((r) => ({ ...r })),
    employees,
    workTypes: WORK_TYPES.map((w) => ({ ...w })),
    absenceTypes: ABSENCE_TYPES.map((a) => ({ ...a })),
    tasks,
    atomics,
    composites,
    cycles,
    baselinePeriods,
    frozenDays: [],
    dependencies,
    templates,
    templateRows,
    templateEdges,
    events,
    notes,
    meetings: [],
    agendaItems: [],
    deadlineChanges,
    trashGroups: [],
    calendarImports: [],
    absences,
    scheduleConflicts: [],
  };
}

/** Sort periods helper re-exported for demo consumers. */
export function demoOf(ws: Workspace, taskId: ID): Period[] {
  const a = ws.atomics.find((x) => x.taskId === taskId);
  if (!a) return [];
  const c = ws.cycles.find((x) => x.id === a.latestCycleId);
  return c ? sortPeriods(c.periods) : [];
}
