import { test, expect, type Page } from '@playwright/test';
import { resolve } from 'node:path';
import { ACC, ACCEPTANCE_EXPECTED } from '../tests/fixtures/acceptance';

test.use({ locale: 'ru-RU' });

const calendarFile = resolve(process.cwd(), 'tests/fixtures/calendar/ru-2026.json');
const EMPTY_PROFILE = '/?profile=empty&today=2026-01-12';


/** Открывает пустой тестовый профиль: ни сотрудников, ни задач. */
async function openEmptyProfile(page: Page): Promise<void> {
  await page.goto(EMPTY_PROFILE);
  await expect(page.getByTestId('workspace-demo')).toHaveAttribute('data-people', '0');
  await expect(page.getByTestId('workspace-demo')).toHaveAttribute('data-active', '0');
}

/** Создаёт команду сценария через форму экрана «Команда». */
async function createTeam(page: Page): Promise<void> {
  await page.getByTestId('nav-team').click();
  await expect(page.getByTestId('team-screen')).toBeVisible();
  for (const person of ACC.employees) {
    await page.getByTestId('team-add').click();
    await expect(page.getByTestId('employee-form')).toBeVisible();
    await page.getByTestId('employee-name').fill(person.fullName);
    await page.getByTestId('employee-role').selectOption({ label: person.roleName });
    await page.getByTestId('employee-color').fill(person.color);
    await page.getByTestId('employee-submit').click();
    await expect(page.getByTestId('employee-form')).toHaveCount(0);
  }
  await expect(page.getByTestId('team-count')).toHaveText('3');
}

/** Импортирует календарь РФ и добавляет ручную поправку поверх импорта. */
async function importCalendar(page: Page): Promise<void> {
  await page.getByTestId('nav-settings').click();
  await page.getByTestId('settings-section-calendar').click();
  await expect(page.getByTestId('calendar-screen')).toBeVisible();
  await page.getByTestId('calendar-year').fill('2026');
  await page.getByTestId('calendar-file').setInputFiles(calendarFile);
  await expect(page.getByTestId('calendar-preview')).toBeVisible();
  await page.getByTestId('calendar-apply').click();
  await expect(page.getByTestId('calendar-notice')).toContainText('Календарь загружен');

  await page.getByTestId('calendar-manual-day').fill(ACC.shortDay.day);
  await page.getByTestId('calendar-manual-kind').selectOption(ACC.shortDay.kind);
  await page.getByTestId('calendar-manual-minutes').fill(String(ACC.shortDay.minutes));
  await page.getByTestId('calendar-manual-label').fill(ACC.shortDay.label);
  await page.getByTestId('calendar-manual-save').click();
  await expect(page.getByTestId('calendar-notice')).toContainText('Ручная поправка сохранена');
}

/** Создаёт дерево TT-125 с тремя детьми и двумя связями FS. */
async function createTree(page: Page): Promise<void> {
  await page.getByTestId('nav-planner').click();
  await page.getByTestId('btn-create-task').click();
  await expect(page.getByTestId('create-modal')).toBeVisible();
  await page.getByTestId('quick-to-full').click();
  await expect(page.getByTestId('full-create')).toBeVisible();

  await page.getByTestId('full-title').fill(ACC.tree.title);
  await page.getByTestId('full-jira').fill(ACC.tree.key);
  await page.getByTestId('full-description').fill(ACC.tree.description);

  for (let i = 0; i < ACC.tree.children.length; i += 1) {
    await page.getByTestId('full-add-child').click();
  }
  await expect(page.getByTestId('full-children')).toBeVisible();

  for (const [index, child] of ACC.tree.children.entries()) {
    const localId = `child-${index + 1}`;
    await page.getByTestId(`full-child-title-${localId}`).fill(child.title);
    await page.getByTestId(`full-child-key-${localId}`).fill(child.key);
    await page.getByTestId(`full-child-worktype-${localId}`).selectOption({ label: child.workType });
    await page.getByTestId(`full-child-employee-${localId}`).selectOption({ label: child.employee });
    await page.getByTestId(`full-child-estimate-${localId}`).fill(String(child.estimateMin));
    await page.getByTestId(`full-child-duration-${localId}`).fill(String(child.days));
  }

  // Согласованный срок и ведущий аналитик доступны только у составной задачи.
  await page.getByTestId('full-deadline').fill(ACC.tree.deadline);
  await page.getByTestId('full-lead').selectOption({ label: ACC.tree.lead });

  // Связи FS: первая подзадача → вторая, вторая → третья.
  for (const [pred, succ] of [
    ['child-1', 'child-2'],
    ['child-2', 'child-3'],
  ]) {
    await page.getByTestId('full-edge-pred').selectOption(pred);
    await page.getByTestId('full-edge-succ').selectOption(succ);
    await page.getByTestId('full-edge-add').click();
  }
  await expect(page.getByTestId('full-edge-child-1-child-2')).toBeVisible();
  await expect(page.getByTestId('full-edge-child-2-child-3')).toBeVisible();

  await page.getByTestId('full-submit').click();
  await expect(page.getByTestId('create-modal')).toHaveCount(0);
}

