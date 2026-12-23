/**
 * Пустой тестовый профиль стенда (T38).
 *
 * Только для разработки и проверок: справочники и календарь совпадают со
 * свежей базой приложения (`src-tauri/src/db/migrate.rs::seed_defaults`), но
 * сотрудников, задач и встреч нет — их создаёт сценарий приёмки.
 */
import type { AbsenceType, DateOnly, Role, Workspace, WorkType } from '../domain/model';

export const EMPTY_ROLE_IDS = {
  teamlead: '11111111-1111-4111-8111-000000000001',
  analyst: '11111111-1111-4111-8111-000000000002',
  developer: '11111111-1111-4111-8111-000000000003',
  qa: '11111111-1111-4111-8111-000000000004',
} as const;

export const EMPTY_WORK_TYPE_IDS = {
  analytics: '22222222-2222-4222-8222-000000000001',
  development: '22222222-2222-4222-8222-000000000002',
  testing: '22222222-2222-4222-8222-000000000003',
  review: '22222222-2222-4222-8222-000000000004',
  other: '22222222-2222-4222-8222-000000000005',
} as const;

export const EMPTY_ABSENCE_TYPE_IDS = {
  vacation: '33333333-3333-4333-8333-000000000001',
  sick_leave: '33333333-3333-4333-8333-000000000002',
  day_off: '33333333-3333-4333-8333-000000000003',
  trip: '33333333-3333-4333-8333-000000000004',
  other: '33333333-3333-4333-8333-000000000005',
} as const;

const ROLES: Role[] = [
  { id: EMPTY_ROLE_IDS.teamlead, name: 'Тимлид', color: '#A78BFA', archivedAt: null },
  { id: EMPTY_ROLE_IDS.analyst, name: 'Аналитик', color: '#F59799', archivedAt: null },
  { id: EMPTY_ROLE_IDS.developer, name: 'Разработчик', color: '#66C58B', archivedAt: null },
  { id: EMPTY_ROLE_IDS.qa, name: 'QA', color: '#EDCA5A', archivedAt: null },
];

const WORK_TYPES: WorkType[] = [
  { id: EMPTY_WORK_TYPE_IDS.analytics, name: 'Аналитика', color: '#F59799', archivedAt: null },
  { id: EMPTY_WORK_TYPE_IDS.development, name: 'Разработка', color: '#66C58B', archivedAt: null },
  { id: EMPTY_WORK_TYPE_IDS.testing, name: 'Тестирование', color: '#EDCA5A', archivedAt: null },
  { id: EMPTY_WORK_TYPE_IDS.review, name: 'Ревью', color: '#356AB3', archivedAt: null },
  { id: EMPTY_WORK_TYPE_IDS.other, name: 'Прочее', color: '#98A6B6', archivedAt: null },
];

const ABSENCE_TYPES: AbsenceType[] = [
  { id: EMPTY_ABSENCE_TYPE_IDS.vacation, code: 'vacation', name: 'Отпуск', unavailable: true, archivedAt: null },
  { id: EMPTY_ABSENCE_TYPE_IDS.sick_leave, code: 'sick_leave', name: 'Больничный', unavailable: true, archivedAt: null },
  { id: EMPTY_ABSENCE_TYPE_IDS.day_off, code: 'day_off', name: 'Отгул', unavailable: true, archivedAt: null },
  { id: EMPTY_ABSENCE_TYPE_IDS.trip, code: 'trip', name: 'Командировка', unavailable: true, archivedAt: null },
  { id: EMPTY_ABSENCE_TYPE_IDS.other, code: 'other', name: 'Другое', unavailable: false, archivedAt: null },
];

/** Дата по умолчанию пустого профиля: понедельник. */
export const EMPTY_PROFILE_DAY = '2026-03-02';

export function makeEmptyWorkspace(today: DateOnly = EMPTY_PROFILE_DAY): Workspace {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(today)) throw new Error('today must be DateOnly');
  return {
    schemaVersion: 1,
    datasetId: '44444444-4444-4444-8444-000000000001',
    generationId: '44444444-4444-4444-8444-000000000002',
    rev: 0,
    asOfDay: today,
    calendar: {
      weeklyMinutes: [480, 480, 480, 480, 480, 0, 0],
      imports: {},
      overrides: {},
      absences: [],
    },
    settings: {
      jiraBaseUrl: '',
      trashRetentionDays: 30,
      standardWorkdayMinutes: 480,
      hideChildrenOfDiscussed: true,
    },
    roles: ROLES.map((r) => ({ ...r })),
    employees: [],
    workTypes: WORK_TYPES.map((w) => ({ ...w })),
    absenceTypes: ABSENCE_TYPES.map((a) => ({ ...a })),
    tasks: [],
    atomics: [],
    composites: [],
    cycles: [],
    baselinePeriods: [],
    frozenDays: [],
    dependencies: [],
    templates: [],
    templateRows: [],
    templateEdges: [],
    events: [],
    notes: [],
    meetings: [],
    agendaItems: [],
    deadlineChanges: [],
    trashGroups: [],
    calendarImports: [],
    absences: [],
    scheduleConflicts: [],
  };
}
