import { test, expect, devices } from '@playwright/test';

test('T01 desktop shell loads', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByTestId('shell')).toBeVisible();
});

test('T01 phone shell shows read only label', async ({ browser }) => {
  const context = await browser.newContext({ ...devices['iPhone 13'] });
  const page = await context.newPage();
  await page.goto('http://localhost:1420/');
  await expect(page.getByTestId('phone-root')).toBeVisible();
  await expect(page.getByText('Просмотр')).toBeVisible();
  await context.close();
});
