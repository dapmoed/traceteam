import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

test.use({ locale: 'ru-RU' });

const calendarFile = resolve(process.cwd(), 'tests/fixtures/calendar/ru-2026.json');

test('T24 the local calendar file is previewed and loaded only by an explicit command', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  await page.getByTestId('nav-settings').click();
  await page.getByTestId('settings-section-calendar').click();
  await expect(page.getByTestId('calendar-screen')).toBeVisible();

  await page.getByTestId('calendar-year').fill('2026');
  await page.getByTestId('calendar-file').setInputFiles(calendarFile);

  await expect(page.getByTestId('calendar-preview')).toBeVisible();
  await expect(page.getByTestId('calendar-summary-total')).toContainText('365');
  await expect(page.getByTestId('calendar-summary-holidays')).not.toContainText('0');
  await expect(page.getByTestId('calendar-summary-short')).toContainText('1');
  await expect(page.getByTestId('calendar-summary-saturdays')).not.toContainText('0');
  await expect(page.getByTestId('calendar-issues')).toHaveCount(0);

  // The markers of the sample days are shown in the preview.
  await expect(page.getByTestId('calendar-change-2026-11-03')).toContainText('*');
  await expect(page.getByTestId('calendar-change-2026-11-04')).toContainText('День народного единства');
  await expect(page.getByTestId('calendar-change-2026-12-31')).toContainText('выходной');

  await page.getByTestId('calendar-apply').click();
  await expect(page.getByTestId('calendar-notice')).toContainText('Календарь загружен');
});

test('T24 a manual correction is saved and shown in the list', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  await page.getByTestId('nav-settings').click();
  await page.getByTestId('settings-section-calendar').click();

  await page.getByTestId('calendar-manual-day').fill('2026-11-04');
  await page.getByTestId('calendar-manual-kind').selectOption('workday');
  await page.getByTestId('calendar-manual-minutes').fill('480');
  await page.getByTestId('calendar-manual-label').fill('Рабочий день по решению команды');
  await page.getByTestId('calendar-manual-save').click();

  await expect(page.getByTestId('calendar-notice')).toContainText('Ручная поправка сохранена');
  await expect(page.getByTestId('calendar-overrides')).toContainText('04.11.2026');
});


function modifiedCalendar(mutate: (calendar: { months: Array<{ month: number; days: Array<Record<string, unknown>> }> }) => void): string {
  const calendar = JSON.parse(readFileSync(calendarFile, 'utf8')) as {
    months: Array<{ month: number; days: Array<Record<string, unknown>> }>;
  };
  mutate(calendar);
  return JSON.stringify(calendar);
}

async function openCalendar(page: import('@playwright/test').Page): Promise<void> {
  await page.getByTestId('nav-settings').click();
  await page.getByTestId('settings-section-calendar').click();
  await expect(page.getByTestId('calendar-screen')).toBeVisible();
  await page.getByTestId('calendar-year').fill('2026');
}

test('T24 a repeated version of the year updates a removed exception and keeps the manual layer', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  await openCalendar(page);
  await page.getByTestId('calendar-file').setInputFiles(calendarFile);
  await expect(page.getByTestId('calendar-preview')).toBeVisible();
  await page.getByTestId('calendar-apply').click();
  await expect(page.getByTestId('calendar-notice')).toContainText('Календарь загружен');

  // A manual correction on another day survives the next import.
  await page.getByTestId('calendar-manual-day').fill('2026-11-05');
  await page.getByTestId('calendar-manual-kind').selectOption('short');
  await page.getByTestId('calendar-manual-minutes').fill('360');
  await page.getByTestId('calendar-manual-label').fill('Командный сокращённый день');
  await page.getByTestId('calendar-manual-save').click();
  await expect(page.getByTestId('calendar-notice')).toContainText('Ручная поправка сохранена');

  // The new version of the year no longer has the November 4 holiday.
  const nextYear = modifiedCalendar((calendar) => {
    const november = calendar.months.find((m) => m.month === 11)!;
    const day4 = november.days.find((d) => d.day === 4)!;
    Object.assign(day4, {
      isWorking: true,
      isDayOff: false,
      isShortened: false,
      holiday: null,
      transfer: null,
    });
  });
  await page.getByTestId('calendar-file').setInputFiles({
    name: 'ru-2026-next.json',
    mimeType: 'application/json',
    buffer: Buffer.from(nextYear, 'utf8'),
  });
  await expect(page.getByTestId('calendar-preview')).toBeVisible();
  // The preview compares with the stored import layer and marks the manual day.
  await expect(page.getByTestId('calendar-change-2026-11-04')).toContainText('holiday, 0 мин');
  await expect(page.getByTestId('calendar-change-2026-11-05')).toContainText('ручная поправка');
  await page.getByTestId('calendar-apply').click();
  await expect(page.getByTestId('calendar-notice')).toContainText('Календарь загружен');
  await expect(page.getByTestId('calendar-overrides')).toContainText('05.11.2026');

  // The next preview sees the replaced import value, not the old holiday.
  await page.getByTestId('calendar-file').setInputFiles(calendarFile);
  await expect(page.getByTestId('calendar-change-2026-11-04')).toContainText('workday, 480 мин');
});

