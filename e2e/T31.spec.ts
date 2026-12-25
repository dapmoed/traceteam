import { test, expect, type Page } from '@playwright/test';

test.use({ locale: 'ru-RU' });

async function openAnalytics(page: Page): Promise<void> {
  await page.goto('/?analytics=demo');
  await page.getByTestId('nav-analytics').click();
  await expect(page.getByTestId('analytics-screen')).toBeVisible();
}

test('T31 the dashboard shows the numbers of the mockup', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openAnalytics(page);

  // The load of the week: 344 h of 384 h and 90%.
  await expect(page.getByTestId('analytics-load-hours')).toContainText('344 из 384 ч');
  await expect(page.getByTestId('analytics-load-hours')).toContainText('90%');
  // The duration of the week: 69 task days of 48 available days and 144%.
  await expect(page.getByTestId('workload-total-days')).toContainText('69 из 48 дн.');
  await expect(page.getByTestId('workload-total-days')).toContainText('144%');
  await expect(page.getByTestId('analytics-above-norm')).toContainText('2 из 10 сотрудников');

  // Both levels are shown as separate rows with the same report.
  await expect(page.getByTestId('totals-upper-total')).not.toBeEmpty();
  await expect(page.getByTestId('totals-atomic-hours')).toHaveText('344 ч');
  await expect(page.getByTestId('totals-atomic-days')).toHaveText('69');
  await expect(page.getByTestId('totals-upper-hours')).toHaveText('344 ч');

  // The structure of the hours by the work types.
  await expect(page.getByTestId('worktype-hours-Разработка')).toHaveText('172 ч');
  await expect(page.getByTestId('worktype-hours-Тестирование')).toHaveText('86 ч');
  await expect(page.getByTestId('worktype-hours-Аналитика')).toHaveText('43 ч');
  await expect(page.getByTestId('worktype-hours-Ревью')).toHaveText('43 ч');

  // The agreed deadlines of the mockup: 2 of 3 and 1 of 3.
  await expect(page.getByTestId('deadlines-current')).toContainText('67% (2 из 3)');
  await expect(page.getByTestId('deadlines-initial')).toContainText('33% (1 из 3)');
  await expect(page.getByTestId('deadlines-overdue')).toContainText('Просрочено: 1');
  await expect(page.getByTestId('deadlines-at-risk')).toContainText('В зоне риска: 1');
});

test('T31 the peak of the load is 24 h of Sidorov on Monday', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openAnalytics(page);

  const sidorov = page.getByTestId('workload-list').locator('[data-employee="Сидоров Алексей"]');
  await expect(sidorov).toContainText('120%');
  await expect(sidorov).toContainText('48 ч');
  await expect(sidorov).toContainText('пик 24 ч');
  // The daily excess and the weekly excess belong to different intervals.
  await expect(sidorov).toContainText('07.12.2026');
});

test('T31 the filter changes every block of the same report', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openAnalytics(page);

  await page.getByTestId('analytics-filter-employees-summary').click();
  await page.getByTestId('analytics-filter-employees-Сидоров Алексей').check();
  await page.getByTestId('analytics-filter-employees-summary').click();

  // The load of the selection follows the same report.
  await expect(page.getByTestId('analytics-load-hours')).toContainText('48 из 40 ч');
  await expect(page.getByTestId('analytics-load-hours')).toContainText('120%');
  await expect(page.getByTestId('workload-total-days')).toContainText('9 из 5 дн.');
  await expect(page.getByTestId('totals-atomic-hours')).toHaveText('48 ч');
  await expect(page.getByTestId('workload-list').locator('li')).toHaveCount(1);

  // The reset of the filter returns the whole team.
  await page.getByTestId('analytics-filter-panel').getByTestId('analytics-filter-toggle').click();
  await page.getByTestId('analytics-filter-reset').click();
  await expect(page.getByTestId('analytics-load-hours')).toContainText('344 из 384 ч');
});

test('T31 the period of the report is changed by the screen', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openAnalytics(page);

  await expect(page.getByTestId('analytics-period')).toContainText('7–13 декабря 2026');
  await page.getByTestId('analytics-period-prev').click();
  await expect(page.getByTestId('analytics-period')).toContainText('30 ноября – 6 декабря 2026');
  // The base of the comparison has its own work.
  await expect(page.getByTestId('analytics-load-hours')).toContainText('36 из 400 ч');

  await page.getByTestId('analytics-period-next').click();
  await expect(page.getByTestId('analytics-period')).toContainText('7–13 декабря 2026');
  await expect(page.getByTestId('analytics-load-hours')).toContainText('344 из 384 ч');
});