/** Назначает работу: открывает карточку и ставит начало периода. */
async function placeWork(page: Page, key: string, start: string): Promise<void> {
  await page.getByTestId('nav-register').click();
  await expect(page.getByTestId('register-screen')).toBeVisible();
  await page.getByTestId(`register-row-${key}`).dblclick();
  await expect(page.getByTestId('task-modal')).toBeVisible();
  await page.getByTestId('atomic-start').fill(start);
  await expect(page.getByTestId('atomic-plan-empty')).toHaveCount(0);
  await page.getByTestId('task-modal-close').click();
  await expect(page.getByTestId('task-modal')).toHaveCount(0);
}

/** Назначает все три работы сценария. */
async function placeAllWorks(page: Page): Promise<void> {
  for (const child of ACC.tree.children) {
    await placeWork(page, child.key, child.start);
  }
}

/** Отпуск исполнителя: пересчёт расписания переносит только его работу. */
async function applyVacation(page: Page): Promise<void> {
  await page.getByTestId('nav-team').click();
  await page.getByTestId('team-import-toggle').click();
  await expect(page.getByTestId('absence-import')).toBeVisible();
  await page
    .getByTestId('absence-text')
    .fill(`${ACC.vacation.employee};${ACC.vacation.start};${ACC.vacation.end};${ACC.vacation.typeCode};`);
  await page.getByTestId('absence-text').blur();
  await expect(page.getByTestId('absence-preview')).toBeVisible();
  // Пересчёт расписания показывает, что переносится только работа Сидорова.
  await expect(page.getByTestId('schedule-conflicts')).toContainText('Сидоров Алексей');
  await page.getByTestId('absence-apply').click();
  await expect(page.getByTestId('absence-notice')).toContainText('Отсутствия сохранены');
}

/** Полный сценарий до назначения работ включительно. */
async function prepareScenario(page: Page): Promise<void> {
  await openEmptyProfile(page);
  await createTeam(page);
  await importCalendar(page);
  await createTree(page);
  await placeAllWorks(page);
}

/** Проведение встречи в двух этапах. */
async function conductDaily(page: Page): Promise<void> {
  await page.getByTestId('nav-daily').click();
  await expect(page.getByTestId('daily-screen')).toBeVisible();
  await page.getByTestId('daily-discuss-TT-125').click();
  await expect(page.getByTestId('daily-discuss-TT-125')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('daily-progress')).toContainText('Этап 1: 1 из 1');
  await page.getByTestId('daily-stage-employee').click();
  await expect(page.getByTestId('daily-employee-stage')).toBeVisible();
  await expect(page.getByTestId('daily-item-TT-127')).toBeVisible();
  await expect(page.getByTestId('daily-item-TT-128')).toBeVisible();
  await page.getByTestId('daily-notes').fill(ACC.meetingNotes);
  await page.getByTestId('daily-finish').click();
  await expect(page.getByTestId('meeting-snapshot')).toBeVisible();
}

/** Проверяет планы работ на сетке планировщика. */
async function barPeriod(page: Page, key: string): Promise<{ start: string; end: string }> {
  const bar = page.locator(`.task-bar[data-task-key="${key}"]`).first();
  await expect(bar).toBeVisible();
  return {
    start: (await bar.getAttribute('data-start')) ?? '',
    end: (await bar.getAttribute('data-end')) ?? '',
  };
}

/** Открывает карточку задачи в реестре. */
async function openCard(page: Page, key: string): Promise<void> {
  await page.getByTestId('nav-register').click();
  await expect(page.getByTestId('register-screen')).toBeVisible();
  await page.getByTestId(`register-row-${key}`).dblclick();
  await expect(page.getByTestId('task-modal')).toBeVisible();
}

