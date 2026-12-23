import { test, expect, type Page } from '@playwright/test';

test.use({ locale: 'ru-RU' });

async function openSettings(page: Page): Promise<void> {
  await page.goto('/');
  await page.getByTestId('nav-settings').click();
  await expect(page.getByTestId('settings-screen')).toBeVisible();
}

test('template editor keeps fields aligned and usable', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openSettings(page);
  await page.getByTestId('settings-menu').getByRole('button', { name: 'Шаблоны' }).click();
  const editor = page.getByTestId('templates-screen');
  await expect(editor.getByRole('heading', { name: 'Параметры шаблона' })).toBeVisible();
  const fields = editor.locator('input, select');
  const heights = await fields.evaluateAll((items) => items.map((item) => item.getBoundingClientRect().height));
  expect(new Set(heights)).toEqual(new Set([38]));
  await expect(page.getByTestId('new-row-title')).toBeVisible();
  await expect(page.getByTestId('edge-pred')).toBeVisible();
  await page.screenshot({ path: 'test-results/templates-layout.png' });
});

test('settings controls use aligned fields and persist the row-height slider', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openSettings(page);
  const generalFields = page.getByTestId('settings-general').locator('select');
  const generalPositions = await generalFields.evaluateAll((items) => items.map((item) => item.getBoundingClientRect().left));
  expect(new Set(generalPositions).size).toBe(1);
  await page.getByTestId('settings-section-planner').click();
  const slider = page.getByTestId('settings-planner-row-height');
  await expect(slider).toHaveAttribute('type', 'range');
  const dimensions = await page.getByTestId('settings-planner').locator('select, input[type=range]').evaluateAll((items) =>
    items.map((item) => ({ left: item.getBoundingClientRect().left, width: item.getBoundingClientRect().width })));
  expect(new Set(dimensions.map((item) => `${item.left}:${item.width}`)).size).toBe(1);
  await slider.fill('80');
  await expect(page.getByTestId('settings-planner')).toContainText('80');
  await page.reload();
  await page.getByTestId('nav-settings').click();
  await page.getByTestId('settings-section-planner').click();
  await expect(slider).toHaveValue('80');
});

test('calendar file selector and directory add action align with fields', async ({ page }) => {
  await openSettings(page);
  await page.getByTestId('settings-section-calendar').click();
  const file = page.locator('.settings-file-picker');
  await expect(file).toBeVisible();
  expect(await file.evaluate((el) => el.getBoundingClientRect().height)).toBe(38);
  await page.getByTestId('settings-section-directories').click();
  const bottom = await page.getByTestId('new-role-name').evaluate((el) => el.getBoundingClientRect().bottom);
  const buttonBottom = await page.getByTestId('add-role').evaluate((el) => el.getBoundingClientRect().bottom);
  expect(buttonBottom).toBe(bottom);
});

test('directory colors use a picker for roles and work types', async ({ page }) => {
  await openSettings(page);
  await page.getByTestId('settings-section-directories').click();
  const roleColor = page.locator('[data-testid^="role-color-"]').first();
  await expect(roleColor).toHaveAttribute('type', 'color');
  await roleColor.fill('#123456');
  await expect(roleColor).toHaveValue('#123456');
  await page.getByTestId('settings-section-general').click();
  await page.getByTestId('settings-section-directories').click();
  await expect(page.locator('[data-testid^="role-color-"]').first()).toHaveValue('#123456');
  await page.getByTestId('dir-tab-workTypes').click();
  await expect(page.locator('[data-testid^="work-type-color-"]').first()).toHaveAttribute('type', 'color');
  await expect(page.getByTestId('new-work-type-color')).toHaveAttribute('type', 'color');
});

test('T33 the menu holds the twelve approved sections', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openSettings(page);

  const items = page.getByTestId('settings-menu').getByRole('button');
  await expect(items).toHaveCount(12);
  await expect(items.nth(0)).toHaveText('Общие');
  await expect(items.nth(1)).toHaveText('Планировщик');
  await expect(items.nth(2)).toHaveText('Цветовая схема');
  await expect(items.nth(3)).toHaveText('Рабочий календарь');
  await expect(items.nth(4)).toHaveText('Справочники');
  await expect(items.nth(5)).toHaveText('Шаблоны');
  await expect(items.nth(6)).toHaveText('Jira');
  await expect(items.nth(7)).toHaveText('Синхронизация');
  await expect(items.nth(8)).toHaveText('Резервное копирование');
  await expect(items.nth(9)).toHaveText('Корзина');
  await expect(items.nth(10)).toHaveText('Расширения');
  await expect(items.nth(11)).toHaveText('О приложении');
});