test('T31 the comparison of the periods uses the same filters', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openAnalytics(page);

  await page.getByTestId('analytics-comparison-select').selectOption('previous');
  await expect(page.getByTestId('analytics-comparison')).toBeVisible();
  await expect(page.getByTestId('comparison-upper')).toContainText('ч');
  await expect(page.getByTestId('comparison-upper')).toContainText('+');
});

test('T31 the forecast does not announce a weekend or an absence as a free window', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openAnalytics(page);

  const days = await page
    .getByTestId('forecast-list')
    .locator('[data-day]')
    .evaluateAll((nodes) => nodes.map((node) => node.getAttribute('data-day')));
  expect(days.length).toBeGreaterThan(0);
  expect(days).not.toContain('2026-12-12');
  expect(days).not.toContain('2026-12-13');

  // The day off of Morozov and of Sokolova is never a free window.
  const morozov = await page
    .getByTestId('forecast-list')
    .locator('[data-employee="Морозов Игорь"] [data-day]')
    .evaluateAll((nodes) => nodes.map((node) => node.getAttribute('data-day')));
  expect(morozov).not.toContain('2026-12-08');
  const sokolova = await page
    .getByTestId('forecast-list')
    .locator('[data-employee="Соколова Елена"] [data-day]')
    .evaluateAll((nodes) => nodes.map((node) => node.getAttribute('data-day')));
  expect(sokolova).not.toContain('2026-12-11');
});

test('T31 the screen has no archive of alternative reports', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openAnalytics(page);

  // The single screen with the blocks of the report, without the tabs of the archive.
  await expect(page.getByTestId('analytics-screen')).toBeVisible();
  await expect(page.getByTestId('analytics-totals')).toBeVisible();
  await expect(page.getByTestId('analytics-timeline')).toBeVisible();
  await expect(page.getByTestId('analytics-workload')).toBeVisible();
  await expect(page.getByTestId('analytics-deadlines')).toBeVisible();
  await expect(page.getByTestId('analytics-worktypes')).toBeVisible();
  await expect(page.getByTestId('analytics-forecast')).toBeVisible();
  await expect(page.getByRole('tablist')).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Сводка' })).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Отчёты' })).toHaveCount(0);
});

test('T31 the last employee of the load is reachable by scrolling', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openAnalytics(page);

  const rows = page.getByTestId('workload-list').locator('li');
  await expect(rows).toHaveCount(10);
  const last = rows.last();
  await last.scrollIntoViewIfNeeded();
  await expect(last).toBeVisible();
  await expect(last.locator('.an-workload-name')).not.toBeEmpty();
});

test('T31 the comparison difference is shown in hours with the sign and Нет базы without a base', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openAnalytics(page);

  await page.getByTestId('analytics-comparison-select').selectOption('previous');
  await expect(page.getByTestId('comparison-upper')).toContainText('+308 ч');
  await expect(page.getByTestId('comparison-upper')).not.toContainText('18480');
  await expect(page.getByTestId('comparison-atomic')).toContainText('+308 ч');
  await expect(page.getByTestId('comparison-upper')).not.toContainText('Нет базы');

  // A period without any base shows the absolute difference and «Нет базы».
  await page.getByTestId('analytics-period-from').fill('2027-06-07');
  await page.getByTestId('analytics-period-to').fill('2027-06-13');
  await expect(page.getByTestId('comparison-upper')).toContainText('Нет базы');
  await expect(page.getByTestId('comparison-upper')).toContainText('0 ч');
});

test('T31 zero capacity is shown as Нет доступного времени while a free week is 0%', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });

  // No employees and no capacity: the header must not substitute 0%.
  await page.goto('/?profile=empty&today=2026-12-07');
  await page.getByTestId('nav-analytics').click();
  await expect(page.getByTestId('analytics-load-hours')).toContainText('Нет доступного времени');
  await expect(page.getByTestId('analytics-load-hours')).not.toContainText('0%');
  await expect(page.getByTestId('workload-total-hours')).toContainText('Нет доступного времени');
  await expect(page.getByTestId('workload-total-days')).toContainText('Нет доступного времени');

  // A free working week with capacity has 0% load, not "Нет доступного времени".
  await openAnalytics(page);
  await page.getByTestId('analytics-period-from').fill('2027-01-04');
  await page.getByTestId('analytics-period-to').fill('2027-01-10');
  await expect(page.getByTestId('analytics-load-hours')).toContainText('0 из 400 ч');
  await expect(page.getByTestId('analytics-load-hours')).toContainText('0%');
  await expect(page.getByTestId('analytics-load-hours')).not.toContainText('Нет доступного времени');

  // The profile of an employee on vacation for the whole week has no available time.
  await page.goto('/');
  await page.getByTestId('nav-team').click();
  await page.getByTestId('team-period-next').click();
  await page.getByTestId('team-period-next').click();
  await page.getByTestId('team-list').getByRole('button', { name: /Сидоров/ }).click();
  await expect(page.getByTestId('profile-load-hours-percent')).toHaveText('Нет доступного времени');
  await expect(page.getByTestId('profile-load-days-percent')).toHaveText('Нет доступного времени');
  await page.getByTestId('profile-tab-analytics').click();
  await expect(page.getByTestId('profile-analytics-hours-percent')).toHaveText('Нет доступного времени');
  await expect(page.getByTestId('profile-analytics-days-percent')).toHaveText('Нет доступного времени');
});