test('T38 the empty profile has neither people nor tasks', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openEmptyProfile(page);
  await page.getByTestId('nav-team').click();
  await expect(page.getByTestId('team-count')).toHaveText('0');
  await page.getByTestId('nav-register').click();
  await expect(page.getByTestId('register-empty')).toBeVisible();
});

test('T38 the team, the calendar and the tree TT-125 are created through the interface', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openEmptyProfile(page);
  await createTeam(page);
  await importCalendar(page);
  await createTree(page);

  // Дерево видно в реестре вместе с детьми.
  await page.getByTestId('nav-register').click();
  await expect(page.getByTestId('register-row-TT-125')).toBeVisible();
  await expect(page.getByTestId('register-row-TT-126')).toBeVisible();
  await expect(page.getByTestId('register-row-TT-127')).toBeVisible();
  await expect(page.getByTestId('register-row-TT-128')).toBeVisible();
  await expect(page.getByTestId('workspace-demo')).toHaveAttribute('data-people', '3');
});

test('T38 the three periods intersect on 13 January', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await prepareScenario(page);

  await page.getByTestId('nav-planner').click();
  expect(await barPeriod(page, 'TT-126')).toEqual(ACCEPTANCE_EXPECTED.periodsAfterPlacement['TT-126']);
  expect(await barPeriod(page, 'TT-127')).toEqual(ACCEPTANCE_EXPECTED.periodsAfterPlacement['TT-127']);
  expect(await barPeriod(page, 'TT-128')).toEqual(ACCEPTANCE_EXPECTED.periodsAfterPlacement['TT-128']);
  // Работа, начатая 7 января (праздник), начинается в первый рабочий день.
  expect(ACCEPTANCE_EXPECTED.periodsAfterPlacement['TT-126'].start).toBe('2026-01-09');
});

test('T38 the vacation moves only the work of its owner', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await prepareScenario(page);
  await applyVacation(page);

  await page.getByTestId('nav-planner').click();
  expect(await barPeriod(page, 'TT-127')).toEqual({
    start: ACCEPTANCE_EXPECTED.movedPeriod.start,
    end: ACCEPTANCE_EXPECTED.movedPeriod.end,
  });
  // Остальные работы остались на месте.
  expect(await barPeriod(page, 'TT-126')).toEqual(ACCEPTANCE_EXPECTED.keptPeriods['TT-126']);
  expect(await barPeriod(page, 'TT-128')).toEqual(ACCEPTANCE_EXPECTED.keptPeriods['TT-128']);
});

test('T38 the daily is conducted in both stages and the snapshot matches the written numbers', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await prepareScenario(page);
  await applyVacation(page);
  await conductDaily(page);

  await expect(page.getByTestId('snapshot-parents')).toHaveText(String(ACCEPTANCE_EXPECTED.meeting.parents));
  await expect(page.getByTestId('snapshot-progress')).toHaveText('0 из 3 (0%)');
  await expect(page.getByTestId('snapshot-discussed')).toHaveText(String(ACCEPTANCE_EXPECTED.meeting.discussed));
  await expect(page.getByTestId('snapshot-employees')).toHaveText(String(ACCEPTANCE_EXPECTED.meeting.employees));

  // Markdown снимка встречи совпадает с заранее выписанным.
  const markdown = (await page.getByTestId('snapshot-markdown').textContent()) ?? '';
  expect(markdown).toContain(ACCEPTANCE_EXPECTED.markdown.heading);
  expect(markdown).toContain(ACCEPTANCE_EXPECTED.markdown.stage1);
  expect(markdown).toContain(ACCEPTANCE_EXPECTED.markdown.stage2);
  expect(markdown).toContain(ACCEPTANCE_EXPECTED.markdown.decision);
  for (const line of ACCEPTANCE_EXPECTED.markdown.statistics) {
    expect(markdown).toContain(line);
  }
});

