import { test, expect, type Locator, type Page } from '@playwright/test';

function fixedId(n: number): string {
  return `00000000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`;
}

const EMP = (i: number) => fixedId(100 + i);
const IVANOV = EMP(0);
const SIDEROV = EMP(3);
const SMIRNOV = EMP(4);
const SOKOLOVA = EMP(7);
const TT125_ID = fixedId(200001);
const TT128_ID = fixedId(202603);

function bar(page: Page, key: string, start?: string): Locator {
  const selector = start
    ? `.task-bar[data-task-key="${key}"][data-start="${start}"]`
    : `.task-bar[data-task-key="${key}"]`;
  return page.locator(selector).first();
}

/** Center the employee row vertically inside the grid viewport (keeps horizontal scroll). */
async function centerRow(page: Page, employeeId: string): Promise<void> {
  const grid = page.getByTestId('grid-scroll');
  const row = page.getByTestId(`employee-row-${employeeId}`);
  const gb = await grid.boundingBox();
  const rb = await row.boundingBox();
  if (!gb || !rb) throw new Error(`no row ${employeeId}`);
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

/** Point inside the grid cell for the employee/day, away from auto-scroll margins. */
async function cellPoint(page: Page, employeeId: string, day: string): Promise<{ x: number; y: number }> {
  await centerRow(page, employeeId);
  const grid = page.getByTestId('grid-scroll');
  const col = page.getByTestId(`employee-track-${employeeId}`).locator(`.day-col[data-day="${day}"]`);
  const gb = await grid.boundingBox();
  const cb = await col.boundingBox();
  if (!gb || !cb) throw new Error(`no cell ${employeeId} ${day}`);
  const x = cb.x + cb.width / 2;
  const minY = gb.y + 60;
  const maxY = gb.y + gb.height - 42;
  const y = Math.min(Math.max(cb.y + Math.min(cb.height / 2, 80), minY), maxY);
  return { x, y };
}

async function drag(
  page: Page,
  from: { x: number; y: number },
  to: { x: number; y: number },
  during?: () => Promise<void>,
): Promise<void> {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  // Jump straight to the target so crossing the grid edge does not trigger auto-scroll.
  await page.mouse.move(to.x, to.y);
  await page.waitForTimeout(30);
  if (during) await during();
  await page.mouse.up();
}

async function centerOf(locator: Locator): Promise<{ x: number; y: number }> {
  const box = await locator.boundingBox();
  if (!box) throw new Error('element has no bounding box');
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

test('T19 review the profile link opens the planner, highlights the employee row and scrolls it into view', async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 640 });
  await page.goto('/');
  await page.getByTestId('nav-team').click();
  await page.getByTestId('team-list').getByRole('button', { name: /Лебедева/ }).click();
  await expect(page.getByTestId('profile-name')).toContainText('Лебедева');
  await page.getByTestId('profile-to-planner').click();

  await expect(page.getByTestId('planner')).toBeVisible();
  await expect(page.getByTestId('team-screen')).toHaveCount(0);
  const novikovaId = EMP(9);
  const row = page.getByTestId(`employee-row-${novikovaId}`);
  await expect(row).toBeVisible();
  await expect(row).toHaveClass(/is-selected/);
  await expect(row).toHaveAttribute('data-selected', 'true');

  // The selected row is scrolled into the visible part of the grid.
  await expect
    .poll(async () => {
      const grid = await page.getByTestId('grid-scroll').boundingBox();
      const box = await row.boundingBox();
      if (!grid || !box) return false;
      const headerH = 54;
      const top = grid.y + headerH;
      const bottom = grid.y + grid.height;
      return box.y >= top - 1 && box.y + box.height <= bottom + 1;
    })
    .toBe(true);
});

