import { test, expect, type Page } from '@playwright/test';
import { makePhoneDemo } from '../src/dev/phoneDemo';
import { analyticsView, hours } from '../src/application/analytics';
import { reportFilter } from '../src/domain/reportFilter';
import { percentText } from '../src/domain/capacityReport';

test.use({ locale: 'ru-RU' });

const PHONE = { width: 390, height: 844 };
const IPHONE_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';

async function openPhone(page: Page): Promise<void> {
  await page.setViewportSize(PHONE);
  await page.goto('/?phone=1');
  await expect(page.getByTestId('phone-root')).toBeVisible();
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await expect(page.getByTestId('phone-root')).toBeVisible();
}

/** The employee Sidorov and the day 9 December 2026. */
async function selectSidorov(page: Page): Promise<void> {
  const employee = page.locator('[data-testid^="phone-employee-"]').first();
  await employee.click();
  const day = page.locator('[data-testid^="phone-day-"][data-testid$="-2026-12-09"]').first();
  await day.click();
}

test('T37 the phone opens in the view of two months', async ({ page }) => {
  await openPhone(page);
  await expect(page.getByTestId('phone-view-twoMonths')).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByTestId('phone-months')).toBeVisible();
  await expect(page.getByTestId('phone-nav')).toBeVisible();
});

test('T37 Sidorov shows three parallel works on 9 December', async ({ page }) => {
  await openPhone(page);
  await selectSidorov(page);
  await expect(page.getByTestId('phone-task-TT-127')).toBeVisible();
  await expect(page.getByTestId('phone-task-TT-152')).toBeVisible();
  await expect(page.getByTestId('phone-task-TT-130')).toBeVisible();
});

test('T37 the choice survives the change of the view and the rotation', async ({ page }) => {
  await openPhone(page);
  await selectSidorov(page);
  await page.getByTestId('phone-view-week').click();
  await expect(page.getByTestId('phone-week')).toBeVisible();
  await expect(page.getByTestId('phone-selected')).toContainText('Сидоров');
  await expect(page.getByTestId('phone-selected')).toContainText('9 декабря');

  // The rotation to the horizontal orientation keeps the choice.
  await page.setViewportSize({ width: 844, height: 390 });
  await expect(page.getByTestId('phone-selected')).toContainText('Сидоров');
  await page.setViewportSize(PHONE);
  await expect(page.getByTestId('phone-selected')).toContainText('9 декабря');
});

test('T37 the week shows the keys of the tasks and opens the card', async ({ page }) => {
  await openPhone(page);
  await selectSidorov(page);
  await page.getByTestId('phone-view-week').click();
  await expect(page.getByTestId('phone-week-bar-TT-127')).toBeVisible();
  await page.getByTestId('phone-week-bar-TT-127').click();
  await expect(page.getByTestId('phone-task-reader')).toBeVisible();
  await expect(page.getByTestId('phone-reader-title')).toContainText('TT-127');
  await expect(page.getByTestId('phone-reader-history')).toBeVisible();
});

test('T37 the calendar of the employee shows the same works', async ({ page }) => {
  await openPhone(page);
  await selectSidorov(page);
  await page.getByTestId('phone-view-employee').click();
  await expect(page.getByTestId('phone-calendar')).toBeVisible();
  await expect(page.getByTestId('phone-calendar-day-2026-12-09')).toHaveClass(/has-work/);
  await expect(page.getByTestId('phone-task-TT-127')).toBeVisible();
});

test('T37 the team shows the private notes of the owner and no command of a change (№02)', async ({ page }) => {
  await openPhone(page);
  await page.getByTestId('phone-nav-team').click();
  await expect(page.getByTestId('phone-team')).toBeVisible();
  const notes = page.locator('[data-testid^="phone-team-notes-"]');
  await expect(notes).toHaveCount(1);
  await expect(notes.locator('li')).toHaveCount(2);
  await expect(notes).toContainText('Личная заметка владельца: сильная сторона');
  await expect(notes).toContainText('Личная заметка владельца: стоит дать задачу на ревью');
  await expect(page.getByText(/Добавить заметку|Сохранить|Удалить/)).toHaveCount(0);
});

