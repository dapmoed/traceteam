import { test, expect, type Page } from '@playwright/test';
import { makePhoneDemo } from '../src/dev/phoneDemo';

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
    datasetId: 'dataset-1',
    generationId: 'generation-1',
    rev: 12,
    createdAt: '2026-12-09T10:00:00Z',
    asOfDay: '2026-12-10',
    payload: ws,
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

  // The explicit theme is applied; the system choice follows the dark OS
  // instead of being replaced by light (review #39).
  await page.getByTestId('phone-theme-light').click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await page.getByTestId('phone-theme-system').click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await context.setOffline(false);
  await context.close();
});