test('T19 full dataset: grouped backlog, utilization, labels, tooltip and legend', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  const demo = page.getByTestId('workspace-demo');
  await expect(demo).toHaveAttribute('data-people', '10');
  await expect(demo).toHaveAttribute('data-active', '100');

  // Partially planned parent TT-125 shows only its free child TT-128; closed works are hidden.
  const search = page.getByTestId('backlog-search');
  await search.fill('TT-125');
  const group = page.getByTestId(`backlog-group-${TT125_ID}`);
  await expect(group).toBeVisible();
  await expect(group.locator('.backlog-group-label')).toHaveText('TT-125 Интеграция с корпоративной почтой');
  await expect(group.locator('.backlog-item')).toHaveCount(1);
  await expect(group.getByTestId(`backlog-item-${TT128_ID}`)).toContainText('TT-128');
  await expect(group).not.toContainText('TT-126');
  await expect(group).not.toContainText('TT-127');
  await expect(page.locator('.backlog-count')).toHaveText('1');

  await search.fill('TT-230');
  await expect(page.locator('.backlog-item')).toHaveCount(0);
  await expect(page.getByTestId('backlog-scroll')).toContainText('Все работы запланированы');

  await search.fill('Интеграционное');
  await expect(page.locator('.backlog-item')).toHaveCount(1);
  await expect(page.getByTestId(`backlog-item-${TT128_ID}`)).toBeVisible();
  await search.fill('');
  await expect(page.locator('.backlog-item').first()).toBeVisible();

  // Search and filters (work type and employee) narrow the panel.
  await page.getByTestId('btn-filters').click();
  await expect(page.getByTestId('backlog-filters')).toBeVisible();
  await page.getByTestId('backlog-filter-worktype').selectOption({ label: 'Тестирование' });
  const metas = page.locator('.backlog-item-meta');
  await expect.poll(() => metas.count()).toBeGreaterThan(0);
  for (let i = 0; i < (await metas.count()); i++) {
    expect(await metas.nth(i).textContent()).toContain('Тестирование');
  }
  await page.getByTestId('backlog-filter-employee').selectOption({ label: 'Соколова Елена' });
  await expect(page.getByTestId(`backlog-item-${TT128_ID}`)).toBeVisible();
  const filteredItems = page.locator('.backlog-item');
  await expect.poll(() => filteredItems.count()).toBeGreaterThan(0);
  for (let i = 0; i < (await filteredItems.count()); i++) {
    expect(await filteredItems.nth(i).getAttribute('title')).toContain('Соколова Елена');
  }
  await page.getByTestId('backlog-filter-employee').selectOption({ label: 'Иванов Илья' });
  await expect(page.getByTestId(`backlog-item-${TT128_ID}`)).toHaveCount(0);
  await page.getByTestId('backlog-filter-employee').selectOption({ label: 'Все сотрудники' });
  await page.getByTestId('backlog-filter-worktype').selectOption({ label: 'Все типы' });
  await page.getByTestId('btn-filters').click();
  await expect(page.getByTestId('backlog-filters')).toHaveCount(0);

  // C5 utilization: Сидоров is overloaded for the visible range.
  const siderovName = page.getByTestId(`employee-name-${SIDEROV}`);
  expect(Number(await siderovName.getAttribute('data-overload-min'))).toBeGreaterThan(0);
  await expect(siderovName).toHaveAttribute('title', /План .* из .* · перегрузка/);

  // Bar label gives priority to its own key; hover shows the parent description and child details.
  const bar127 = bar(page, 'TT-127');
  await bar127.scrollIntoViewIfNeeded();
  await expect(bar127).toHaveText('TT-127');
  await bar127.hover();
  const tooltip = page.getByTestId('bar-tooltip');
  await expect(tooltip).toBeVisible();
  await expect(tooltip).toContainText('TT-127 Реализация SMTP-коннектора');
  await expect(tooltip).toContainText('Родитель: TT-125 Интеграция с корпоративной почтой');
  await expect(tooltip).toContainText('Описание родителя: Обмен письмами и календарём между порталом и почтовым сервером заказчика.');
  await expect(tooltip).toContainText('Тип работы: Разработка');
  await expect(tooltip).toContainText('Статус: В работе');
  await expect(tooltip).toContainText('Оценка: 16 ч');
  await expect(tooltip).toContainText('Исполнитель: Сидоров Алексей');
  await expect(tooltip).toContainText('Период: 09.12.2026–11.12.2026 (3 раб. дн.)');
  const rawTitle = await bar127.getAttribute('title');
  expect(rawTitle).toContain('Родитель: TT-125');
  await page.mouse.move(4, 4);

  // Legend covers every colour meaning and the conditional current day.
  const legend = page.getByTestId('planner-legend');
  await expect(legend).toBeVisible();
  for (const [id, text] of [
    ['legend-open', 'Открыта'],
    ['legend-analyst', 'Аналитика'],
    ['legend-dev', 'Разработка'],
    ['legend-test', 'Тестирование'],
    ['legend-review', 'Ревью'],
    ['legend-paused', 'На паузе'],
    ['legend-closed', 'Закрыта'],
    ['legend-absence', 'Отсутствие'],
    ['legend-weekend', 'Выходной'],
    ['legend-holiday', 'Праздник'],
  ]) {
    await expect(page.getByTestId(id)).toContainText(text);
  }
  await expect(legend).toContainText('Сегодня, 9 декабря');

  // Reset scroll and capture the light theme for visual comparison with the approved mockups.
  await page.getByTestId('grid-scroll').evaluate((el) => {
    el.scrollLeft = 0;
    el.scrollTop = 0;
  });
  await page.waitForTimeout(50);
  await page.screenshot({ path: 'test-results/T19-planner-light.png' });
});