test('T37 the sections of the phone open and no command of a change is shown', async ({ page }) => {
  await openPhone(page);
  await page.getByTestId('phone-nav-tasks').click();
  await expect(page.getByTestId('phone-tasks')).toBeVisible();
  await page.getByTestId('phone-search').fill('SMTP');
  await expect(page.getByTestId('phone-task-rows')).toBeVisible();

  await page.getByTestId('phone-nav-team').click();
  await expect(page.getByTestId('phone-team')).toBeVisible();

  await page.getByTestId('phone-nav-analytics').click();
  await expect(page.getByTestId('phone-analytics')).toBeVisible();

  await page.getByTestId('phone-nav-more').click();
  await expect(page.getByTestId('phone-more')).toBeVisible();
  await page.getByTestId('phone-more-vacations').click();
  await expect(page.getByTestId('phone-vacations')).toBeVisible();

  // The phone does not offer the creation or the change of the tasks.
  await expect(page.getByText('Создать задачу')).toHaveCount(0);
  await expect(page.getByText('Удалить')).toHaveCount(0);
});

test('R16 the visible period moves in all three views and returns to the snapshot day', async ({ page }) => {
  await openPhone(page);
  await selectSidorov(page);

  await page.getByTestId('phone-view-employee').click();
  await expect(page.getByTestId('phone-period-label')).toHaveText('Ноябрь — декабрь 2026');
  await page.getByTestId('phone-period-prev').click();
  await expect(page.getByTestId('phone-period-label')).toHaveText('Октябрь — ноябрь 2026');
  await page.getByTestId('phone-calendar-day-2026-11-09').click();
  await expect(page.getByTestId('phone-selected')).toContainText('Сидоров');
  await expect(page.getByTestId('phone-selected')).toContainText('9 ноября');
  await page.getByTestId('phone-period-next').click();
  await expect(page.getByTestId('phone-period-label')).toHaveText('Ноябрь — декабрь 2026');
  await page.getByTestId('phone-calendar-day-2026-12-09').click();
  await expect(page.getByTestId('phone-selected')).toContainText('9 декабря');
  await page.getByTestId('phone-period-next').click();
  await expect(page.getByTestId('phone-period-label')).toHaveText('Декабрь 2026 — январь 2027');
  await expect(page.getByTestId('phone-calendar-day-2027-01-09')).toBeVisible();

  // The rotation keeps the mode, the employee and the chosen day.
  await page.setViewportSize({ width: 844, height: 390 });
  await expect(page.getByTestId('phone-selected')).toContainText('Сидоров');
  await expect(page.getByTestId('phone-selected')).toContainText('9 декабря');
  await page.setViewportSize(PHONE);

  await page.getByTestId('phone-day-today').click();
  await expect(page.getByTestId('phone-period-label')).toHaveText('Ноябрь — декабрь 2026');
  await expect(page.getByTestId('phone-selected')).toContainText('9 декабря');
  await expect(page.getByTestId('phone-view-employee')).toHaveAttribute('aria-selected', 'true');

  // The week moves by whole weeks and the two months by a month.
  await page.getByTestId('phone-view-week').click();
  await expect(page.getByTestId('phone-period-label')).toHaveText('7–13 декабря 2026');
  await page.getByTestId('phone-period-prev').click();
  await expect(page.getByTestId('phone-period-label')).toHaveText('30 ноября – 6 декабря 2026');
  await page.getByTestId('phone-day-today').click();
  await page.getByTestId('phone-view-twoMonths').click();
  await page.getByTestId('phone-period-prev').click();
  await expect(page.getByTestId('phone-period-label')).toHaveText('Октябрь — ноябрь 2026');
  await page.getByTestId('phone-period-next').click();
  await expect(page.getByTestId('phone-period-label')).toHaveText('Ноябрь — декабрь 2026');
});