test('T38 the acceptance path: reopened work, actual date and the report with the written numbers', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await prepareScenario(page);
  await applyVacation(page);

  // Согласованный срок родителя меняется один раз.
  await openCard(page, 'TT-125');
  await page.getByTestId('header-deadline-edit').click();
  await page.getByTestId('deadline-new').fill(ACC.tree.renegotiatedDeadline);
  await page.getByTestId('deadline-comment').fill(ACC.tree.deadlineComment);
  await page.getByTestId('deadline-confirm').click();
  await expect(page.getByTestId('header-deadline')).toContainText('30.01.2026');
  await page.getByTestId('task-modal-close').click();

  await conductDaily(page);

  // Разработка закрывается, открывается повторно и закрывается снова.
  await openCard(page, 'TT-127');
  await page.getByTestId('atomic-status').selectOption('closed');
  await expect(page.getByTestId('atomic-status')).toHaveValue('closed');
  await page.getByTestId('atomic-status').selectOption('open');
  await expect(page.getByTestId('atomic-status')).toHaveValue('open');
  // Повторный цикл получает свою оценку и назначается заново.
  await page.getByTestId('atomic-estimate').fill(String(ACC.reopenEstimateMin));
  await page.getByTestId('atomic-estimate').blur();
  await page.getByTestId('atomic-employee').selectOption({ label: ACC.vacation.employee });
  await page.getByTestId('atomic-start').fill(ACC.reopenStart);
  await expect(page.getByTestId('atomic-plan-empty')).toHaveCount(0);
  await page.getByTestId('atomic-status').selectOption('closed');
  await expect(page.getByTestId('atomic-status')).toHaveValue('closed');
  await page.getByTestId('task-modal-close').click();

  // Остальные работы закрываются, родитель закрывается сам.
  for (const key of ['TT-126', 'TT-128']) {
    await openCard(page, key);
    await page.getByTestId('atomic-status').selectOption('closed');
    await expect(page.getByTestId('atomic-status')).toHaveValue('closed');
    await page.getByTestId('task-modal-close').click();
  }

  // Фактическая дата закрытия родителя исправляется.
  await openCard(page, 'TT-125');
  await expect(page.getByTestId('header-actual-closed')).toContainText('12.01.2026');
  await page.getByTestId('header-closed-on-edit').click();
  await page.getByTestId('header-closed-on-input').fill(ACC.closedOn);
  await page.getByTestId('header-closed-on-save').click();
  await expect(page.getByTestId('header-actual-closed')).toContainText('20.01.2026');
  await page.getByTestId('task-modal-close').click();

  // Отчёт о сроках и загрузке совпадает с заранее выписанными числами.
  await page.getByTestId('nav-analytics').click();
  await expect(page.getByTestId('analytics-screen')).toBeVisible();
  await page.getByTestId('analytics-period-from').fill(ACC.reportPeriod.from);
  await page.getByTestId('analytics-period-to').fill(ACC.reportPeriod.to);
  await expect(page.getByTestId('deadline-row-TT-125')).toContainText('23.01.2026');
  await expect(page.getByTestId('deadline-row-TT-125')).toContainText('30.01.2026');
  await expect(page.getByTestId('deadline-row-TT-125')).toContainText('20.01.2026');
  await expect(page.getByTestId('deadlines-changes')).toContainText('Пересогласований: 1');
  await expect(page.getByTestId('deadlines-changes')).toContainText('средний сдвиг 5 раб. дн.');
  await expect(page.getByTestId('deadlines-overdue')).toContainText('Просрочено: 0');
  await expect(page.getByTestId('deadlines-at-risk')).toContainText('В зоне риска: 0');
  // 1920 минут из 8880 — 32 часа из 148 часов, 22 %.
  await expect(page.getByTestId('analytics-load-hours')).toContainText('Загрузка по часам 32 из 148 ч · 22%');
  await expect(page.getByTestId('analytics-above-norm')).toContainText('Выше нормы 0 из 3 сотрудников');
});