test('T19 drag from backlog to grid, return to panel without duplicates', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  const search = page.getByTestId('backlog-search');
  await search.fill('Интеграционное');
  const item = page.getByTestId(`backlog-item-${TT128_ID}`);
  await expect(item).toBeVisible();

  const target = await cellPoint(page, SOKOLOVA, '2026-12-14');
  const start = await centerOf(item);
  await drag(page, start, target, async () => {
    await expect(page.getByTestId('drop-preview').first()).toBeVisible();
    await expect(bar(page, 'TT-128')).toHaveAttribute('data-start', '2026-12-14');
  });

  const placed = bar(page, 'TT-128');
  await expect(placed).toHaveCount(1);
  await expect(placed).toHaveAttribute('data-start', '2026-12-14');
  await expect(placed).toHaveAttribute('data-end', '2026-12-14');
  await expect(placed).toHaveAttribute('data-status', 'open');
  await expect(page.getByTestId(`employee-track-${SOKOLOVA}`).locator('.task-bar[data-task-key="TT-128"]')).toHaveCount(1);
  await expect(page.getByTestId('planner-notice')).toHaveCount(0);
  // Single placement: one panel entry disappears, one bar exists.
  await expect(page.locator('.backlog-item')).toHaveCount(0);
  await expect(page.getByTestId('backlog-scroll')).toContainText('Все работы запланированы');

  await placed.hover();
  const tooltip = page.getByTestId('bar-tooltip');
  await expect(tooltip).toBeVisible();
  await expect(tooltip).toContainText('TT-128 Интеграционное тестирование обмена');
  await expect(tooltip).toContainText('Родитель: TT-125 Интеграция с корпоративной почтой');
  await expect(tooltip).toContainText('Описание родителя: Обмен письмами и календарём между порталом и почтовым сервером заказчика.');
  await expect(tooltip).toContainText('Тип работы: Тестирование');
  await expect(tooltip).toContainText('Статус: Открыта');
  await expect(tooltip).toContainText('Оценка: 8 ч');
  await expect(tooltip).toContainText('Исполнитель: Соколова Елена');
  await expect(tooltip).toContainText('Период: 14.12.2026–14.12.2026 (1 раб. дн.)');
  await page.mouse.move(4, 4);

  // Drag the bar back onto the «Без плана» panel: drop highlight, one unplan command, no duplicates.
  const panel = page.getByTestId('backlog');
  const from = await centerOf(placed);
  const to = await centerOf(panel);
  await drag(page, from, to, async () => {
    await expect(panel).toHaveAttribute('data-drop-active', 'true');
    await expect(panel).toHaveClass(/backlog-drop-active/);
    await expect(bar(page, 'TT-128')).toHaveCount(0);
  });
  await expect(bar(page, 'TT-128')).toHaveCount(0);
  await expect(panel).toHaveAttribute('data-drop-active', 'false');
  await expect(page.getByTestId('drop-preview')).toHaveCount(0);
  const back = page.getByTestId(`backlog-item-${TT128_ID}`);
  await expect(back).toHaveCount(1);
  await expect(back).toContainText('TT-128');
  await search.fill('');
  await expect(page.locator(`.backlog-item[data-task-id="${TT128_ID}"]`)).toHaveCount(1);
  // Removing the plan from TT-128 explains the now undefined FS deadline of TT-127 → TT-128.
  const warning = page.getByTestId('planner-warning-FS_UNDEFINED');
  await expect(warning).toBeVisible();
  await expect(warning).toContainText('Связь TT-127 → TT-128');
  await expect(warning).toContainText('Нет плана у преемника TT-128');
  await expect(page.getByTestId('planner-error')).toHaveCount(0);
  await page.getByTestId('planner-notice-dismiss').click();
  await expect(page.getByTestId('planner-notice')).toHaveCount(0);
});

