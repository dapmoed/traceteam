/**
 * The demo set of the phone (T37).
 *
 * The phone screen of the stand needs a set where Sidorov has three parallel
 * works on 9 December 2026: TT-127, TT-152 and TT-130. The set is separate
 * from the main stand, so the existing checks of the desktop keep their data.
 */
import type { Workspace } from '../domain/model';

function uuid(value: string): string {
  return `00000000-0000-4000-8000-${value}`;
}

/** The set of the phone: Sidorov and three parallel works on 9 December. */
export function makePhoneDemo(): Workspace {
  const siderov = uuid('000000000901');
  const ivanov = uuid('000000000902');
  const sokolova = uuid('000000000903');
  const roleDev = uuid('000000000003');
  const roleAnalyst = uuid('000000000002');
  const workDev = uuid('000000000012');
  const workQa = uuid('000000000013');

  const employees = [
    { id: siderov, roleId: roleDev, fullName: 'Сидоров Алексей', color: '#66C58B', archivedAt: null },
    { id: ivanov, roleId: roleDev, fullName: 'Иванов Илья', color: '#A78BFA', archivedAt: null },
    { id: sokolova, roleId: roleAnalyst, fullName: 'Соколова Мария', color: '#F59799', archivedAt: null },
  ];

  const tasks = [
    {
      id: uuid('000000000911'),
      kind: 'atomic' as const,
      parentId: null,
      title: 'Реализация SMTP-коннектора',
      description: 'Подключение к SMTP, повторные отправки и журналирование ошибок.',
      jiraKey: 'TT-127',
      position: 0,
      createdAt: '2026-11-16T09:05:00.000Z',
      trashGroupId: null,
    },
    {
      id: uuid('000000000912'),
      kind: 'atomic' as const,
      parentId: null,
      title: 'Документирование API почтового шлюза',
      description: 'Описание контрактов и примеров для разработчиков.',
      jiraKey: 'TT-152',
      position: 1,
      createdAt: '2026-11-18T09:05:00.000Z',
      trashGroupId: null,
    },
    {
      id: uuid('000000000913'),
      kind: 'atomic' as const,
      parentId: null,
      title: 'Параллельная доработка API почты',
      description: 'Пересекается с TT-127 10–11 декабря.',
      jiraKey: 'TT-130',
      position: 2,
      createdAt: '2026-11-20T09:00:00.000Z',
      trashGroupId: null,
    },
    {
      id: uuid('000000000914'),
      kind: 'atomic' as const,
      parentId: null,
      title: 'Ревью SMTP-коннектора',
      description: 'Проверка кода и замечаний по безопасности.',
      jiraKey: 'TT-131',
      position: 3,
      createdAt: '2026-12-01T09:00:00.000Z',
      trashGroupId: null,
    },
  ];

  const period = (id: string, start: string, end: string, workDays: number, gapBefore: number) => ({
    id,
    start,
    end,
    workDays,
    gapBefore,
  });

  const atomics = [
    {
      taskId: uuid('000000000911'),
      workTypeId: workDev,
      status: 'active' as const,
      firstStartedOn: '2026-12-09',
      firstPlan: [period(uuid('000000000921'), '2026-12-09', '2026-12-11', 3, 0)],
      latestCycleId: uuid('000000000931'),
    },
    {
      taskId: uuid('000000000912'),
      workTypeId: workDev,
      status: 'active' as const,
      firstStartedOn: '2026-12-09',
      firstPlan: [period(uuid('000000000922'), '2026-12-09', '2026-12-10', 2, 0)],
      latestCycleId: uuid('000000000932'),
    },
    {
      taskId: uuid('000000000913'),
      workTypeId: workQa,
      status: 'active' as const,
      firstStartedOn: '2026-12-09',
      firstPlan: [period(uuid('000000000923'), '2026-12-09', '2026-12-11', 3, 0)],
      latestCycleId: uuid('000000000933'),
    },
    {
      taskId: uuid('000000000914'),
      workTypeId: workQa,
      status: 'open' as const,
      firstStartedOn: null,
      firstPlan: [period(uuid('000000000924'), '2026-12-14', '2026-12-15', 2, 0)],
      latestCycleId: uuid('000000000934'),
    },
  ];

  const cycles = [
    {
      id: uuid('000000000931'),
      taskId: uuid('000000000911'),
      sequence: 1,
      employeeId: siderov,
      estimateMin: 960,
      requestedDays: null,
      periods: [period(uuid('000000000921'), '2026-12-09', '2026-12-11', 3, 0)],
      openedOn: '2026-12-09',
      closedOn: null,
      frozenAllocation: null,
    },
    {
      id: uuid('000000000932'),
      taskId: uuid('000000000912'),
      sequence: 1,
      employeeId: siderov,
      estimateMin: 480,
      requestedDays: null,
      periods: [period(uuid('000000000922'), '2026-12-09', '2026-12-10', 2, 0)],
      openedOn: '2026-12-09',
      closedOn: null,
      frozenAllocation: null,
    },
    {
      id: uuid('000000000933'),
      taskId: uuid('000000000913'),
      sequence: 1,
      employeeId: siderov,
      estimateMin: 720,
      requestedDays: null,
      periods: [period(uuid('000000000923'), '2026-12-09', '2026-12-11', 3, 0)],
      openedOn: '2026-12-09',
      closedOn: null,
      frozenAllocation: null,
    },
    {
      id: uuid('000000000934'),
      taskId: uuid('000000000914'),
      sequence: 1,
      employeeId: siderov,
      estimateMin: 240,
      requestedDays: null,
      periods: [period(uuid('000000000924'), '2026-12-14', '2026-12-15', 2, 0)],
      openedOn: '2026-12-14',
      closedOn: null,
      frozenAllocation: null,
    },
  ];

  const baselinePeriods = cycles.flatMap((cycle) =>
    cycle.periods.map((p) => ({
      taskId: cycle.taskId,
      employeeId: cycle.employeeId ?? '',
      start: p.start,
      end: p.end,
      workDays: p.workDays,
      gapBefore: p.gapBefore,
    })),
  );

  const events = [
    {
      id: uuid('000000000941'),
      operationId: uuid('000000000942'),
      rev: 1,
      ordinal: 0,
      at: '2026-12-08T09:00:00.000Z',
      day: '2026-12-08',
      entityKind: 'task',
      entityId: uuid('000000000911'),
      type: 'created',
      before: null,
      after: { title: 'Реализация SMTP-коннектора', jiraKey: 'TT-127' },
      meetingId: null,
      comment: null,
    },
    {
      id: uuid('000000000943'),
      operationId: uuid('000000000944'),
      rev: 2,
      ordinal: 0,
      at: '2026-12-09T09:30:00.000Z',
      day: '2026-12-09',
      entityKind: 'task',
      entityId: uuid('000000000911'),
      type: 'status_changed',
      before: { status: 'open' },
      after: { status: 'active' },
      meetingId: null,
      comment: 'Начали подключение к SMTP.',
    },
    {
      id: uuid('000000000945'),
      operationId: uuid('000000000946'),
      rev: 3,
      ordinal: 0,
      at: '2026-12-09T10:00:00.000Z',
      day: '2026-12-09',
      entityKind: 'task',
      entityId: uuid('000000000913'),
      type: 'created',
      before: null,
      after: { title: 'Параллельная доработка API почты', jiraKey: 'TT-130' },
      meetingId: null,
      comment: null,
    },
  ];

  const notes = [
    {
      id: uuid('000000000951'),
      scope: 'task' as const,
      subjectId: uuid('000000000911'),
      meetingId: null,
      body: 'Проверить повторную отправку при таймауте.',
      createdAt: '2026-12-08T12:00:00.000Z',
      updatedAt: '2026-12-08T12:00:00.000Z',
    },
    {
      id: uuid('000000000952'),
      scope: 'employee_private' as const,
      subjectId: siderov,
      meetingId: null,
      body: 'Личная заметка владельца: сильная сторона — сетевые протоколы.',
      createdAt: '2026-12-08T12:30:00.000Z',
      updatedAt: '2026-12-08T12:30:00.000Z',
    },
    {
      id: uuid('000000000953'),
      scope: 'employee_private' as const,
      subjectId: siderov,
      meetingId: null,
      body: 'Личная заметка владельца: стоит дать задачу на ревью.',
      createdAt: '2026-12-08T12:40:00.000Z',
      updatedAt: '2026-12-08T12:40:00.000Z',
    },
  ];

  // The saved final snapshot of the finished daily: it keeps the titles and
  // the notes of the meeting even after the task changes on the computer (R23).
  const historySnapshot = {
    id: uuid('000000000961'),
    date: '2026-12-09',
    finishedAt: '2026-12-09T09:45:00.000Z',
    participants: [
      { employeeId: siderov, fullName: 'Сидоров Алексей', roleName: 'Разработчик' },
      { employeeId: ivanov, fullName: 'Иванов Илья', roleName: 'Разработчик' },
      { employeeId: sokolova, fullName: 'Соколова Мария', roleName: 'Аналитик' },
    ],
    absences: [],
    stages: {
      analyst: [
        {
          leadName: 'Соколова Мария',
          parents: [],
          standalone: [
            {
              taskId: uuid('000000000911'),
              key: 'TT-127',
              title: 'Реализация SMTP-коннектора',
              status: 'В работе',
              employeeName: 'Сидоров Алексей',
              start: '2026-12-09',
              end: '2026-12-11',
              deadline: null,
              percent: 0,
            },
          ],
        },
      ],
      employee: [
        {
          employeeId: siderov,
          fullName: 'Сидоров Алексей',
          roleName: 'Разработчик',
          absence: null,
          items: [
            {
              taskId: uuid('000000000911'),
              key: 'TT-127',
              title: 'Реализация SMTP-коннектора',
              status: 'В работе',
              employeeName: 'Сидоров Алексей',
              start: '2026-12-09',
              end: '2026-12-11',
              deadline: null,
              percent: 0,
            },
            {
              taskId: uuid('000000000912'),
              key: 'TT-152',
              title: 'Документирование API почтового шлюза',
              status: 'В работе',
              employeeName: 'Сидоров Алексей',
              start: '2026-12-09',
              end: '2026-12-10',
              deadline: null,
              percent: 0,
            },
          ],
        },
      ],
    },
    decisions: [
      {
        taskId: uuid('000000000911'),
        key: 'TT-127',
        title: 'Реализация SMTP-коннектора',
        kind: 'atomic',
        discussed: true,
      },
      {
        taskId: uuid('000000000913'),
        key: 'TT-130',
        title: 'Параллельная доработка API почты',
        kind: 'atomic',
        discussed: true,
      },
    ],
    comments: [
      {
        scope: 'meeting',
        subjectId: uuid('000000000961'),
        body: 'Обсудили запуск SMTP-коннектора.',
        createdAt: '2026-12-09T09:45:00.000Z',
      },
    ],
    changes: [
      {
        entityKind: 'task',
        entityId: uuid('000000000911'),
        type: 'status_changed',
        at: '2026-12-09T09:30:00.000Z',
        comment: 'Начали подключение к SMTP.',
      },
    ],
    statistics: {
      parents: 0,
      closedChildren: 0,
      totalChildren: 1,
      percent: 0,
      discussed: 2,
      employees: 3,
    },
  };

  const meetings = [
    {
      id: uuid('000000000961'),
      startedAt: '2026-12-09T09:00:00.000Z',
      endedAt: '2026-12-09T09:45:00.000Z',
      previousEnd: null,
      stage: 2,
      cursorId: null,
      notes: 'Обсудили запуск SMTP-коннектора.',
      finalSnapshotJson: JSON.stringify(historySnapshot),
    },
    {
      id: uuid('000000000962'),
      startedAt: '2026-12-10T09:00:00.000Z',
      endedAt: null,
      previousEnd: null,
      stage: 1,
      cursorId: null,
      notes: 'Черновик следующей встречи.',
      finalSnapshotJson: null,
    },
  ];

  const agendaItems = [
    {
      meetingId: uuid('000000000961'),
      stage: 2,
      subjectKind: 'task',
      subjectId: uuid('000000000911'),
      position: 0,
      discussedAt: '2026-12-09T09:20:00.000Z',
      skippedReason: null,
    },
    {
      meetingId: uuid('000000000961'),
      stage: 2,
      subjectKind: 'task',
      subjectId: uuid('000000000913'),
      position: 1,
      discussedAt: '2026-12-09T09:30:00.000Z',
      skippedReason: null,
    },
  ];

  return {
    schemaVersion: 1,
    datasetId: uuid('000000000981'),
    generationId: uuid('000000000982'),
    rev: 12,
    asOfDay: '2026-12-09',
    calendar: {
      weeklyMinutes: [480, 480, 480, 480, 480, 0, 0],
      imports: {},
      overrides: {},
      absences: [
        {
          id: uuid('000000000991'),
          employeeId: siderov,
          typeId: uuid('000000000003'),
          start: '2026-12-21',
          end: '2026-12-25',
          comment: 'Плановый отпуск',
        },
      ],
    },
    settings: {
      jiraBaseUrl: 'https://jira.example.com',
      trashRetentionDays: 30,
      standardWorkdayMinutes: 480,
      hideChildrenOfDiscussed: true,
    },
    roles: [
      { id: roleDev, name: 'Разработчик', color: '#66C58B', archivedAt: null },
      { id: roleAnalyst, name: 'Аналитик', color: '#F59799', archivedAt: null },
    ],
    employees,
    workTypes: [
      { id: workDev, name: 'Разработка', color: '#66C58B', archivedAt: null },
      { id: workQa, name: 'Тестирование', color: '#EDCA5A', archivedAt: null },
    ],
    absenceTypes: [
      { id: uuid('000000000003'), code: 'vacation', name: 'Отпуск', unavailable: true, archivedAt: null },
      { id: uuid('000000000004'), code: 'day_off', name: 'Отгул', unavailable: true, archivedAt: null },
    ],
    tasks,
    atomics,
    composites: [],
    cycles,
    baselinePeriods,
    frozenDays: [],
    dependencies: [],
    templates: [],
    templateRows: [],
    templateEdges: [],
    events,
    notes,
    meetings,
    agendaItems,
    deadlineChanges: [],
    trashGroups: [],
    calendarImports: [],
    absences: [],
    scheduleConflicts: [],
  };
}