test('T31 the plan-fact block shows the initial and current plans and known facts', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openAnalytics(page);

  await expect(page.getByTestId('analytics-planfact')).toBeVisible();
  const header = page.getByTestId('planfact-table').locator('thead');
  await expect(header).toContainText('Исходный план');
  await expect(header).toContainText('Текущий план');
  await expect(header).toContainText('Фактическое начало');
  await expect(header).toContainText('Фактическое закрытие');

  const closed = page.getByTestId('planfact-row-TT-201');
  await expect(closed).toBeVisible();
  await expect(page.getByTestId('planfact-initial-TT-201')).toHaveText('07.12.2026');
  await expect(page.getByTestId('planfact-current-TT-201')).toHaveText('07.12.2026');
  await expect(page.getByTestId('planfact-start-TT-201')).toHaveText('07.12.2026');
  await expect(page.getByTestId('planfact-close-TT-201')).toHaveText('08.12.2026');

  // A task that never moved to work keeps its actual start unknown.
  await expect(page.getByTestId('planfact-start-TT-206')).toHaveText('Неизвестно');
  await expect(page.getByTestId('planfact-close-TT-206')).toHaveText('—');
});

test('T31 an invalid or reversed period keeps the last correct report and explains the error', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await openAnalytics(page);
  await expect(page.getByTestId('analytics-load-hours')).toContainText('344 из 384 ч');

  // An empty start date does not blank the screen: the last report stays.
  await page.getByTestId('analytics-period-from').fill('');
  await expect(page.getByTestId('analytics-period-error')).toContainText('корректные даты');
  await expect(page.getByTestId('analytics-period')).toContainText('7–13 декабря 2026');
  await expect(page.getByTestId('analytics-load-hours')).toContainText('344 из 384 ч');
  await expect(page.getByTestId('timeline-day-2026-12-08')).toBeVisible();

  // A reversed interval is rejected and the last valid report is kept.
  await page.getByTestId('analytics-period-from').fill('2026-12-13');
  await expect(page.getByTestId('analytics-period')).toContainText('13 декабря 2026');
  await page.getByTestId('analytics-period-to').fill('2026-12-07');
  await expect(page.getByTestId('analytics-period-error')).toContainText('не может быть позже');
  await expect(page.getByTestId('analytics-period')).toContainText('13 декабря 2026');

  // A single day shows its own numbers: 8 December has 14 created and 5 closed.
  await page.getByTestId('analytics-period-from').fill('2026-12-08');
  await page.getByTestId('analytics-period-to').fill('2026-12-08');
  await expect(page.getByTestId('analytics-period-error')).toHaveCount(0);
  await expect(page.getByTestId('analytics-period')).toContainText('8 декабря 2026');
  const day = page.getByTestId('timeline-day-2026-12-08');
  await expect(day.locator('td').nth(1)).toHaveText('14');
  await expect(day.locator('td').nth(2)).toHaveText('5');
  expect(errors).toEqual([]);
});