test('T19 move into FS conflict shows the reason and keeps the saved plan', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  const bar127 = bar(page, 'TT-127', '2026-12-09');
  await expect(bar127).toHaveCount(1);
  const target = await cellPoint(page, SIDEROV, '2026-12-03');
  await centerRow(page, SIDEROV);
  const box = await bar127.boundingBox();
  if (!box) throw new Error('no TT-127 bar');
  const from = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  await drag(page, from, { x: target.x, y: from.y }, async () => {
    await expect(bar(page, 'TT-127')).toHaveAttribute('data-start', '2026-12-02');
  });
  const moved = bar(page, 'TT-127');
  await expect(moved).toHaveAttribute('data-start', '2026-12-02');
  await expect(moved).toHaveAttribute('data-end', '2026-12-04');
  const warning = page.getByTestId('planner-warning-FS_VIOLATION');
  await expect(warning).toBeVisible();
  await expect(warning).toContainText('Связь TT-126 → TT-127');
  await expect(warning).toContainText('завершение 2026-12-02 не раньше начала 2026-12-02');
  // Conflict warning does not roll back the saved plan.
  await expect(moved).toHaveAttribute('data-start', '2026-12-02');
  await page.getByTestId('planner-notice-dismiss').click();
  await expect(page.getByTestId('planner-notice')).toHaveCount(0);
  await expect(bar(page, 'TT-127')).toHaveAttribute('data-start', '2026-12-02');
});