test('R18 the Monday labels match the day columns in both orientations', async ({ page }) => {
  await openPhone(page);
  for (const viewport of [PHONE, { width: 844, height: 390 }]) {
    await page.setViewportSize(viewport);
    const geometry = await page.evaluate(() => {
      const employee = document.querySelector('[data-testid^="phone-employee-"]') as HTMLElement;
      const employeeId = employee.getAttribute('data-testid')!.replace('phone-employee-', '');
      const rect = (element: Element) => {
        const r = element.getBoundingClientRect();
        return {
          left: r.left,
          right: r.right,
          top: r.top,
          bottom: r.bottom,
          width: r.width,
          centerX: r.left + r.width / 2,
        };
      };
      const months = document.querySelector('[data-testid="phone-months"]') as HTMLElement;
      const monthsRect = months.getBoundingClientRect();
      const pairs = ['2026-11-02', '2026-11-09', '2026-11-16', '2026-12-07', '2026-12-14'].map(
        (day) => ({
          day,
          label: rect(document.querySelector(`[data-testid="phone-week-label-${day}"]`)!),
          cell: rect(document.querySelector(`[data-testid="phone-day-${employeeId}-${day}"]`)!),
        }),
      );
      const labels = [...months.querySelectorAll('.phone-week-label')].map(rect);
      return {
        pairs,
        count: labels.length,
        clipped: labels.filter(
          (label) => label.left < monthsRect.left - 0.5 || label.right > monthsRect.right + 0.5,
        ).length,
        overlap: labels.slice(1).filter((label, index) => label.left < labels[index].right - 0.5)
          .length,
      };
    });
    expect(geometry.count).toBe(9);
    expect(geometry.clipped).toBe(0);
    expect(geometry.overlap).toBe(0);
    for (const pair of geometry.pairs) {
      expect(Math.abs(pair.label.centerX - pair.cell.centerX)).toBeLessThanOrEqual(1.5);
      expect(pair.label.width).toBeGreaterThan(0);
    }
  }

  // The employee calendar shows two separate months with weekday rows.
  await page.setViewportSize(PHONE);
  await page.getByTestId('phone-view-employee').click();
  const months = await page.evaluate(() => {
    const first = document.querySelector('[data-testid="phone-calendar-month-2026-11"]')!;
    const second = document.querySelector('[data-testid="phone-calendar-month-2026-12"]')!;
    return {
      firstBottom: first.getBoundingClientRect().bottom,
      secondTop: second.getBoundingClientRect().top,
      firstText: first.textContent ?? '',
      secondText: second.textContent ?? '',
    };
  });
  expect(months.firstBottom).toBeLessThanOrEqual(months.secondTop + 0.5);
  expect(months.firstText).toContain('Ноябрь 2026');
  expect(months.secondText).toContain('Декабрь 2026');
  expect(months.firstText).toContain('Пн');
  expect(months.firstText).toContain('Вс');
});

test('R19 the bars stay inside their lanes and the week dates stay visible while scrolling', async ({
  page,
}) => {
  await openPhone(page);
  const geometry = await page.evaluate(() => {
    const employee = document.querySelector('[data-testid^="phone-employee-"]') as HTMLElement;
    const track = employee.parentElement!.querySelector('.phone-months-track') as HTMLElement;
    const trackRect = track.getBoundingClientRect();
    const bars = ['TT-127', 'TT-152', 'TT-130'].map((key) => {
      const bar = document.querySelector(`[data-testid="phone-bar-${key}"]`) as HTMLElement;
      const r = bar.getBoundingClientRect();
      return {
        key,
        top: r.top,
        bottom: r.bottom,
        text: bar.textContent,
        title: bar.getAttribute('title'),
        aria: bar.getAttribute('aria-label'),
      };
    });
    return { track: { top: trackRect.top, bottom: trackRect.bottom, height: trackRect.height }, bars };
  });
  expect(geometry.track.height).toBe(50);
  for (const bar of geometry.bars) {
    expect(bar.top).toBeGreaterThanOrEqual(geometry.track.top - 0.5);
    expect(bar.bottom).toBeLessThanOrEqual(geometry.track.bottom + 0.5);
    expect(bar.text).toBe('');
    expect(bar.title).toContain(bar.key);
    expect(bar.aria).toBe(bar.title);
  }
  // A single tap on the day of Sidorov opens his three works.
  await page.locator('[data-testid^="phone-day-"][data-testid$="-2026-12-09"]').first().click();
  await expect(page.getByTestId('phone-task-TT-127')).toBeVisible();
  await expect(page.getByTestId('phone-task-TT-152')).toBeVisible();
  await expect(page.getByTestId('phone-task-TT-130')).toBeVisible();

  // The long team: the week row follows its lanes and the dates stick on top.
  await page.setViewportSize(PHONE);
  await page.goto('/?phone=1&long=1');
  await expect(page.getByTestId('phone-root')).toBeVisible();
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await expect(page.getByTestId('phone-root')).toBeVisible();
  await selectSidorov(page);
  await page.getByTestId('phone-view-week').click();
  const weekGeometry = await page.evaluate(() => {
    const row = document.querySelector('[data-testid^="phone-week-row-"]') as HTMLElement;
    const bars = row.querySelector('.phone-week-bars') as HTMLElement;
    const rowRect = bars.getBoundingClientRect();
    const barRects = [...bars.querySelectorAll('.phone-week-bar')].map((bar) =>
      bar.getBoundingClientRect(),
    );
    return {
      height: bars.style.height,
      inside: barRects.every(
        (bar) => bar.top >= rowRect.top - 0.5 && bar.bottom <= rowRect.bottom + 0.5,
      ),
    };
  });
  expect(weekGeometry.height).toBe('62px');
  expect(weekGeometry.inside).toBe(true);

  const sticky = await page.evaluate(async () => {
    window.scrollTo(0, document.documentElement.scrollHeight);
    await new Promise((resolve) => requestAnimationFrame(() => resolve(null)));
    const head = document.querySelector('.phone-week-head') as HTMLElement;
    const rect = head.getBoundingClientRect();
    return {
      scrollY: window.scrollY,
      top: rect.top,
      bottom: rect.bottom,
      viewport: window.innerHeight,
    };
  });
  expect(sticky.scrollY).toBeGreaterThan(0);
  expect(sticky.top).toBeGreaterThanOrEqual(0);
  expect(sticky.top).toBeLessThan(80);
  expect(sticky.bottom).toBeGreaterThan(0);
  await expect(page.getByTestId('phone-week-day-2026-12-09')).toBeVisible();
});