test('T24 a calendar conflict shows both bounds and moves only the selected work', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  await openCalendar(page);

  const withHoliday = modifiedCalendar((calendar) => {
    const december = calendar.months.find((m) => m.month === 12)!;
    const day10 = december.days.find((d) => d.day === 10)!;
    Object.assign(day10, {
      isWorking: false,
      isDayOff: true,
      isShortened: false,
      holiday: { name: 'День народного единства', description: 'Праздник' },
      transfer: null,
    });
  });
  await page.getByTestId('calendar-file').setInputFiles({
    name: 'ru-2026-dec10.json',
    mimeType: 'application/json',
    buffer: Buffer.from(withHoliday, 'utf8'),
  });
  await expect(page.getByTestId('calendar-preview')).toBeVisible();
  const conflicts = page.getByTestId('calendar-conflicts');
  await expect(conflicts).toBeVisible();
  const selectedSummary = page.getByTestId('calendar-conflict-selected');
  await expect(selectedSummary).toContainText('Выбрано к переносу:');

  const smtp = conflicts.locator('.conflicts-item', { hasText: 'Реализация SMTP-коннектора' });
  const parallel = conflicts.locator('.conflicts-item', { hasText: 'Параллельная доработка API почты' });
  await expect(smtp).toBeVisible();
  await expect(parallel).toBeVisible();
  await expect(smtp).toContainText('Прежние границы');
  await expect(smtp).toContainText('После переноса');
  await expect(parallel).toContainText('Прежние границы');

  const smtpCheck = smtp.locator('input[type="checkbox"]');
  const parallelCheck = parallel.locator('input[type="checkbox"]');
  await expect(smtpCheck).toBeChecked();
  await expect(parallelCheck).toBeChecked();
  await parallelCheck.uncheck();
  await expect(parallelCheck).not.toBeChecked();
  await expect(smtpCheck).toBeChecked();

  await page.getByTestId('calendar-apply').click();
  await expect(page.getByTestId('calendar-notice')).toContainText('Календарь загружен');

  await page.getByTestId('nav-planner').click();
  await expect(page.getByTestId('planner')).toBeVisible();
  const smtpBar = page.locator('.task-bar[data-task-key="TT-127"]').first();
  const parallelBar = page.locator('.task-bar[data-task-key="TT-130"]').first();
  await expect(smtpBar).toBeVisible();
  await expect(parallelBar).toBeVisible();
  // The selected work moved after the holiday, the unselected kept its plan.
  await expect(smtpBar).toHaveAttribute('data-start', '2026-12-11');
  await expect(parallelBar).toHaveAttribute('data-start', '2026-12-10');
});

test('T24 the working week can be changed, cancelled and saved', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  await page.getByTestId('nav-settings').click();
  await page.getByTestId('settings-section-calendar').click();
  await expect(page.getByTestId('calendar-week')).toBeVisible();

  const saturday = page.getByTestId('calendar-week-day-5');
  const duration = page.getByTestId('calendar-week-duration');
  await expect(saturday).toHaveAttribute('aria-pressed', 'false');
  await expect(duration).toHaveValue('480');

  const opsBefore = Number((await page.getByTestId('workspace-demo').getAttribute('data-ops')) ?? '0');
  // Cancel restores the draft without any command.
  await saturday.click();
  await expect(saturday).toHaveAttribute('aria-pressed', 'true');
  await duration.selectOption('420');
  await page.getByTestId('calendar-week-cancel').click();
  await expect(saturday).toHaveAttribute('aria-pressed', 'false');
  await expect(duration).toHaveValue('480');
  await expect(page.getByTestId('workspace-demo')).toHaveAttribute('data-ops', String(opsBefore));

  // Save changes the standard week and the length of the working day.
  await saturday.click();
  await duration.selectOption('420');
  await page.getByTestId('calendar-week-save').click();
  await expect(page.getByTestId('calendar-notice')).toContainText('Рабочая неделя сохранена');
  await expect(saturday).toHaveAttribute('aria-pressed', 'true');
  await expect(duration).toHaveValue('420');
  await expect.poll(async () => Number((await page.getByTestId('workspace-demo').getAttribute('data-ops')) ?? '0')).toBeGreaterThan(opsBefore);
});

test('T24 the approved source is loaded only by an explicit request, and offline keeps the calendar', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const sourceBody = readFileSync(calendarFile, 'utf8');
  await page.route('https://xmlcalendar.ru/**', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      headers: { 'access-control-allow-origin': '*' },
      body: sourceBody,
    });
  });
  await page.goto('/');
  await openCalendar(page);
  await page.getByTestId('calendar-source-load').click();
  await expect(page.getByTestId('calendar-preview')).toBeVisible();
  await expect(page.getByTestId('calendar-summary-total')).toContainText('365');
  await page.getByTestId('calendar-apply').click();
  await expect(page.getByTestId('calendar-notice')).toContainText('Календарь загружен');

  await page.unroute('https://xmlcalendar.ru/**');
  await page.route('https://xmlcalendar.ru/**', async (route) => {
    await route.abort();
  });
  await page.getByTestId('calendar-source-load').click();
  await expect(page.getByTestId('calendar-error')).toContainText('Нет доступа к источнику календаря');
  await expect(page.getByTestId('calendar-preview')).toHaveCount(0);

  // The autonomous local import still works after the network failure.
  await page.getByTestId('calendar-file').setInputFiles(calendarFile);
  await expect(page.getByTestId('calendar-preview')).toBeVisible();
  await page.getByTestId('calendar-apply').click();
  await expect(page.getByTestId('calendar-notice')).toContainText('Календарь загружен');
});