test('T19 weekend drop snaps preview to a workday and closed bars cannot be dragged', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  // TT-131 (1 day on Fri 11 Dec, Сидоров) dropped on Saturday 12 Dec previews Monday 14 Dec.
  const bar131 = bar(page, 'TT-131', '2026-12-11');
  await expect(bar131).toHaveCount(1);
  const saturday = await cellPoint(page, SIDEROV, '2026-12-12');
  await centerRow(page, SIDEROV);
  const box131 = await bar131.boundingBox();
  if (!box131) throw new Error('no TT-131 bar');
  await drag(
    page,
    { x: box131.x + box131.width / 2, y: box131.y + box131.height / 2 },
    { x: saturday.x, y: box131.y + box131.height / 2 },
    async () => {
      await expect(page.getByTestId('drop-preview').first()).toBeVisible();
      await expect(bar(page, 'TT-131')).toHaveAttribute('data-start', '2026-12-14');
      await expect(bar(page, 'TT-131')).toHaveAttribute('data-end', '2026-12-14');
    },
  );
  await expect(bar(page, 'TT-131')).toHaveCount(1);
  await expect(bar(page, 'TT-131')).toHaveAttribute('data-start', '2026-12-14');
  await expect(bar(page, 'TT-131')).toHaveAttribute('data-end', '2026-12-14');
  await expect(bar(page, 'TT-131', '2026-12-11')).toHaveCount(0);
  await expect(page.getByTestId('planner-notice')).toHaveCount(0);

  // Closed TT-230 refuses the gesture immediately and explains why.
  await centerRow(page, IVANOV);
  const closed = bar(page, 'TT-230');
  const closedFrom = await centerOf(closed);
  await page.mouse.move(closedFrom.x, closedFrom.y);
  await page.mouse.down();
  await expect(page.getByTestId('planner-error')).toHaveText('Закрытую задачу нельзя планировать');
  await page.mouse.move(closedFrom.x + 40, closedFrom.y, { steps: 4 });
  await expect(closed).toHaveAttribute('data-start', '2026-11-02');
  await expect(closed).not.toHaveClass(/dragging/);
  await expect(page.getByTestId('drop-preview')).toHaveCount(0);
  await page.mouse.up();
  await page.getByTestId('planner-notice-dismiss').click();
  await expect(page.getByTestId('planner-notice')).toHaveCount(0);
  await expect(bar(page, 'TT-230')).toHaveAttribute('data-start', '2026-11-02');
});

test('T19 vertical reassignment keeps dates and edge drag auto-scrolls the grid', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  // Move TT-131 vertically from Сидоров to Смирнов on the same day column.
  const target = await cellPoint(page, SMIRNOV, '2026-12-11');
  const bar131 = bar(page, 'TT-131', '2026-12-11');
  const box = await bar131.boundingBox();
  if (!box) throw new Error('no TT-131 bar');
  const from = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  await drag(page, from, target, async () => {
    await expect(page.getByTestId(`employee-row-${SMIRNOV}`).locator('.task-bar[data-task-key="TT-131"]')).toHaveCount(1);
  });
  const onSmirnov = page
    .getByTestId(`employee-row-${SMIRNOV}`)
    .locator('.task-bar[data-task-key="TT-131"]');
  await expect(onSmirnov).toHaveCount(1);
  await expect(onSmirnov).toHaveAttribute('data-start', '2026-12-11');
  await expect(onSmirnov).toHaveAttribute('data-end', '2026-12-11');
  await expect(page.getByTestId(`employee-row-${SIDEROV}`).locator('.task-bar[data-task-key="TT-131"]')).toHaveCount(0);
  await expect(onSmirnov).toHaveAttribute('data-status', 'open');
  await onSmirnov.hover();
  await expect(page.getByTestId('bar-tooltip')).toContainText('Исполнитель: Смирнов Дмитрий');
  await page.mouse.move(4, 4);
  await expect(page.getByTestId('planner-notice')).toHaveCount(0);

  // Hold a draggable bar at the bottom edge of the grid: the grid auto-scrolls while dragging.
  const grid = page.getByTestId('grid-scroll');
  await grid.evaluate((el) => {
    el.scrollTop = 0;
  });
  await page.waitForTimeout(40);
  const bar127 = bar(page, 'TT-127', '2026-12-09');
  const box127 = await bar127.boundingBox();
  const gb = await grid.boundingBox();
  if (!box127 || !gb) throw new Error('no grid or TT-127 bar');
  const before = await grid.evaluate((el) => el.scrollTop);
  const edge = { x: box127.x + box127.width / 2, y: gb.y + gb.height - 10 };
  await page.mouse.move(box127.x + box127.width / 2, box127.y + box127.height / 2);
  await page.mouse.down();
  await page.mouse.move(edge.x, edge.y);
  await expect.poll(() => grid.evaluate((el) => el.scrollTop), { timeout: 5000 }).toBeGreaterThan(before + 20);
  await expect(page.getByTestId('drop-preview').first()).toBeVisible();
  await page.keyboard.press('Escape');
  await page.mouse.up();
  // Cancelled edge drag changes nothing.
  await expect(bar(page, 'TT-127')).toHaveAttribute('data-start', '2026-12-09');
  await expect(page.getByTestId('planner-notice')).toHaveCount(0);
});