test('R20 before the choice the phone invites to select an employee and a day', async ({ page }) => {
  await openPhone(page);
  await expect(page.getByTestId('phone-day-tasks-invite')).toBeVisible();
  await expect(page.getByTestId('phone-day-tasks-empty')).toHaveCount(0);
  const employees = page.locator('[data-testid^="phone-employee-"]');
  const ivanov = employees.nth(1);
  const employeeId = (await ivanov.getAttribute('data-testid'))!.replace('phone-employee-', '');
  const day = page.locator(`[data-testid="phone-day-${employeeId}-2026-12-09"]`);
  await day.click();
  await expect(page.getByTestId('phone-selected')).toContainText('Иванов');
  await expect(page.getByTestId('phone-selected')).toContainText('9 декабря');
  await expect(ivanov).toHaveClass(/is-active/);
  await expect(day).toHaveClass(/is-selected/);
  await expect(page.getByTestId('phone-day-tasks-empty')).toBeVisible();

  // The pair of the employee and the day survives the restart of the screen.
  await page.reload();
  await expect(page.getByTestId('phone-root')).toBeVisible();
  await expect(page.getByTestId('phone-selected')).toContainText('Иванов');
  await expect(page.locator(`[data-testid="phone-employee-${employeeId}"]`)).toHaveClass(/is-active/);
  await expect(page.locator(`[data-testid="phone-day-${employeeId}-2026-12-09"]`)).toHaveClass(
    /is-selected/,
  );
});

test('R21 the lower navigation closes the card, keeps the active tab and the registry query (R21)', async ({
  page,
}) => {
  await openPhone(page);
  await page.getByTestId('phone-nav-tasks').click();
  await page.getByTestId('phone-search').fill('Реализация');
  await expect(page.getByTestId('phone-registry-TT-127')).toBeVisible();
  await expect(page.getByTestId('phone-registry-TT-152')).toHaveCount(0);

  await page.getByTestId('phone-registry-TT-127').click();
  await expect(page.getByTestId('phone-task-reader')).toBeVisible();
  // The lower navigation closes the card and shows the chosen section.
  await page.getByTestId('phone-nav-team').click();
  await expect(page.getByTestId('phone-task-reader')).toHaveCount(0);
  await expect(page.getByTestId('phone-team')).toBeVisible();
  await expect(page.getByTestId('phone-nav-team')).toHaveAttribute('aria-current', 'page');
  await expect(page.getByTestId('phone-nav-team')).toHaveClass(/is-active/);

  // The query survives the return to the registry.
  await page.getByTestId('phone-nav-tasks').click();
  await expect(page.getByTestId('phone-search')).toHaveValue('Реализация');
  await expect(page.getByTestId('phone-registry-TT-127')).toBeVisible();
  await expect(page.getByTestId('phone-registry-TT-152')).toHaveCount(0);

  // The close button returns to the same query as well.
  await page.getByTestId('phone-registry-TT-127').click();
  await page.getByTestId('phone-task-close').click();
  await expect(page.getByTestId('phone-task-reader')).toHaveCount(0);
  await expect(page.getByTestId('phone-search')).toHaveValue('Реализация');
});