test('T31 the period headings and comparison follow the selected month and year', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await openAnalytics(page);

  // December: the headings name the month and the base is the previous 31 days.
  await page.getByTestId('analytics-period-from').fill('2026-12-01');
  await page.getByTestId('analytics-period-to').fill('2026-12-31');
  await expect(page.getByTestId('analytics-period')).toContainText('1–31 декабря 2026');
  await expect(page.getByTestId('totals-period')).toContainText('Период: 1–31 декабря 2026');
  await expect(page.getByTestId('timeline-title')).toContainText('1–31 декабря 2026');
  await expect(page.getByTestId('totals-table').locator('thead')).toContainText('Создано за период');
  const day = page.getByTestId('timeline-day-2026-12-08');
  await expect(day.locator('td').nth(1)).toHaveText('14');
  await expect(day.locator('td').nth(2)).toHaveText('5');
  const monthOption = page
    .getByTestId('analytics-comparison-select')
    .locator('option[value="previous"]');
  await expect(monthOption).toContainText('31.10.2026');
  await expect(monthOption).toContainText('30.11.2026');

  // The month has thinned, non-overlapping labels.
  const monthLabels = page.getByTestId('timeline-x-label');
  expect(await monthLabels.count()).toBeLessThanOrEqual(8);
  const monthBoxes = await monthLabels.evaluateAll((nodes) =>
    nodes.map((node) => {
      const rect = node.getBoundingClientRect();
      return { left: rect.left, right: rect.right };
    }),
  );
  for (let i = 1; i < monthBoxes.length; i += 1) {
    expect(monthBoxes[i].left).toBeGreaterThanOrEqual(monthBoxes[i - 1].right);
  }

  // Year: the base is the previous 365 days, labelled explicitly.
  await page.getByTestId('analytics-period-from').fill('2026-01-01');
  await expect(page.getByTestId('analytics-period')).toContainText('1 января – 31 декабря 2026');
  await expect(page.getByTestId('totals-period')).toContainText('1 января – 31 декабря 2026');
  await expect(page.getByTestId('timeline-title')).toContainText('1 января – 31 декабря 2026');
  const yearOption = page
    .getByTestId('analytics-comparison-select')
    .locator('option[value="previous"]');
  await expect(yearOption).toContainText('01.01.2025');
  await expect(yearOption).toContainText('31.12.2025');
  expect(await page.getByTestId('timeline-x-label').count()).toBeLessThanOrEqual(10);
  expect(errors).toEqual([]);
});

test('T31 the timeline uses one zero-based scale for both series', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openAnalytics(page);

  const day = page.getByTestId('timeline-day-2026-12-08');
  await expect(day.locator('td').nth(1)).toHaveText('14');
  await expect(day.locator('td').nth(2)).toHaveText('5');
  const created = page.locator('.an-dot-created[data-day="2026-12-08"]');
  const closed = page.locator('.an-dot-closed[data-day="2026-12-08"]');
  await expect(created).toHaveAttribute('data-value', '14');
  await expect(closed).toHaveAttribute('data-value', '5');
  const cyCreated = Number(await created.getAttribute('cy'));
  const cyClosed = Number(await closed.getAttribute('cy'));
  const baseline = Number(await page.locator('.an-chart .an-axis').first().getAttribute('y1'));
  // The heights are proportional to 14 and 5 from the same zero line.
  expect((baseline - cyCreated) / (baseline - cyClosed)).toBeCloseTo(14 / 5, 2);
  await expect(page.getByTestId('timeline-tick').first()).toHaveText('0');
  const ticks = await page.getByTestId('timeline-tick').allTextContents();
  expect(ticks).toContain('14');
  // Equal values of both series share the same point of the common scale.
  const zeroCreated = Number(
    await page.locator('.an-dot-created[data-day="2026-12-12"]').getAttribute('cy'),
  );
  const zeroClosed = Number(
    await page.locator('.an-dot-closed[data-day="2026-12-12"]').getAttribute('cy'),
  );
  expect(zeroCreated).toBe(zeroClosed);
  expect(zeroCreated).toBe(baseline);
});

test('T31 the analytics chart and period stay readable at 1024 x 640 in both themes', async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 640 });
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await openAnalytics(page);

  for (const theme of ['light', 'dark']) {
    if ((await page.locator('html').getAttribute('data-theme')) !== theme) {
      await page.getByTestId('theme-toggle').click();
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    }
    await expect(page.getByTestId('analytics-period')).toBeVisible();
    await expect(page.getByTestId('timeline-chart')).toBeVisible();
    const overflow = await page
      .getByTestId('analytics-screen')
      .evaluate((element) => element.scrollWidth - element.clientWidth);
    expect(overflow).toBeLessThanOrEqual(1);
    const boxes = await page.getByTestId('timeline-x-label').evaluateAll((nodes) =>
      nodes.map((node) => {
        const rect = node.getBoundingClientRect();
        return { left: rect.left, right: rect.right, width: rect.width };
      }),
    );
    expect(boxes.length).toBeGreaterThan(0);
    for (const box of boxes) expect(box.width).toBeGreaterThan(0);
    for (let i = 1; i < boxes.length; i += 1) {
      expect(boxes[i].left).toBeGreaterThanOrEqual(boxes[i - 1].right);
    }
    const day = page.getByTestId('timeline-day-2026-12-08');
    await expect(day.locator('td').nth(1)).toHaveText('14');
    await expect(day.locator('td').nth(2)).toHaveText('5');

    // The month at the minimum width has readable, non-overlapping labels too.
    await page.getByTestId('analytics-period-from').fill('2026-12-01');
    await page.getByTestId('analytics-period-to').fill('2026-12-31');
    const monthBoxes = await page.getByTestId('timeline-x-label').evaluateAll((nodes) =>
      nodes.map((node) => {
        const rect = node.getBoundingClientRect();
        return { left: rect.left, right: rect.right };
      }),
    );
    for (let i = 1; i < monthBoxes.length; i += 1) {
      expect(monthBoxes[i].left).toBeGreaterThanOrEqual(monthBoxes[i - 1].right);
    }
    await page.getByTestId('analytics-period-from').fill('2026-12-07');
    await page.getByTestId('analytics-period-to').fill('2026-12-13');
  }
  expect(errors).toEqual([]);
});