test('T19 today, period and scale controls, calendar day kinds and restore', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/?holiday=2026-12-10&holidayLabel=День%20тестирования');
  const root = page.getByTestId('planner');
  await expect(root).toHaveAttribute('data-range-start', '2026-11-01');
  await expect(root).toHaveAttribute('data-range-end', '2026-12-31');
  await expect(root).toHaveAttribute('data-scale', '2');
  await expect(page.getByTestId('planner-title')).toHaveText('Ноябрь — декабрь 2026');
  await expect(page.getByTestId('day-column')).toHaveCount(61);

  // Holiday (manual override with title), weekend, today and absence markers.
  const holidayCell = page.locator('.date-cell[data-day="2026-12-10"]');
  await expect(holidayCell).toHaveClass(/day-holiday/);
  await expect(holidayCell).toHaveAttribute('title', 'День тестирования');
  await expect(page.locator('.day-col[data-day="2026-12-10"]').first()).toHaveClass(/day-holiday/);
  const weekendCell = page.locator('.date-cell[data-day="2026-12-12"]');
  await expect(weekendCell).toHaveClass(/day-weekend/);
  await expect(page.locator('.day-col[data-day="2026-12-12"]').first()).toHaveClass(/day-weekend/);
  const todayCell = page.locator('.date-cell[data-day="2026-12-09"]');
  await expect(todayCell).toHaveClass(/day-today/);
  await expect(page.locator('.day-col[data-day="2026-12-09"]').first()).toHaveClass(/day-today/);
  // Сидоров vacation 21–25 Dec: striped absence column and zero capacity for that week.
  const absence = page.getByTestId(`employee-track-${SIDEROV}`).locator('.day-col[data-day="2026-12-21"]');
  await expect(absence).toHaveClass(/day-absence/);

  // Period navigation and scale switch.
  await page.getByTestId('btn-next').click();
  await expect(page.getByTestId('planner-title')).toHaveText('Декабрь 2026 — январь 2027');
  await expect(root).toHaveAttribute('data-range-start', '2026-12-01');
  await expect(root).toHaveAttribute('data-range-end', '2027-01-31');
  await page.getByTestId('btn-prev').click();
  await page.getByTestId('btn-prev').click();
  await expect(page.getByTestId('planner-title')).toHaveText('Октябрь — ноябрь 2026');
  await page.getByTestId('btn-today').click();
  await expect(page.getByTestId('planner-title')).toHaveText('Ноябрь — декабрь 2026');
  await page.getByTestId('planner-scale').selectOption('1');
  await expect(root).toHaveAttribute('data-scale', '1');
  await expect(page.getByTestId('planner-title')).toHaveText('Декабрь 2026');
  await expect(page.getByTestId('day-column')).toHaveCount(31);
  await page.getByTestId('btn-next').click();
  await expect(page.getByTestId('planner-title')).toHaveText('Январь 2027');
  await expect(root).toHaveAttribute('data-range-start', '2027-01-01');
  await expect(root).toHaveAttribute('data-range-end', '2027-01-31');

  // Reload keeps the selected range and scale, and «Сегодня» uses today's month.
  await page.reload();
  await expect(page.getByTestId('planner-title')).toHaveText('Январь 2027');
  await expect(page.getByTestId('planner')).toHaveAttribute('data-scale', '1');
  await expect(page.getByTestId('planner')).toHaveAttribute('data-range-start', '2027-01-01');
  await expect(page.getByTestId('day-column')).toHaveCount(31);
  await page.getByTestId('btn-today').click();
  await expect(page.getByTestId('planner-title')).toHaveText('Декабрь 2026');
  await expect(page.getByTestId('planner')).toHaveAttribute('data-range-start', '2026-12-01');
  await page.getByTestId('planner-scale').selectOption('2');
  await expect(page.getByTestId('planner-title')).toHaveText('Ноябрь — декабрь 2026');
});