test('R22 the card shows Russian labels and dates and opens only the validated Jira link', async ({
  browser,
  page,
}) => {
  await openPhone(page);
  await page.getByTestId('phone-nav-tasks').click();
  await page.getByTestId('phone-search').fill('Реализация');
  await page.getByTestId('phone-registry-TT-127').click();
  await expect(page.getByTestId('phone-reader-status')).toHaveText('В работе');
  await expect(page.getByTestId('phone-reader-periods')).toContainText('09.12.2026 — 11.12.2026');
  await expect(page.getByTestId('phone-reader-history')).toContainText('Статус: Открыта → В работе');
  await expect(page.getByTestId('phone-reader-history')).toContainText('Начали подключение к SMTP.');
  const readerText = await page.getByTestId('phone-task-reader').textContent();
  expect(readerText ?? '').not.toContain('status_changed');
  expect(readerText ?? '').not.toContain('2026-12-09');

  // The Jira button opens the validated address of the stored base.
  await page.evaluate(() => {
    const w = window as unknown as { __opened?: string[][]; open: (...args: unknown[]) => Window | null };
    w.__opened = [];
    w.open = (...args: unknown[]) => {
      w.__opened!.push(args.map(String));
      return null;
    };
  });
  await page.getByTestId('phone-reader-jira').click();
  await expect
    .poll(() =>
      page.evaluate(() => (window as unknown as { __opened?: string[][] }).__opened?.length ?? 0),
    )
    .toBe(1);
  const opened = await page.evaluate(
    () => (window as unknown as { __opened: string[][] }).__opened[0],
  );
  expect(opened[0]).toBe('https://jira.example.com/browse/TT-127');

  // A broken base of the stored copy never reaches the browser and is reported.
  const ws = makePhoneDemo();
  const broken = {
    ...ws,
    settings: { ...ws.settings, jiraBaseUrl: 'javascript://evil' },
  };
  const snapshot = {
    schemaVersion: 1,
    serverId: 'srv-1',
    datasetId: ws.datasetId,
    generationId: ws.generationId,
    rev: 12,
    createdAt: '2026-12-09T10:00:00Z',
    asOfDay: '2026-12-09',
    payload: broken,
  };
  const context = await browser.newContext({
    viewport: PHONE,
    userAgent: IPHONE_UA,
    locale: 'ru-RU',
  });
  await context.addInitScript((copy) => {
    localStorage.setItem('traceteam.phone.copy', JSON.stringify(copy));
    localStorage.removeItem('traceteam.phone.config');
  }, snapshot);
  const realPage = await context.newPage();
  await realPage.goto('/');
  await expect(realPage.getByTestId('phone-nav')).toBeVisible();
  await realPage.evaluate(() => {
    const w = window as unknown as { __opened?: string[][]; open: (...args: unknown[]) => Window | null };
    w.__opened = [];
    w.open = (...args: unknown[]) => {
      w.__opened!.push(args.map(String));
      return null;
    };
  });
  await realPage.getByTestId('phone-nav-tasks').click();
  await realPage.getByTestId('phone-search').fill('Реализация');
  await realPage.getByTestId('phone-registry-TT-127').click();
  await realPage.getByTestId('phone-reader-jira').click();
  await expect(realPage.getByTestId('phone-reader-jira-error')).toContainText('http:// или https://');
  expect(
    await realPage.evaluate(() => (window as unknown as { __opened?: string[][] }).__opened?.length ?? 0),
  ).toBe(0);
  await context.close();
});