/**
 * The long team for the scroll and geometry checks of the phone (R19):
 * the base set plus 24 employees with works on the week of 7–13 December.
 */
export function makePhoneDemoLong(): Workspace {
  const base = makePhoneDemo();
  const roleDev = base.roles[0].id;
  const workDev = base.workTypes[0].id;
  const colors = ['#66C58B', '#A78BFA', '#F59799'];
  const employees = [...base.employees];
  const tasks = [...base.tasks];
  const atomics = [...base.atomics];
  const cycles = [...base.cycles];
  const baselinePeriods = [...base.baselinePeriods];
  for (let index = 0; index < 24; index += 1) {
    const two = String(index + 1).padStart(2, '0');
    const employeeId = uuid(`2000000000${two}`);
    const taskId = uuid(`3000000000${two}`);
    const cycleId = uuid(`4000000000${two}`);
    const periodId = uuid(`5000000000${two}`);
    const planned = { id: periodId, start: '2026-12-07', end: '2026-12-13', workDays: 7, gapBefore: 0 };
    employees.push({
      id: employeeId,
      roleId: roleDev,
      fullName: `Сотрудник ${two}`,
      color: colors[index % colors.length],
      archivedAt: null,
    });
    tasks.push({
      id: taskId,
      kind: 'atomic',
      parentId: null,
      title: `Длинная задача ${two}`,
      description: `Работа длинной команды ${two}.`,
      jiraKey: `TT-2${two}`,
      position: 10 + index,
      createdAt: '2026-12-01T09:00:00.000Z',
      trashGroupId: null,
    });
    atomics.push({
      taskId,
      workTypeId: workDev,
      status: 'active',
      firstStartedOn: '2026-12-07',
      firstPlan: [planned],
      latestCycleId: cycleId,
    });
    cycles.push({
      id: cycleId,
      taskId,
      sequence: 1,
      employeeId,
      estimateMin: 480,
      requestedDays: null,
      periods: [planned],
      openedOn: '2026-12-07',
      closedOn: null,
      frozenAllocation: null,
    });
    baselinePeriods.push({
      taskId,
      employeeId,
      start: planned.start,
      end: planned.end,
      workDays: planned.workDays,
      gapBefore: planned.gapBefore,
    });
  }
  return { ...base, employees, tasks, atomics, cycles, baselinePeriods };
}
