/**
 * Synthetic workspace of the analytics screen (T31).
 *
 * Dev/test only. The data repeats the week of 7–13 December 2026 of the
 * approved mockup: the capacity of the team is 384 h over 48 working days,
 * the plan is 344 h and 69 task days with repetitions, Sidorov has 48 h of the
 * 40 h available and three assignments of 8 h on 7 December.
 */
import type {
  Absence,
  Atomic,
  Composite,
  Cycle,
  DateOnly,
  Employee,
  ID,
  Period,
  Role,
  Task,
  TaskEvent,
  WorkCalendar,
  WorkType,
  Workspace,
} from '../domain/model';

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

const PEOPLE: Array<{ name: string; role: number; color: string }> = [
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

/** One planned day of a task. */
interface DemoPlan {
  day: DateOnly;
  minutes: number;
}

interface DemoTask {
  key: string;
  title: string;
  /** Index of the employee in PEOPLE. */
  employee: number;
  /** Index of the work type in WORK_TYPES. */
  workType: number;
  status: Atomic['status'];
  plan: DemoPlan[];
  createdOn: DateOnly;
  /** Key of the composite parent, when the task is a subtask. */
  parentKey?: string;
  /** The task is closed at this day. */
  closedOn?: DateOnly;
  /** The task was paused at this day. */
  pausedOn?: DateOnly;
  /** The pause was finished at this day. */
  resumedOn?: DateOnly;
  /** The task was closed, reopened and closed again at this day. */
  reopenedOn?: DateOnly;
}

/** Parents of the deadline block with their deadline history. */
interface ParentSpec {
  key: string;
  title: string;
  lead: number;
  initialDeadline: DateOnly;
  deadline: DateOnly;
  closedOn: DateOnly | null;
}

const PARENTS: ParentSpec[] = [
  {
    key: 'TT-114',
    title: 'Проверка адреса',
    lead: 0,
    initialDeadline: '2026-12-04',
    deadline: '2026-12-09',
    closedOn: '2026-12-08',
  },
  {
    key: 'TT-109',
    title: 'Профиль клиента',
    lead: 1,
    initialDeadline: '2026-12-08',
    deadline: '2026-12-08',
    closedOn: '2026-12-08',
  },
  {
    key: 'TT-112',
    title: 'Сервис оплаты',
    lead: 2,
    initialDeadline: '2026-12-07',
    deadline: '2026-12-10',
    closedOn: '2026-12-11',
  },
  {
    key: 'TT-120',
    title: 'Миграция справочника',
    lead: 0,
    initialDeadline: '2026-12-05',
    deadline: '2026-12-05',
    closedOn: null,
  },
  {
    key: 'TT-121',
    title: 'Интеграция с почтой',
    lead: 1,
    initialDeadline: '2026-12-14',
    deadline: '2026-12-14',
    closedOn: null,
  },
];

/**
 * The work of the week. Every task carries its own plan: the load of a day is
 * spread over the days of the plan by the estimation rule of the planner.
 * The subtasks of the closed parents hold the work of their lead analyst.
 */
const TASKS: DemoTask[] = [
  // Иванов: 8 + 8 + 8 + 6 + 6 = 36 h of 40 h available.
  { key: 'TT-201', title: 'Проверка адреса: часть 1', employee: 0, workType: 13, status: 'closed', createdOn: '2026-11-16', parentKey: 'TT-114', closedOn: '2026-12-08', plan: [{ day: '2026-12-07', minutes: 480 }] },
  { key: 'TT-202', title: 'Проверка адреса: часть 2', employee: 0, workType: 13, status: 'closed', createdOn: '2026-11-16', parentKey: 'TT-114', closedOn: '2026-12-08', plan: [{ day: '2026-12-08', minutes: 480 }] },
  { key: 'TT-203', title: 'Регрессионная проверка релиза', employee: 0, workType: 13, status: 'closed', createdOn: '2026-12-07', closedOn: '2026-12-09', plan: [{ day: '2026-12-09', minutes: 480 }] },
  { key: 'TT-204', title: 'Подготовка тестовых данных', employee: 0, workType: 13, status: 'active', createdOn: '2026-11-16', plan: [{ day: '2026-12-10', minutes: 240 }] },
  { key: 'TT-205', title: 'Документирование API', employee: 0, workType: 13, status: 'active', createdOn: '2026-12-08', plan: [{ day: '2026-12-10', minutes: 120 }] },
  { key: 'TT-206', title: 'Разбор инцидента', employee: 0, workType: 13, status: 'open', createdOn: '2026-12-09', plan: [{ day: '2026-12-11', minutes: 120 }] },
  { key: 'TT-207', title: 'Оптимизация запроса отчёта', employee: 0, workType: 13, status: 'open', createdOn: '2026-11-16', plan: [{ day: '2026-12-11', minutes: 240 }] },

  // Волкова: 8 + 8 + 8 + 4 + 4 = 32 h of 40 h available.
  { key: 'TT-211', title: 'Профиль клиента: часть 1', employee: 1, workType: 13, status: 'closed', createdOn: '2026-11-16', parentKey: 'TT-109', closedOn: '2026-12-08', plan: [{ day: '2026-12-07', minutes: 480 }] },
  { key: 'TT-212', title: 'Профиль клиента: часть 2', employee: 1, workType: 13, status: 'closed', createdOn: '2026-11-16', parentKey: 'TT-109', closedOn: '2026-12-08', plan: [{ day: '2026-12-08', minutes: 480 }] },
  { key: 'TT-213', title: 'Схема профиля клиента', employee: 1, workType: 13, status: 'closed', createdOn: '2026-12-07', closedOn: '2026-12-09', plan: [{ day: '2026-12-09', minutes: 480 }] },
  { key: 'TT-214', title: 'Справочник признаков', employee: 1, workType: 13, status: 'active', createdOn: '2026-11-16', plan: [{ day: '2026-12-10', minutes: 240 }] },
  { key: 'TT-215', title: 'Выгрузка профилей', employee: 1, workType: 13, status: 'open', createdOn: '2026-12-08', plan: [{ day: '2026-12-11', minutes: 120 }] },
  { key: 'TT-216', title: 'Сверка профилей', employee: 1, workType: 13, status: 'open', createdOn: '2026-11-16', plan: [{ day: '2026-12-11', minutes: 120 }] },

  // Петров: 12 + 12 + 10 + 10 + 8 = 52 h of 40 h available.
  { key: 'TT-221', title: 'Сервис оплаты: часть 1', employee: 2, workType: 12, status: 'closed', createdOn: '2026-11-16', parentKey: 'TT-112', closedOn: '2026-12-11', plan: [{ day: '2026-12-10', minutes: 480 }] },
  { key: 'TT-222', title: 'Сервис оплаты: часть 2', employee: 2, workType: 12, status: 'closed', createdOn: '2026-11-16', parentKey: 'TT-112', closedOn: '2026-12-11', plan: [{ day: '2026-12-11', minutes: 480 }] },
  { key: 'TT-223', title: 'Реализация SMTP-коннектора', employee: 2, workType: 12, status: 'active', createdOn: '2026-11-16', plan: [
    { day: '2026-12-07', minutes: 480 },
    { day: '2026-12-08', minutes: 480 },
    { day: '2026-12-09', minutes: 480 },
  ] },
  { key: 'TT-224', title: 'Настройка журналирования', employee: 2, workType: 12, status: 'active', createdOn: '2026-11-16', plan: [{ day: '2026-12-07', minutes: 240 }] },
  { key: 'TT-225', title: 'Очередь повторных отправок', employee: 2, workType: 12, status: 'active', createdOn: '2026-12-07', plan: [{ day: '2026-12-08', minutes: 240 }] },
  { key: 'TT-226', title: 'Параллельная доработка API', employee: 2, workType: 12, status: 'active', createdOn: '2026-11-16', plan: [{ day: '2026-12-09', minutes: 120 }] },
  { key: 'TT-227', title: 'Кэширование ответов', employee: 2, workType: 12, status: 'active', createdOn: '2026-12-08', plan: [{ day: '2026-12-10', minutes: 120 }] },

  // Сидоров: 24 + 8 + 8 + 4 + 4 = 48 h of 40 h available, the peak is on Monday.
  { key: 'TT-231', title: 'Реализация очереди', employee: 3, workType: 12, status: 'active', createdOn: '2026-11-16', plan: [{ day: '2026-12-07', minutes: 480 }] },
  { key: 'TT-232', title: 'Обработка платежей', employee: 3, workType: 12, status: 'active', createdOn: '2026-11-16', plan: [{ day: '2026-12-07', minutes: 480 }] },
  { key: 'TT-233', title: 'Хранение чеков', employee: 3, workType: 12, status: 'active', createdOn: '2026-12-07', plan: [{ day: '2026-12-07', minutes: 480 }] },
  { key: 'TT-234', title: 'Сверка расчётов', employee: 3, workType: 12, status: 'active', createdOn: '2026-11-16', plan: [
    { day: '2026-12-08', minutes: 480 },
    { day: '2026-12-09', minutes: 480 },
  ] },
  { key: 'TT-235', title: 'Разбор задержек', employee: 3, workType: 12, status: 'active', createdOn: '2026-12-08', plan: [{ day: '2026-12-10', minutes: 240 }] },
  { key: 'TT-236', title: 'Отчёт по расчётам', employee: 3, workType: 12, status: 'open', createdOn: '2026-12-09', plan: [{ day: '2026-12-11', minutes: 60 }] },
  { key: 'TT-237', title: 'Сверка с бухгалтерией', employee: 3, workType: 12, status: 'open', createdOn: '2026-11-16', plan: [{ day: '2026-12-11', minutes: 60 }] },
  { key: 'TT-238', title: 'Ретроспектива спринта', employee: 3, workType: 12, status: 'open', createdOn: '2026-12-08', plan: [{ day: '2026-12-11', minutes: 120 }] },

  // Смирнов: 8 + 8 + 8 + 8 + 4 = 40 h of 40 h available.
  { key: 'TT-241', title: 'Модуль расчёта', employee: 4, workType: 12, status: 'active', createdOn: '2026-11-16', plan: [
    { day: '2026-12-07', minutes: 480 },
    { day: '2026-12-08', minutes: 480 },
    { day: '2026-12-09', minutes: 480 },
    { day: '2026-12-10', minutes: 480 },
  ] },
  { key: 'TT-242', title: 'Миграция расчётов', employee: 4, workType: 12, status: 'open', createdOn: '2026-12-08', plan: [{ day: '2026-12-11', minutes: 60 }] },
  { key: 'TT-243', title: 'Проверка расчётов', employee: 4, workType: 12, status: 'open', createdOn: '2026-12-09', plan: [{ day: '2026-12-11', minutes: 60 }] },
  { key: 'TT-244', title: 'Отчёт по миграции', employee: 4, workType: 12, status: 'open', createdOn: '2026-11-16', plan: [{ day: '2026-12-11', minutes: 120 }] },
  { key: 'TT-245', title: 'Итоги спринта', employee: 4, workType: 12, status: 'open', createdOn: '2026-12-08', plan: [{ day: '2026-12-11', minutes: 240 }] },

  // Кузнецов: 8 + 8 + 8 + 4 + 4 = 32 h of 40 h available.
  { key: 'TT-251', title: 'Настройка рабочего календаря', employee: 5, workType: 13, status: 'active', createdOn: '2026-11-16', plan: [{ day: '2026-12-07', minutes: 480 }] },
  { key: 'TT-252', title: 'Импорт отпусков', employee: 5, workType: 11, status: 'active', createdOn: '2026-11-16', plan: [
    { day: '2026-12-08', minutes: 480 },
    { day: '2026-12-09', minutes: 480 },
  ] },
  { key: 'TT-253', title: 'Сверка конфликтов', employee: 5, workType: 13, status: 'paused', createdOn: '2026-12-08', pausedOn: '2026-12-10', plan: [{ day: '2026-12-10', minutes: 240 }] },
  { key: 'TT-254', title: 'Политика рабочего времени', employee: 5, workType: 11, status: 'open', createdOn: '2026-12-09', plan: [{ day: '2026-12-11', minutes: 120 }] },
  { key: 'TT-255', title: 'Справочник причин отсутствия', employee: 5, workType: 14, status: 'open', createdOn: '2026-12-08', plan: [{ day: '2026-12-11', minutes: 120 }] },

  // Орлова: 8 + 8 + 8 + 8 + 4 = 40 h of 40 h available.
  { key: 'TT-261', title: 'Интеграция почты', employee: 6, workType: 12, status: 'active', createdOn: '2026-11-16', plan: [
    { day: '2026-12-07', minutes: 480 },
    { day: '2026-12-08', minutes: 480 },
    { day: '2026-12-09', minutes: 480 },
    { day: '2026-12-10', minutes: 480 },
  ] },
  { key: 'TT-262', title: 'Шаблоны писем', employee: 6, workType: 11, status: 'open', createdOn: '2026-12-09', plan: [{ day: '2026-12-11', minutes: 60 }] },
  { key: 'TT-263', title: 'Справочник шаблонов', employee: 6, workType: 14, status: 'open', createdOn: '2026-12-08', plan: [{ day: '2026-12-11', minutes: 60 }] },
  { key: 'TT-264', title: 'Тесты отправки', employee: 6, workType: 13, status: 'open', createdOn: '2026-12-09', plan: [{ day: '2026-12-11', minutes: 120 }] },
  { key: 'TT-265', title: 'Ретроспектива интеграции', employee: 6, workType: 13, status: 'open', createdOn: '2026-12-08', plan: [{ day: '2026-12-11', minutes: 240 }] },

  // Соколова: 8 + 4 + 4 + 4 = 20 h of 32 h available, 11 December is a day off.
  { key: 'TT-271', title: 'Регрессия почты', employee: 7, workType: 14, status: 'active', createdOn: '2026-11-16', plan: [{ day: '2026-12-07', minutes: 240 }] },
  { key: 'TT-272', title: 'Нагрузочное тестирование', employee: 7, workType: 14, status: 'active', createdOn: '2026-11-16', plan: [{ day: '2026-12-07', minutes: 240 }] },
  { key: 'TT-273', title: 'Проверка очереди писем', employee: 7, workType: 14, status: 'closed', createdOn: '2026-12-07', closedOn: '2026-12-08', reopenedOn: '2026-12-10', plan: [{ day: '2026-12-08', minutes: 240 }] },
  { key: 'TT-274', title: 'Тесты вложений', employee: 7, workType: 14, status: 'active', createdOn: '2026-11-16', pausedOn: '2026-12-09', resumedOn: '2026-12-10', plan: [{ day: '2026-12-09', minutes: 240 }] },
  { key: 'TT-275', title: 'Чек-лист регрессии', employee: 7, workType: 14, status: 'paused', createdOn: '2026-12-08', pausedOn: '2026-12-10', plan: [{ day: '2026-12-10', minutes: 240 }] },

  // Морозов: 8 + 8 + 4 + 4 = 24 h of 32 h available, 8 December is a day off.
  { key: 'TT-281', title: 'Аналитика воронки', employee: 8, workType: 11, status: 'active', createdOn: '2026-11-16', plan: [{ day: '2026-12-07', minutes: 240 }] },
  { key: 'TT-282', title: 'Отчёт по воронке', employee: 8, workType: 11, status: 'active', createdOn: '2026-11-16', plan: [{ day: '2026-12-07', minutes: 240 }] },
  { key: 'TT-283', title: 'Проверка показателей', employee: 8, workType: 11, status: 'closed', createdOn: '2026-12-07', closedOn: '2026-12-09', plan: [{ day: '2026-12-09', minutes: 240 }] },
  { key: 'TT-284', title: 'Сверка показателей', employee: 8, workType: 11, status: 'closed', createdOn: '2026-11-16', closedOn: '2026-12-09', plan: [{ day: '2026-12-09', minutes: 240 }] },
  { key: 'TT-285', title: 'Прогноз спроса', employee: 8, workType: 11, status: 'active', createdOn: '2026-12-08', pausedOn: '2026-12-10', resumedOn: '2026-12-11', plan: [{ day: '2026-12-10', minutes: 240 }] },
  { key: 'TT-286', title: 'Сценарии роста', employee: 8, workType: 11, status: 'open', createdOn: '2026-12-09', plan: [{ day: '2026-12-11', minutes: 240 }] },

  // Лебедева: 4 + 4 + 4 + 4 + 4 = 20 h of 40 h available.
  { key: 'TT-291', title: 'Набор тестов', employee: 9, workType: 14, status: 'active', createdOn: '2026-11-16', plan: [{ day: '2026-12-07', minutes: 240 }] },
  { key: 'TT-292', title: 'Прогон тестов', employee: 9, workType: 14, status: 'active', createdOn: '2026-11-16', plan: [{ day: '2026-12-08', minutes: 240 }] },
  { key: 'TT-293', title: 'Разбор падений', employee: 9, workType: 14, status: 'active', createdOn: '2026-12-07', plan: [{ day: '2026-12-09', minutes: 240 }] },
  { key: 'TT-294', title: 'Отчёт о качестве', employee: 9, workType: 14, status: 'open', createdOn: '2026-12-08', plan: [{ day: '2026-12-10', minutes: 240 }] },
  { key: 'TT-295', title: 'Планы на спринт', employee: 9, workType: 14, status: 'open', createdOn: '2026-12-09', plan: [{ day: '2026-12-11', minutes: 240 }] },

  // The subtasks of the open parents are planned for the next week.
  { key: 'TT-501', title: 'Миграция справочника: часть 1', employee: 0, workType: 11, status: 'open', createdOn: '2026-11-16', parentKey: 'TT-120', plan: [{ day: '2026-12-14', minutes: 240 }] },
  { key: 'TT-502', title: 'Миграция справочника: часть 2', employee: 0, workType: 11, status: 'open', createdOn: '2026-11-16', parentKey: 'TT-120', plan: [{ day: '2026-12-14', minutes: 240 }] },
  { key: 'TT-511', title: 'Интеграция с почтой: часть 1', employee: 1, workType: 12, status: 'open', createdOn: '2026-11-16', parentKey: 'TT-121', plan: [{ day: '2026-12-14', minutes: 240 }] },
  { key: 'TT-512', title: 'Интеграция с почтой: часть 2', employee: 1, workType: 12, status: 'open', createdOn: '2026-11-16', parentKey: 'TT-121', plan: [{ day: '2026-12-14', minutes: 240 }] },

  // The base of the comparison: the previous week.
  { key: 'TT-301', title: 'Аудит журнала', employee: 0, workType: 13, status: 'closed', createdOn: '2026-11-16', closedOn: '2026-11-30', plan: [{ day: '2026-11-30', minutes: 480 }] },
  { key: 'TT-302', title: 'Ретроспектива ноября', employee: 1, workType: 11, status: 'closed', createdOn: '2026-11-16', closedOn: '2026-12-01', plan: [{ day: '2026-12-01', minutes: 480 }] },
  { key: 'TT-303', title: 'Планирование декабря', employee: 2, workType: 12, status: 'closed', createdOn: '2026-11-16', closedOn: '2026-12-02', plan: [{ day: '2026-12-02', minutes: 480 }] },
  { key: 'TT-304', title: 'Обновление справочника', employee: 3, workType: 12, status: 'closed', createdOn: '2026-11-16', closedOn: '2026-12-03', plan: [{ day: '2026-12-03', minutes: 480 }] },
  { key: 'TT-305', title: 'Закрытие года', employee: 4, workType: 12, status: 'closed', createdOn: '2026-11-16', closedOn: '2026-12-04', plan: [{ day: '2026-12-04', minutes: 240 }] },
];

export function makeAnalyticsDemo(): Workspace {
  const employees: Employee[] = PEOPLE.map((p, i) => ({
    id: fixedId(100 + i),
    roleId: fixedId(p.role),
    fullName: p.name,
    color: p.color,
    archivedAt: null,
  }));

  const tasks: Task[] = [];
  const atomics: Atomic[] = [];
  const composites: Composite[] = [];
  const cycles: Cycle[] = [];
  const baselinePeriods: Workspace['baselinePeriods'] = [];
  const frozenDays: Workspace['frozenDays'] = [];
  const events: TaskEvent[] = [];
  const idByKey = new Map<string, ID>();
  let seq = 1;

  const pushEvent = (
    entityKind: string,
    entityId: ID,
    type: string,
    day: DateOnly,
    before: unknown,
    after: unknown,
  ) => {
    const hour = 9 + Math.floor(seq / 60);
    const minute = seq % 60;
    events.push({
      id: fixedId(900000 + seq),
      operationId: fixedId(800000 + seq),
      rev: 1,
      ordinal: seq,
      at: `${day}T${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}:00.000Z`,
      day,
      entityKind,
      entityId,
      type,
      before,
      after,
      meetingId: null,
      comment: null,
    });
    seq += 1;
  };

  // The composite parents of the deadline block.
  PARENTS.forEach((parent, index) => {
    const taskId = fixedId(730000 + index);
    idByKey.set(parent.key, taskId);
    tasks.push({
      id: taskId,
      kind: 'composite',
      parentId: null,
      title: parent.title,
      description: null,
      jiraKey: parent.key,
      position: 100 + index,
      createdAt: '2026-11-16T09:00:00.000Z',
      trashGroupId: null,
    });
    composites.push({
      taskId,
      leadAnalystId: employees[parent.lead].id,
      initialDeadline: parent.initialDeadline,
      deadline: parent.deadline,
      closedOn: parent.closedOn,
      correctedClosedOn: null,
      deadlineAtClose: parent.closedOn ? parent.deadline : null,
    });
    pushEvent('task', taskId, 'created', '2026-11-16', null, { title: parent.title, jiraKey: parent.key });
    if (parent.closedOn) {
      pushEvent('task', taskId, 'closed', parent.closedOn, { closedOn: null }, { closedOn: parent.closedOn });
    }
  });

  // The atomic tasks of the week.
  TASKS.forEach((spec, index) => {
    const taskId = fixedId(700000 + index);
    idByKey.set(spec.key, taskId);
    const employee = employees[spec.employee];
    const closed = spec.status === 'closed';
    const first = spec.plan[0];
    const last = spec.plan[spec.plan.length - 1];
    const period: Period = {
      id: fixedId(720000 + index),
      start: first.day,
      end: last.day,
      workDays: spec.plan.length,
      gapBefore: 0,
    };
    const estimate = spec.plan.reduce((sum, p) => sum + p.minutes, 0);
    const cycleId = fixedId(710000 + index);

    tasks.push({
      id: taskId,
      kind: 'atomic',
      parentId: spec.parentKey ? (idByKey.get(spec.parentKey) ?? null) : null,
      title: spec.title,
      description: null,
      jiraKey: spec.key,
      position: index,
      createdAt: `${spec.createdOn}T08:00:00.000Z`,
      trashGroupId: null,
    });
    atomics.push({
      taskId,
      workTypeId: fixedId(spec.workType),
      status: spec.status,
      firstStartedOn: spec.status === 'open' ? null : first.day,
      firstPlan: [period],
      latestCycleId: cycleId,
    });
    cycles.push({
      id: cycleId,
      taskId,
      sequence: 1,
      employeeId: employee.id,
      estimateMin: estimate,
      requestedDays: null,
      periods: [period],
      openedOn: first.day,
      closedOn: spec.closedOn ?? null,
      frozenAllocation: null,
    });
    baselinePeriods.push({
      taskId,
      employeeId: employee.id,
      start: period.start,
      end: period.end,
      workDays: period.workDays,
      gapBefore: 0,
    });
    // A closed cycle keeps the work of its days in the frozen days.
    if (closed) {
      for (const plan of spec.plan) {
        frozenDays.push({
          cycleId,
          day: plan.day,
          employeeId: employee.id,
          minutes: plan.minutes,
          overflowMin: 0,
          estimatedByDuration: false,
        });
      }
    }
    pushEvent('task', taskId, 'created', spec.createdOn, null, { title: spec.title, jiraKey: spec.key });
    if (spec.pausedOn) {
      pushEvent('atomic', taskId, 'status_changed', spec.pausedOn, { status: 'active' }, { status: 'paused' });
    }
    if (spec.resumedOn) {
      pushEvent('atomic', taskId, 'status_changed', spec.resumedOn, { status: 'paused' }, { status: 'active' });
    }
    if (spec.closedOn) {
      pushEvent('task', taskId, 'closed', spec.closedOn, { closedOn: null }, { closedOn: spec.closedOn });
    }
    if (spec.reopenedOn) {
      pushEvent('task', taskId, 'reopened', spec.reopenedOn, { closedOn: spec.closedOn }, { closedOn: null });
      pushEvent('task', taskId, 'closed', spec.reopenedOn, { closedOn: null }, { closedOn: spec.reopenedOn });
    }
  });

  const absences: Absence[] = [
    {
      id: fixedId(500002),
      employeeId: employees[8].id,
      typeId: fixedId(23),
      start: '2026-12-08',
      end: '2026-12-08',
      comment: 'Отгул',
    },
    {
      id: fixedId(500003),
      employeeId: employees[7].id,
      typeId: fixedId(23),
      start: '2026-12-11',
      end: '2026-12-11',
      comment: 'Отгул',
    },
  ];

  const calendar: WorkCalendar = {
    weeklyMinutes: [480, 480, 480, 480, 480, 0, 0],
    imports: {},
    overrides: {},
    absences: absences.map((a) => ({ ...a })),
  };

  return {
    schemaVersion: 1,
    datasetId: 'ds-analytics-demo',
    generationId: 'gen-analytics-demo',
    rev: 1,
    asOfDay: '2026-12-11',
    calendar,
    settings: {
      jiraBaseUrl: 'https://jira.example',
      trashRetentionDays: 30,
      standardWorkdayMinutes: 480,
      hideChildrenOfDiscussed: false,
    },
    roles: ROLES,
    employees,
    workTypes: WORK_TYPES,
    absenceTypes: [
      { id: fixedId(21), code: 'vacation', name: 'Отпуск', unavailable: true, archivedAt: null },
      { id: fixedId(23), code: 'day_off', name: 'Отгул', unavailable: true, archivedAt: null },
    ],
    tasks,
    atomics,
    composites,
    cycles,
    baselinePeriods,
    frozenDays,
    dependencies: [],
    templates: [],
    templateRows: [],
    templateEdges: [],
    events,
    notes: [],
    meetings: [],
    agendaItems: [],
    deadlineChanges: [
      {
        id: fixedId(770001),
        taskId: fixedId(730000),
        oldDay: '2026-12-04',
        newDay: '2026-12-09',
        comment: 'Согласовали новую дату с заказчиком',
        eventId: fixedId(900001),
      },
      {
        id: fixedId(770002),
        taskId: fixedId(730002),
        oldDay: '2026-12-07',
        newDay: '2026-12-10',
        comment: 'Срок перенесён после переговоров',
        eventId: fixedId(900002),
      },
    ],
    trashGroups: [],
    calendarImports: [],
    absences,
    scheduleConflicts: [],
  };
}