test('R23 the phone analytics repeats the computer report: period, filters, comparison and zero capacity', async ({
  page,
}) => {
  const ws = makePhoneDemo();
  const siderov = ws.employees.find((employee) => employee.fullName === 'Сидоров Алексей')!;
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await openPhone(page);
  await page.getByTestId('phone-nav-analytics').click();

  const week = analyticsView(ws, reportFilter({ from: '2026-12-07', to: '2026-12-13' }));
  await expect(page.getByTestId('phone-analytics-period')).toHaveText('7–13 декабря 2026');
  await expect(page.getByTestId('analytics-load-hours')).toContainText(
    `${hours(week.load.minutes)} из ${hours(week.load.availableMin)} ч`,
  );
  await expect(page.getByTestId('analytics-load-hours')).toContainText(
    percentText(week.load.percent),
  );
  for (const id of [
    'analytics-totals',
    'analytics-timeline',
    'analytics-workload',
    'analytics-deadlines',
    'analytics-worktypes',
    'analytics-forecast',
    'analytics-planfact',
  ]) {
    await expect(page.getByTestId(id)).toBeVisible();
  }
  await expect(page.getByTestId('analytics-export')).toHaveCount(0);

  // Arbitrary period: month, single day and the step of a week.
  const from = page.getByTestId('phone-analytics-period-from');
  const to = page.getByTestId('phone-analytics-period-to');
  await from.fill('2026-12-01');
  await to.fill('2026-12-31');
  await expect(page.getByTestId('phone-analytics-period')).toHaveText('1–31 декабря 2026');
  await expect(page.getByTestId('totals-period')).toContainText('1–31 декабря 2026');
  await expect(page.getByTestId('timeline-title')).toContainText('1–31 декабря 2026');
  await from.fill('2026-12-09');
  await to.fill('2026-12-09');
  await expect(page.getByTestId('phone-analytics-period')).toHaveText('9 декабря 2026');
  await from.fill('2026-12-07');
  await to.fill('2026-12-13');
  await page.getByTestId('phone-analytics-period-prev').click();
  await expect(page.getByTestId('phone-analytics-period')).toHaveText('30 ноября – 6 декабря 2026');
  await page.getByTestId('phone-analytics-period-next').click();
  await expect(page.getByTestId('phone-analytics-period')).toHaveText('7–13 декабря 2026');

  // Invalid dates keep the last correct report and explain the reason.
  await from.fill('');
  await expect(page.getByTestId('phone-analytics-period-error')).toContainText('корректные даты');
  await expect(page.getByTestId('phone-analytics-period')).toHaveText('7–13 декабря 2026');
  await expect(page.getByTestId('analytics-load-hours')).toContainText(
    `${hours(week.load.minutes)} из ${hours(week.load.availableMin)} ч`,
  );
  await from.fill('2026-12-07');
  await expect(page.getByTestId('phone-analytics-period-error')).toHaveCount(0);

  // Filters of the computer through the same analyticsView.
  await page.getByTestId('analytics-filter-employees-summary').click();
  await page.getByTestId(`analytics-filter-employees-${siderov.fullName}`).check();
  await page.getByTestId('analytics-filter-employees-summary').click();
  const filtered = analyticsView(
    ws,
    reportFilter({ from: '2026-12-07', to: '2026-12-13', employeeIds: [siderov.id] }),
  );
  await expect(page.getByTestId('workload-list').locator('li')).toHaveCount(1);
  await expect(page.getByTestId('workload-total-hours')).toContainText(
    `${hours(filtered.load.minutes)} из ${hours(filtered.load.availableMin)} ч`,
  );

  // Comparison with the previous period keeps the same filters.
  await page.getByTestId('phone-analytics-comparison-select').selectOption('previous');
  await expect(page.getByTestId('analytics-comparison')).toBeVisible();
  await expect(page.getByTestId('comparison-upper')).toContainText('ч');

  // The state of the analytics lives above the section and survives the switch.
  await page.getByTestId('phone-nav-plan').click();
  await page.getByTestId('phone-nav-analytics').click();
  await expect(page.getByTestId('phone-analytics-period')).toHaveText('7–13 декабря 2026');
  await expect(page.getByTestId('phone-analytics-comparison-select')).toHaveValue('previous');
  await expect(page.getByTestId('workload-list').locator('li')).toHaveCount(1);

  // Zero capacity is "Нет доступного времени", not 0%: vacation on 21–25 December.
  await page.getByTestId('analytics-filter-toggle').click();
  await page.getByTestId('analytics-filter-reset').click();
  await page.getByTestId('analytics-filter-toggle').click();
  await to.fill('2026-12-25');
  await from.fill('2026-12-21');
  await page.getByTestId('analytics-filter-employees-summary').click();
  await page.getByTestId(`analytics-filter-employees-${siderov.fullName}`).check();
  await page.getByTestId('analytics-filter-employees-summary').click();
  await expect(page.getByTestId('phone-analytics-period')).toHaveText('21–25 декабря 2026');
  await expect(page.getByTestId('workload-total-hours')).toContainText('Нет доступного времени');
  await expect(page.getByTestId('workload-total-hours')).not.toContainText('0%');

  // Both themes and both orientations keep the screen within the viewport.
  for (const theme of ['light', 'dark']) {
    await page.getByTestId('phone-nav-more').click();
    await page.getByTestId(`phone-theme-${theme}`).click();
    await page.getByTestId('phone-nav-analytics').click();
    for (const size of [PHONE, { width: 844, height: 390 }]) {
      await page.setViewportSize(size);
      await expect(page.getByTestId('phone-analytics')).toBeVisible();
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      expect(overflow).toBeLessThanOrEqual(1);
    }
    await page.setViewportSize(PHONE);
  }
  expect(errors).toEqual([]);
});

