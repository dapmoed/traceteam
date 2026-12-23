import { test, expect, type Page } from '@playwright/test';

test.use({ locale: 'ru-RU' });

async function openTeam(page: Page): Promise<void> {
  await page.goto('/');
  await page.getByTestId('nav-team').click();
  await expect(page.getByTestId('team-screen')).toBeVisible();
}

function itemByName(page: Page, name: string) {
  return page.getByTestId('team-list').getByRole('button', { name: new RegExp(name) });
}

test('adding an employee opens a modal and closes on cancel, Escape or creation', async ({ page }) => {
  await openTeam(page);
  const add = page.getByTestId('team-add');
  const dialog = page.getByRole('dialog', { name: 'Новый сотрудник' });
  await add.click();
  await expect(dialog).toBeVisible();
  const fieldHeights = await dialog.locator('input[type="text"], input:not([type]), select').evaluateAll((fields) =>
    fields.map((field) => field.getBoundingClientRect().height),
  );
  expect(new Set(fieldHeights).size).toBe(1);
  const palettePositions = await dialog.locator('.employee-color-swatch, .employee-custom-color').evaluateAll((items) =>
    items.map((item) => item.getBoundingClientRect().top),
  );
  expect(new Set(palettePositions).size).toBe(1);
  await expect(page.getByTestId('employee-name')).toBeFocused();
  await page.getByTestId('employee-cancel').click();
  await expect(dialog).toHaveCount(0);
  await expect(add).toBeFocused();
  await add.click();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await add.click();
  await page.getByTestId('employee-name').fill('Тестовый Сотрудник');
  await dialog.getByRole('button', { name: 'Синий' }).click();
  await expect(dialog.getByRole('button', { name: 'Синий' })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('employee-color')).toHaveValue('#5b8def');
  await page.getByTestId('employee-submit').click();
  await expect(dialog).toHaveCount(0);
  await expect(itemByName(page, 'Тестовый Сотрудник')).toBeVisible();
  await expect(itemByName(page, 'Тестовый Сотрудник').locator('.team-avatar')).toHaveCSS('background-color', 'rgb(91, 141, 239)');
});

test('T26 the team list and the profile show the selected employee', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openTeam(page);

  await expect(page.getByTestId('team-count')).toHaveText('10');
  await itemByName(page, 'Сидоров').click();
  await expect(page.getByTestId('profile-name')).toContainText('Сидоров');
  await expect(page.getByTestId('profile-role')).not.toBeEmpty();

  // The load of the selected period is shown by hours and by duration.
  await expect(page.getByTestId('profile-load-hours')).toContainText('из');
  await expect(page.getByTestId('profile-load-days')).toContainText('дн.');

  // Switching to another employee keeps the period and changes the tasks.
  const period = await page.getByTestId('team-period').textContent();
  await itemByName(page, 'Иванов').click();
  await expect(page.getByTestId('profile-name')).toContainText('Иванов');
  await expect(page.getByTestId('team-period')).toHaveText(period ?? '');
});

test('T26 the profile tabs show tasks, absences, notes and analytics', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openTeam(page);
  await itemByName(page, 'Сидоров').click();

  await page.getByTestId('profile-tab-tasks').click();
  await expect(page.getByTestId('profile-tasks-tab')).toBeVisible();

  await page.getByTestId('profile-tab-calendar').click();
  await expect(page.getByTestId('employee-calendar')).toBeVisible();

  await page.getByTestId('profile-tab-absences').click();
  await expect(page.getByTestId('profile-absences-tab')).toBeVisible();

  await page.getByTestId('profile-tab-analytics').click();
  await expect(page.getByTestId('profile-analytics-peak')).not.toBeEmpty();
});

test('T26 a private note is visible only for its employee', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openTeam(page);
  await itemByName(page, 'Сидоров').click();
  await page.getByTestId('profile-tab-notes').click();

  await page.getByTestId('employee-note-input').fill('Обсудить с командой подключение SSO');
  await page.getByTestId('employee-note-date').fill('2026-12-09');
  await page.getByTestId('employee-note-time').fill('10:30');
  await page.getByTestId('employee-note-save').click();
  await expect(page.getByTestId('employee-notes')).toContainText('Обсудить с командой подключение SSO');

  // Another employee has no access to this note.
  await itemByName(page, 'Иванов').click();
  await page.getByTestId('profile-tab-notes').click();
  await expect(page.getByTestId('employee-notes')).not.toContainText('Обсудить с командой подключение SSO');
});