test('T19 status colours keep their meaning in both themes and side panel dark screenshot', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  const colourOf = async (key: string) => {
    const loc = bar(page, key);
    await expect(loc).toHaveCount(1);
    return loc.evaluate((el) => {
      const style = getComputedStyle(el);
      return { bg: style.backgroundColor, fg: style.color };
    });
  };
  const expectations: Array<[string, string, string, string]> = [
    ['TT-230', 'closed', 'rgb(96, 56, 147)', 'rgb(255, 255, 255)'],
    ['TT-133', 'paused', 'rgb(185, 76, 12)', 'rgb(255, 255, 255)'],
    ['TT-131', 'open', 'rgb(152, 166, 182)', 'rgb(17, 28, 41)'],
    ['TT-126', 'active', 'rgb(245, 151, 153)', 'rgb(67, 18, 35)'],
    ['TT-127', 'active', 'rgb(102, 197, 139)', 'rgb(8, 46, 27)'],
  ];
  for (const [key, status] of expectations) {
    await expect(bar(page, key)).toHaveAttribute('data-status', status);
  }
  for (const [key, , bg, fg] of expectations) {
    const light = await colourOf(key);
    expect(light.bg, `${key} light bg`).toBe(bg);
    expect(light.fg, `${key} light fg`).toBe(fg);
  }

  await page.getByTestId('theme-toggle').click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  for (const [key, , bg, fg] of expectations) {
    const dark = await colourOf(key);
    expect(dark.bg, `${key} dark bg`).toBe(bg);
    expect(dark.fg, `${key} dark fg`).toBe(fg);
  }
  await page.screenshot({ path: 'test-results/T19-planner-dark.png' });

  await page.getByTestId('backlog-position-toggle').click();
  await expect(page.getByTestId('planner')).toHaveAttribute('data-panel-position', 'side');
  await page.waitForTimeout(80);
  await page.screenshot({ path: 'test-results/T19-planner-side-dark.png' });
});