test('R23 the registry filters of the phone work through queryTree and reset with the query', async ({
  page,
}) => {
  await openPhone(page);
  await page.getByTestId('phone-nav-tasks').click();
  const rows = page.locator('.phone-task-rows li');
  await expect(rows).toHaveCount(4);

  await page.getByTestId('phone-registry-filter-employee').selectOption({ label: 'Сидоров Алексей' });
  await page.getByTestId('phone-registry-filter-status').selectOption('active');
  await page.getByTestId('phone-search').fill('Реализация');
  await expect(rows).toHaveCount(1);
  await expect(page.getByTestId('phone-registry-row-TT-127')).toBeVisible();
  await page.getByTestId('phone-registry-filter-status').selectOption('open');
  await expect(page.getByTestId('phone-tasks-empty')).toBeVisible();
  await page.getByTestId('phone-search').fill('');
  await expect(rows).toHaveCount(1);
  await expect(page.getByTestId('phone-registry-row-TT-131')).toBeVisible();

  // The reset clears the filters and the text query together.
  await page.getByTestId('phone-registry-filter-reset').click();
  await expect(page.getByTestId('phone-search')).toHaveValue('');
  await expect(page.getByTestId('phone-registry-filter-employee')).toHaveValue('');
  await expect(page.getByTestId('phone-registry-filter-status')).toHaveValue('');
  await expect(rows).toHaveCount(4);

  await page.getByTestId('phone-registry-filter-worktype').selectOption({ label: 'Тестирование' });
  await expect(rows).toHaveCount(2);
  await expect(page.getByTestId('phone-registry-row-TT-130')).toBeVisible();
  await expect(page.getByTestId('phone-registry-row-TT-131')).toBeVisible();
  await expect(page.getByTestId('phone-registry-row-TT-127')).toHaveCount(0);
});

test('R23 the daily section separates the draft from the history and opens the saved snapshot without editing', async ({
  page,
}) => {
  await openPhone(page);
  await page.getByTestId('phone-nav-more').click();
  const draft = page.getByTestId('phone-daily-draft-00000000-0000-4000-8000-000000000962');
  await expect(draft).toContainText('Черновик следующей встречи.');
  await expect(draft.locator('button')).toHaveCount(0);

  await page.getByTestId('phone-daily-open-00000000-0000-4000-8000-000000000961').click();
  const snapshot = page.getByTestId('phone-daily-snapshot');
  await expect(snapshot).toContainText('Реализация SMTP-коннектора');
  await expect(snapshot).toContainText('TT-127');
  await expect(snapshot).toContainText('Обсудили запуск SMTP-коннектора.');
  await expect(snapshot.locator('textarea')).toHaveCount(0);
  await expect(snapshot).toContainText('Составных задач');
  await expect(
    page.getByRole('button', { name: /Редактировать|Удалить|Завершить|Создать|Добавить/ }),
  ).toHaveCount(0);
  await page.getByTestId('phone-daily-close').click();
  await expect(page.getByTestId('phone-daily-snapshot')).toHaveCount(0);
});