test('T38 the export lists the files and the CSV matches the written numbers', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await prepareScenario(page);
  await applyVacation(page);

  await page.getByTestId('nav-analytics').click();
  await page.getByTestId('analytics-period-from').fill(ACC.reportPeriod.from);
  await page.getByTestId('analytics-period-to').fill(ACC.reportPeriod.to);
  await page.getByTestId('analytics-export').click();
  await expect(page.getByTestId('export-dialog')).toBeVisible();

  // XLSX собирается в настольном приложении, в браузере предлагается CSV.
  await page.getByTestId('export-format').selectOption('xlsx');
  await expect(page.getByTestId(`export-file-${ACCEPTANCE_EXPECTED.export.xlsxFile}`)).toBeVisible();
  await page.getByTestId('export-format').selectOption('csv');
  for (const name of ACCEPTANCE_EXPECTED.export.csvFiles) {
    await expect(page.getByTestId(`export-file-${name}`)).toBeVisible();
  }

  const downloads: Array<{ suggestedFilename: () => string; path: () => Promise<string | null> }> = [];
  page.on('download', (download) => {
    downloads.push(download);
  });
  await page.getByTestId('export-confirm').click();
  await expect.poll(() => downloads.length).toBe(ACCEPTANCE_EXPECTED.export.csvFiles.length);
  // Порядок событий скачивания не гарантирован — сравниваем набор имён.
  expect(downloads.map((d) => d.suggestedFilename()).sort()).toEqual(
    [...ACCEPTANCE_EXPECTED.export.csvFiles].sort(),
  );
});

// ---------- Нагрузка на 10 сотрудниках и 100 активных задачах ----------

function fixedId(n: number): string {
  return `00000000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`;
}

const SIDEROV = fixedId(100 + 3);

/** Центрирует строку сотрудника по вертикали внутри сетки. */
async function centerRow(page: Page, employeeId: string): Promise<void> {
  const grid = page.getByTestId('grid-scroll');
  const row = page.getByTestId(`employee-row-${employeeId}`);
  const gb = await grid.boundingBox();
  const rb = await row.boundingBox();
  if (!gb || !rb) throw new Error(`нет строки ${employeeId}`);
  const headerH = 54;
  const targetY = gb.y + headerH + (gb.height - headerH) / 2;
  const dy = rb.y + rb.height / 2 - targetY;
  if (Math.abs(dy) > 2) {
    await grid.evaluate((el, delta) => {
      el.scrollTop = Math.max(0, el.scrollTop + delta);
    }, dy);
    await page.waitForTimeout(30);
  }
}

/** Точка внутри ячейки сотрудника и дня. */
async function cellPoint(page: Page, employeeId: string, day: string): Promise<{ x: number; y: number }> {
  await centerRow(page, employeeId);
  const grid = page.getByTestId('grid-scroll');
  const col = page.getByTestId(`employee-track-${employeeId}`).locator(`.day-col[data-day="${day}"]`);
  const gb = await grid.boundingBox();
  const cb = await col.boundingBox();
  if (!gb || !cb) throw new Error(`нет ячейки ${employeeId} ${day}`);
  const x = cb.x + cb.width / 2;
  const minY = gb.y + 60;
  const maxY = gb.y + gb.height - 42;
  const y = Math.min(Math.max(cb.y + Math.min(cb.height / 2, 80), minY), maxY);
  return { x, y };
}

/** Число рабочих дней (понедельник–пятница) между двумя датами. */
function workingDaysBetween(from: string, to: string): number {
  let count = 0;
  for (let day = Date.parse(`${from}T00:00:00Z`); day <= Date.parse(`${to}T00:00:00Z`); day += 86400000) {
    const weekday = new Date(day).getUTCDay();
    if (weekday !== 0 && weekday !== 6) count += 1;
  }
  return count;
}

async function drag(page: Page, from: { x: number; y: number }, to: { x: number; y: number }): Promise<void> {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y);
  await page.waitForTimeout(30);
  await page.mouse.up();
}