test('T19 panel position, size, collapse, selection, scroll and theme persist after reload', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  const root = page.getByTestId('planner');
  const backlog = page.getByTestId('backlog');
  await expect(root).toHaveAttribute('data-panel-position', 'bottom');
  await expect(backlog).toHaveCSS('height', '200px');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');

  // Theme, side panel, resized width and collapse.
  await page.getByTestId('theme-toggle').click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await page.getByTestId('backlog-position-toggle').click();
  await expect(root).toHaveAttribute('data-panel-position', 'side');
  await expect(page.getByTestId('planner-body')).toHaveClass(/panel-side/);
  await expect(backlog).toHaveCSS('width', '320px');
  const resizer = page.getByTestId('panel-resizer');
  await expect(resizer).toHaveAttribute('aria-orientation', 'vertical');
  await resizer.focus();
  await page.keyboard.press('ArrowLeft');
  await expect(backlog).toHaveCSS('width', '340px');
  await expect(resizer).toHaveAttribute('aria-valuenow', '340');
  await page.getByTestId('backlog-collapse').click();
  await expect(backlog).toHaveClass(/backlog-collapsed/);
  await expect(backlog).toHaveCSS('width', '40px');
  await expect(page.getByTestId('backlog-scroll')).toHaveCount(0);
  await page.getByTestId('backlog-collapse').click();
  await expect(backlog).toHaveCSS('width', '340px');
  await expect(page.getByTestId('backlog-scroll')).toBeVisible();

  // Select TT-127, collapse the panel, then reload: every preference survives.
  const bar127 = bar(page, 'TT-127');
  await bar127.click();
  await expect(bar127).toHaveClass(/selected/);
  await page.getByTestId('backlog-collapse').click();
  await expect(backlog).toHaveClass(/backlog-collapsed/);
  await expect
    .poll(async () => {
      const raw = await page.evaluate(() => localStorage.getItem('traceteam.planner.prefs'));
      return raw ? (JSON.parse(raw) as { collapsed: boolean }).collapsed : null;
    })
    .toBe(true);

  await page.reload();
  await expect(page.getByTestId('planner')).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await expect(page.getByTestId('planner')).toHaveAttribute('data-panel-position', 'side');
  await expect(page.getByTestId('planner')).toHaveAttribute('data-scale', '2');
  await expect(page.getByTestId('planner')).toHaveAttribute('data-range-start', '2026-11-01');
  await expect(page.getByTestId('planner')).toHaveAttribute('data-range-end', '2026-12-31');
  await expect(page.getByTestId('planner-title')).toHaveText('Ноябрь — декабрь 2026');
  const restoredBacklog = page.getByTestId('backlog');
  await expect(restoredBacklog).toHaveClass(/backlog-collapsed/);
  await expect(restoredBacklog).toHaveAttribute('data-panel-position', 'side');
  await expect(restoredBacklog).toHaveCSS('width', '40px');
  await expect(page.getByTestId('backlog-scroll')).toHaveCount(0);
  await page.getByTestId('backlog-collapse').click();
  await expect(restoredBacklog).toHaveCSS('width', '340px');
  await expect(page.getByTestId('panel-resizer')).toHaveAttribute('aria-valuenow', '340');
  await expect(page.getByTestId('backlog-scroll')).toBeVisible();
  await expect(bar(page, 'TT-127')).toHaveClass(/selected/);
  // Side panel mode fits the entire two-month range at the 15.6 px day width.
  await expect(page.getByTestId('day-column')).toHaveCount(61);
});

test('T19 sticky dates/names and vertical scroll position survive reload', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  const grid = page.getByTestId('grid-scroll');
  await expect(grid).toBeVisible();
  const scrolled = await grid.evaluate((el) => {
    el.scrollTop = 120;
    return { top: el.scrollTop, max: el.scrollHeight - el.clientHeight };
  });
  expect(scrolled.max).toBeGreaterThan(100);
  expect(scrolled.top).toBeGreaterThan(0);
  await expect
    .poll(async () => {
      const raw = await page.evaluate(() => localStorage.getItem('traceteam.planner.prefs'));
      return raw ? (JSON.parse(raw) as { scrollTop: number }).scrollTop : null;
    })
    .toBe(scrolled.top);
  await page.waitForTimeout(40);
  const gb = await grid.boundingBox();
  const headerBox = await page.getByTestId('time-header').boundingBox();
  const firstRow = page.locator('.employee-row').first();
  const nameBox = await firstRow.locator('.employee-name').boundingBox();
  const rowBox = await firstRow.boundingBox();
  if (!gb || !headerBox || !nameBox || !rowBox) throw new Error('no sticky boxes');
  expect(Math.abs(headerBox.y - gb.y)).toBeLessThanOrEqual(1);
  expect(Math.abs(nameBox.x - gb.x)).toBeLessThanOrEqual(1);
  expect(Math.abs(rowBox.y - nameBox.y)).toBeLessThanOrEqual(1);

  await page.reload();
  await expect(page.getByTestId('planner')).toBeVisible();
  await expect.poll(() => grid.evaluate((el) => el.scrollTop), { timeout: 3000 }).toBeGreaterThan(scrolled.top - 2);
  const restored = await grid.evaluate((el) => el.scrollTop);
  expect(Math.abs(restored - scrolled.top)).toBeLessThanOrEqual(2);
});