test('T37 the real phone branch without a copy shows one explanation and the pairing path (review #06, #39)', async ({
  browser,
}) => {
  const context = await browser.newContext({ viewport: PHONE, userAgent: IPHONE_UA, locale: 'ru-RU' });
  const page = await context.newPage();
  await page.goto('/');
  await expect(page.getByTestId('phone-root')).toBeVisible();
  await expect(page.getByTestId('phone-empty')).toBeVisible();
  // One explanation and one pairing action: the absence of the copy is not
  // reported twice.
  await expect(page.getByText(/Локальной копии/)).toHaveCount(1);
  await expect(page.getByTestId('phone-sync-copy')).toHaveCount(0);
  await page.getByTestId('phone-sync-pair').click();
  await expect(page.getByTestId('pair-phone')).toBeVisible();

  // Without the camera the scan reports the refusal and stays retryable.
  await page.getByTestId('pair-scan').click();
  await expect(page.getByTestId('pair-error')).toBeVisible();
  await expect(page.getByTestId('pair-scan')).toContainText('Повторить сканирование');

  // The path without the camera: the manual code reaches the pairing attempt
  // and the browser stand honestly reports that the native pairing is absent.
  await page.getByTestId('pair-manual-toggle').click();
  await page.getByTestId('pair-manual-input').fill('traceteam-pair-v1:wrong');
  await page.getByTestId('pair-manual-submit').click();
  await expect(page.getByTestId('pair-error')).toContainText('Сопряжение доступно только в приложении на iPhone');
  await context.close();
});

test('T37 the real phone branch reads the stored copy and takes the day and theme from the snapshot and the system (review #39)', async ({
  browser,
}) => {
  const context = await browser.newContext({
    viewport: PHONE,
    userAgent: IPHONE_UA,
    locale: 'ru-RU',
    colorScheme: 'dark',
  });
  const ws = makePhoneDemo();
  const snapshot = {
    schemaVersion: 1,
    serverId: 'srv-1',
    datasetId: ws.datasetId,
    generationId: ws.generationId,
    rev: 12,
    createdAt: '2026-12-09T10:00:00Z',
    asOfDay: '2026-12-10',
    payload: { ...ws, asOfDay: '2026-12-10' },
  };
  await context.addInitScript((copy) => {
    localStorage.setItem('traceteam.phone.copy', JSON.stringify(copy));
    localStorage.removeItem('traceteam.phone.config');
    localStorage.setItem('traceteam.phone.sync', JSON.stringify({ lastSuccessAt: 1_700_000_100 }));
  }, snapshot);
  const page = await context.newPage();
  await page.goto('/');
  await expect(page.getByTestId('phone-nav')).toBeVisible();
  // The system dark theme is applied on the first run.
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  // The first day is taken from the snapshot and is not saved as an explicit choice.
  expect(await page.evaluate(() => localStorage.getItem('traceteam.phone.config'))).toBeNull();
  const employee = page.locator('[data-testid^="phone-employee-"]').first();
  await employee.click();
  await page.getByTestId('phone-view-week').click();
  await expect(page.getByTestId('phone-selected')).toContainText('10 декабря');

  // Reading works with the network switched off.
  await context.setOffline(true);
  await page.getByTestId('phone-nav-team').click();
  await expect(page.getByTestId('phone-team')).toBeVisible();
  await page.getByTestId('phone-nav-tasks').click();
  await expect(page.getByTestId('phone-tasks')).toBeVisible();
  await page.getByTestId('phone-nav-more').click();
  await expect(page.getByTestId('phone-more')).toBeVisible();
  // The saved snapshot is readable offline after the task changed on the computer.
  await page.getByTestId('phone-daily-open-00000000-0000-4000-8000-000000000961').click();
  await expect(page.getByTestId('phone-daily-snapshot')).toContainText('Реализация SMTP-коннектора');
  await expect(page.getByTestId('phone-daily-snapshot')).toContainText(
    'Обсудили запуск SMTP-коннектора.',
  );
  await page.getByTestId('phone-daily-close').click();

  // The explicit theme is applied; the system choice follows the dark OS
  // instead of being replaced by light (review #39).
  await page.getByTestId('phone-theme-light').click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await page.getByTestId('phone-theme-system').click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await context.setOffline(false);
  await context.close();
});

test('G09 G12 planner actions fit on small phones and week rows select without changing the day', async ({page}) => {
  await openPhone(page);
  for (const width of [320, 375, 390, 430]) {
    await page.setViewportSize({width, height: 667});
    for (const id of ['phone-person-select', 'phone-day-today', 'phone-exact-day']) {
      const box = await page.getByTestId(id).boundingBox();
      expect(box!.x).toBeGreaterThanOrEqual(0);
      expect(box!.x + box!.width).toBeLessThanOrEqual(width);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
  }
  await page.getByTestId('phone-exact-day').click();
  await page.locator('.phone-week-name').filter({hasText:'Сидоров'}).click();
  await expect(page.getByTestId('phone-selected')).toContainText('9 декабря');
  await expect(page.getByTestId('phone-task-TT-127')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(430);
});