test('T33 the first run shows the approved values', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openSettings(page);

  await expect(page.getByTestId('settings-language')).toHaveValue('ru');
  await expect(page.getByTestId('settings-language')).toBeDisabled();
  await expect(page.getByTestId('settings-language-note')).toContainText('недоступны');
  await expect(page.getByTestId('settings-theme')).toHaveValue('system');
  await expect(page.getByTestId('settings-date-format')).toHaveValue('dd.MM.yyyy');
  await expect(page.getByTestId('settings-first-day')).toHaveCount(0);

  await page.getByTestId('settings-section-planner').click();
  await expect(page.getByTestId('settings-planner-scale')).toHaveValue('2');
  await expect(page.getByTestId('settings-planner-panel')).toHaveValue('bottom');
  await expect(page.getByTestId('settings-planner-row-height')).toHaveValue('56');
});

test('date format changes visible dates and survives a reload', async ({ page }) => {
  await page.goto('/?today=2026-12-09');
  await page.getByTestId('nav-settings').click();
  await page.getByTestId('settings-date-format').selectOption('yyyy-MM-dd');
  await page.getByTestId('nav-daily').click();
  await expect(page.getByTestId('daily-date')).toHaveText('2026-12-09');
  await page.getByTestId('nav-team').click();
  await expect(page.getByTestId('team-period')).toHaveText('2026-12-07 — 2026-12-13');
  await page.reload();
  await page.getByTestId('nav-settings').click();
  await expect(page.getByTestId('settings-date-format')).toHaveValue('yyyy-MM-dd');
  await page.getByTestId('settings-date-format').selectOption('dd/MM/yyyy');
  await page.getByTestId('nav-daily').click();
  await expect(page.getByTestId('daily-date')).toHaveText('09/12/2026');
});

test('T33 the theme and the panel position survive a restart', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openSettings(page);

  await page.getByTestId('settings-theme').selectOption('dark');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');

  await page.getByTestId('settings-section-planner').click();
  await page.getByTestId('settings-planner-panel').selectOption('side');
  await expect(page.getByTestId('settings-planner-panel')).toHaveValue('side');

  // The values are still there after a restart of the application.
  await page.reload();
  await page.getByTestId('nav-settings').click();
  await expect(page.getByTestId('settings-theme')).toHaveValue('dark');
  await page.getByTestId('settings-section-planner').click();
  await expect(page.getByTestId('settings-planner-panel')).toHaveValue('side');
});

test('T33 the reset of one group keeps the other groups', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openSettings(page);

  await page.getByTestId('settings-section-planner').click();
  await page.getByTestId('settings-planner-panel').selectOption('side');
  await page.getByTestId('settings-section-general').click();
  await page.getByTestId('settings-theme').selectOption('light');

  // The planner keeps its own group, the reset of the general group does not
  // touch it.
  await page.getByTestId('settings-section-planner').click();
  await expect(page.getByTestId('settings-planner-panel')).toHaveValue('side');
  await page.getByTestId('settings-section-general').click();
  await expect(page.getByTestId('settings-theme')).toHaveValue('light');
});

test('T33 the extensions list only the built-in adapters', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openSettings(page);

  await page.getByTestId('settings-section-extensions').click();
  await expect(page.getByTestId('settings-extensions-list')).toBeVisible();
  await expect(page.getByTestId('extension-state-jira-link')).toHaveText('Встроенный');
  await expect(page.getByTestId('extension-state-rf-calendar')).toHaveText('Встроенный');
  // Tempo is not presented as a working connector.
  await expect(page.getByTestId('extension-state-tempo-sync')).toHaveText('Отложено');
});

test('T33 the version and the order of the update are shown', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openSettings(page);

  await page.getByTestId('settings-section-about').click();
  await expect(page.getByTestId('settings-version')).not.toBeEmpty();
  await expect(page.getByTestId('settings-update-order')).toContainText('Резервная копия');
});
