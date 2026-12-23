import { test, expect, devices } from '@playwright/test';

test('T03 shell renders navigation and switches theme', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  await expect(page.getByTestId('shell')).toBeVisible();
  const nav = page.getByRole('navigation', { name: 'Основные разделы' });
  await expect(nav.getByRole('button')).toHaveCount(5);
  await expect(page.getByTestId('nav-settings')).toBeVisible();
  const before = await page.locator('html').getAttribute('data-theme');
  await page.getByTestId('theme-toggle').click();
  await expect(page.locator('html')).not.toHaveAttribute('data-theme', before ?? 'light');
  await page.screenshot({ path: 'test-results/T03-shell-1440.png' });
});

test('T03 phone root stays separate', async ({ browser }) => {
  const context = await browser.newContext({ ...devices['iPhone 13'] });
  const page = await context.newPage();
  await page.goto('http://localhost:1420/');
  await expect(page.getByTestId('phone-root')).toBeVisible();
  await expect(page.getByTestId('shell')).toHaveCount(0);
  await context.close();
});