test('T38 the drag and the input keep the commands at ten employees and a hundred tasks', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  const demo = page.getByTestId('workspace-demo');
  await expect(demo).toHaveAttribute('data-people', '10');
  await expect(demo).toHaveAttribute('data-active', '100');
  const opsBefore = Number((await demo.getAttribute('data-ops')) ?? '0');

  // Перенос полосы: одна команда, все периоды цикла едут целиком.
  const target = await cellPoint(page, SIDEROV, '2026-12-14');
  const bar = page.locator('.task-bar[data-task-key="TT-127"]').first();
  await expect(bar).toBeVisible();
  const startBefore = (await bar.getAttribute('data-start')) ?? '';
  const endBefore = (await bar.getAttribute('data-end')) ?? '';
  // Рамка полосы снимается после центрирования строки: иначе она уезжает под указатель.
  const box = await bar.boundingBox();
  if (!box) throw new Error('нет полосы TT-127');
  await drag(page, { x: box.x + box.width / 2, y: box.y + box.height / 2 }, { x: target.x, y: box.y + box.height / 2 });
  const moved = page.locator('.task-bar[data-task-key="TT-127"]').first();
  await expect(moved).toBeVisible();
  const startAfter = (await moved.getAttribute('data-start')) ?? '';
  const endAfter = (await moved.getAttribute('data-end')) ?? '';
  // Полоса сдвинулась, её рабочая длина не изменилась.
  expect(startAfter).not.toBe(startBefore);
  expect(endAfter).not.toBe(endBefore);
  expect(workingDaysBetween(startAfter, endAfter)).toBe(workingDaysBetween(startBefore, endBefore));
  await expect.poll(async () => Number((await demo.getAttribute('data-ops')) ?? '0')).toBe(opsBefore + 1);

  // Ввод в реестре: одна команда на изменение поля.
  await page.getByTestId('nav-register').click();
  await page.getByTestId('register-title-TT-127').locator('.register-title-text').dblclick();
  const input = page.getByTestId('register-title-input');
  await input.fill('Реализация SMTP-коннектора (правка)');
  await input.blur();
  await expect.poll(async () => Number((await demo.getAttribute('data-ops')) ?? '0')).toBe(opsBefore + 2);
  await expect(page.getByTestId('register-title-TT-127')).toContainText('(правка)');
});