test('R24 the period error is readable and the format hint does not change the report in both themes', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.setViewportSize({ width: 1024, height: 640 });
  await openAnalytics(page);

  // The native system date input stays; the hint names the format instead of
  // claiming one fixed order (R24).
  await expect(page.getByTestId('analytics-period-from')).toHaveAttribute('type', 'date');
  await expect(page.getByTestId('analytics-period-to')).toHaveAttribute('type', 'date');
  await expect(page.getByTestId('analytics-period-format')).toContainText(
    'Формат даты — как в системе',
  );
  await expect(page.getByTestId('analytics-period-format')).toContainText('7–13 декабря 2026');

  for (const theme of ['light', 'dark']) {
    for (const size of [
      { width: 1024, height: 640 },
      { width: 1440, height: 900 },
    ]) {
      await page.setViewportSize(size);
      if ((await page.locator('html').getAttribute('data-theme')) !== theme) {
        await page.getByTestId('theme-toggle').click();
        await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
      }
      // An empty start date shows the error and keeps the last correct report.
      await page.getByTestId('analytics-period-from').fill('');
      const error = page.getByTestId('analytics-period-error');
      await expect(error).toContainText('корректные даты');
      await expect(error).toBeVisible();
      const style = await error.evaluate((element) => {
        const computed = getComputedStyle(element);
        const screen = element.closest('.an-screen')!;
        const background = getComputedStyle(screen).backgroundColor;
        const parse = (value: string) => {
          const match = value.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/);
          return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : [0, 0, 0];
        };
        const luminance = (rgb: number[]) => {
          const [r, g, b] = rgb.map((value) => {
            const channel = value / 255;
            return channel <= 0.03928
              ? channel / 12.92
              : Math.pow((channel + 0.055) / 1.055, 2.4);
          });
          return 0.2126 * r + 0.7152 * g + 0.0722 * b;
        };
        const first = luminance(parse(computed.color));
        const second = luminance(parse(background));
        return {
          fontSize: parseFloat(computed.fontSize),
          ratio: (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05),
        };
      });
      expect(style.fontSize).toBeGreaterThanOrEqual(13);
      expect(style.ratio).toBeGreaterThanOrEqual(4.5);
      await expect(page.getByTestId('analytics-period')).toContainText('7–13 декабря 2026');
      await expect(page.getByTestId('analytics-load-hours')).toContainText('344 из 384 ч');
      await expect(page.getByTestId('timeline-day-2026-12-08')).toBeVisible();
      const overflow = await page
        .getByTestId('analytics-screen')
        .evaluate((element) => element.scrollWidth - element.clientWidth);
      expect(overflow).toBeLessThanOrEqual(1);
      await page.getByTestId('analytics-period-from').fill('2026-12-07');
      await expect(page.getByTestId('analytics-period-error')).toHaveCount(0);
    }
  }

  // The display preference changes the shown date format, not the data.
  await page.getByTestId('nav-settings').click();
  await page.getByTestId('settings-date-format').selectOption('yyyy-MM-dd');
  await page.getByTestId('nav-analytics').click();
  const previousOption = page
    .getByTestId('analytics-comparison-select')
    .locator('option[value="previous"]');
  await expect(previousOption).toContainText('2026-11-30');
  await expect(page.getByTestId('analytics-period-from')).toHaveValue('2026-12-07');
  await expect(page.getByTestId('analytics-period')).toContainText('7–13 декабря 2026');
  await expect(page.getByTestId('analytics-load-hours')).toContainText('344 из 384 ч');
  expect(errors).toEqual([]);
});
