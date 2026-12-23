import { test, expect, type Page } from '@playwright/test';

test.use({ locale: 'ru-RU' });

const PHONE = { width: 390, height: 844 };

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