test('T38 the visual sheets of the acceptance are taken at 1440 by 900', async ({ page, browserName }, testInfo) => {
  const sheet = (name: string) => testInfo.outputPath(`visuals-${browserName}`, name);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  await expect(page.getByTestId('planner')).toBeVisible();

  // Геометрия и подписи D3–D4 проверяются отдельно от снимков (#55).
  await expect(page.getByTestId('planner-title')).toHaveText('Ноябрь — декабрь 2026');
  const plannerGeometry = await page.evaluate(() => {
    const root = document.querySelector('[data-testid="planner"]') as HTMLElement;
    const grid = document.querySelector('[data-testid="grid-scroll"]') as HTMLElement;
    const rows = [...document.querySelectorAll('.employee-row')].map((row) => ({
      lanes: Number((row as HTMLElement).dataset.lanes),
      height: row.getBoundingClientRect().height,
    }));
    return {
      overflow: root.scrollWidth - root.clientWidth,
      rows,
      gridWidth: grid?.getBoundingClientRect().width ?? 0,
      gridRight: grid?.getBoundingClientRect().right ?? 0,
    };
  });
  expect(plannerGeometry.overflow).toBeLessThanOrEqual(1);
  expect(plannerGeometry.rows.length).toBeGreaterThan(0);
  for (const row of plannerGeometry.rows) {
    expect(row.height).toBeCloseTo(Math.max(56, row.lanes * 24), 0);
  }
  expect(plannerGeometry.gridWidth).toBeGreaterThan(600);
  expect(plannerGeometry.gridRight).toBeLessThanOrEqual(1440);
  await page.screenshot({ path: sheet('01-planner-panel-bottom.png') });

  // Планировщик при прокрутке и с панелью справа.
  await page.getByTestId('grid-scroll').evaluate((el) => {
    el.scrollLeft = 600;
    el.scrollTop = 120;
  });
  await page.waitForTimeout(100);
  await page.screenshot({ path: sheet('02-planner-scrolled.png') });
  await page.getByTestId('backlog-position-toggle').click();
  await page.waitForTimeout(100);
  await page.screenshot({ path: sheet('03-planner-panel-right.png') });

  // Реестр с панелью и без.
  await page.getByTestId('nav-register').click();
  await expect(page.getByTestId('register-details')).toBeVisible();
  await expect(page.getByTestId('register-grid')).toHaveAttribute('data-compact', 'false');
  const registerGeometry = await page.evaluate(() => {
    const grid = document.querySelector('[data-testid="register-grid"]') as HTMLElement;
    const row = document.querySelector('.register-data-row') as HTMLElement;
    const titleCell = document.querySelector('[data-testid="register-title-TT-130"]') as HTMLElement;
    const actionsCell = document.querySelector(
      '[data-testid="register-row-TT-130"] [role="gridcell"]:last-child',
    ) as HTMLElement;
    const edit = document.querySelector('[data-testid="register-edit-TT-130"]')!.getBoundingClientRect();
    const remove = document.querySelector('[data-testid="register-delete-TT-130"]')!.getBoundingClientRect();
    const cell = actionsCell.getBoundingClientRect();
    const gridRect = grid.getBoundingClientRect();
    return {
      rowHeight: row?.getBoundingClientRect().height ?? 0,
      titleWidth: titleCell?.getBoundingClientRect().width ?? 0,
      cell: { left: cell.left, right: cell.right, width: cell.width },
      edit: { left: edit.left, right: edit.right },
      remove: { left: remove.left, right: remove.right },
      gridRight: gridRect.right,
    };
  });
  expect(registerGeometry.rowHeight).toBe(27);
  expect(registerGeometry.titleWidth).toBeGreaterThanOrEqual(180);
  expect(registerGeometry.cell.width).toBeGreaterThanOrEqual(78);
  for (const button of [registerGeometry.edit, registerGeometry.remove]) {
    expect(button.left).toBeGreaterThanOrEqual(registerGeometry.cell.left - 0.5);
    expect(button.right).toBeLessThanOrEqual(registerGeometry.cell.right + 0.5);
    expect(button.right).toBeLessThanOrEqual(registerGeometry.gridRight + 0.5);
  }
  await page.screenshot({ path: sheet('04-register-with-panel.png') });
  await page.getByTestId('register-panel-toggle').click();
  await expect(page.getByTestId('register-details')).toHaveCount(0);
  await page.screenshot({ path: sheet('05-register-without-panel.png') });

  // Карточка задачи.
  await page.getByTestId('register-row-TT-127').dblclick();
  await expect(page.getByTestId('task-modal')).toBeVisible();
  await page.screenshot({ path: sheet('06-task-card.png') });
  await page.getByTestId('task-modal-close').click();

  // Профиль сотрудника.
  await page.getByTestId('nav-team').click();
  await expect(page.getByTestId('team-profile')).toBeVisible();
  await page.screenshot({ path: sheet('07-profile.png') });

  // Оба этапа встречи.
  await page.getByTestId('nav-daily').click();
  await expect(page.getByTestId('daily-analyst-stage')).toBeVisible();
  await page.screenshot({ path: sheet('08-daily-stage-1.png') });
  await page.getByTestId('daily-stage-employee').click();
  await expect(page.getByTestId('daily-employee-stage')).toBeVisible();
  await page.screenshot({ path: sheet('09-daily-stage-2.png') });

  // Дашборд и настройки.
  await page.getByTestId('nav-analytics').click();
  await expect(page.getByTestId('analytics-screen')).toBeVisible();
  await expect(page.getByTestId('analytics-period')).toContainText('7–13 декабря 2026');
  await expect(page.getByTestId('totals-period')).toContainText('Период: 7–13 декабря 2026');
  await expect(page.getByTestId('timeline-title')).toContainText('7–13 декабря 2026');
  const analyticsGeometry = await page.evaluate(() => {
    const screen = document.querySelector('[data-testid="analytics-screen"]') as HTMLElement;
    const labels = [...document.querySelectorAll('[data-testid="timeline-x-label"]')].map((node) => {
      const rect = node.getBoundingClientRect();
      return { left: rect.left, right: rect.right, width: rect.width };
    });
    return {
      overflow: screen.scrollWidth - screen.clientWidth,
      labels,
      ticks: [...document.querySelectorAll('[data-testid="timeline-tick"]')].map((node) => node.textContent ?? ''),
    };
  });
  expect(analyticsGeometry.overflow).toBeLessThanOrEqual(1);
  expect(analyticsGeometry.labels.length).toBeGreaterThan(0);
  for (const label of analyticsGeometry.labels) expect(label.width).toBeGreaterThan(0);
  for (let i = 1; i < analyticsGeometry.labels.length; i += 1) {
    expect(analyticsGeometry.labels[i].left).toBeGreaterThanOrEqual(analyticsGeometry.labels[i - 1].right);
  }
  expect(analyticsGeometry.ticks[0]).toBe('0');
  await page.screenshot({ path: sheet('10-dashboard.png') });
  await page.getByTestId('nav-settings').click();
  await expect(page.getByTestId('settings-screen')).toBeVisible();
  await page.screenshot({ path: sheet('11-settings.png') });
});

test('T38 the phone sheet is taken at 390 by 844', async ({ page, browserName }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/?phone=1');
  await expect(page.getByTestId('phone-root')).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath(`visuals-${browserName}`, '12-phone.png') });
});
