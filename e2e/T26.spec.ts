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

test('T26 review note drafts and edits belong to their employee', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openTeam(page);
  await itemByName(page, 'Волкова').click();
  await page.getByTestId('profile-tab-notes').click();

  // A draft of Volkova is not moved to Ivanov.
  await page.getByTestId('employee-note-input').fill('ЧЕРНОВИК-ВОЛКОВОЙ');
  await page.getByTestId('employee-note-date').fill('2026-12-09');
  await page.getByTestId('employee-note-time').fill('09:00');
  await itemByName(page, 'Иванов').click();
  await expect(page.getByTestId('employee-note-input')).toHaveValue('');
  await expect(page.getByTestId('employee-note-date')).toHaveValue('');
  await page.getByTestId('employee-note-save').click();
  await expect(page.getByTestId('employee-note-error')).toContainText('пустой');
  await expect(page.getByTestId('employee-notes')).not.toContainText('ЧЕРНОВИК-ВОЛКОВОЙ');

  // Returning to Volkova restores her draft and saves the note for her.
  await itemByName(page, 'Волкова').click();
  await expect(page.getByTestId('employee-note-input')).toHaveValue('ЧЕРНОВИК-ВОЛКОВОЙ');
  await expect(page.getByTestId('employee-note-date')).toHaveValue('2026-12-09');
  await expect(page.getByTestId('employee-note-time')).toHaveValue('09:00');
  await page.getByTestId('employee-note-save').click();
  await expect(page.getByTestId('employee-notes')).toContainText('ЧЕРНОВИК-ВОЛКОВОЙ');

  // Editing keeps the same note id and never leaks to another employee.
  const item = page.getByTestId('employee-notes').locator('.employee-notes-list li', {
    hasText: 'ЧЕРНОВИК-ВОЛКОВОЙ',
  });
  const itemTestId = await item.getAttribute('data-testid');
  expect(itemTestId).toMatch(/^employee-note-/);
  const noteId = itemTestId!.replace('employee-note-', '');
  await page.getByTestId(`employee-note-edit-${noteId}`).click();
  await expect(page.getByTestId('employee-note-edit-input')).toHaveValue('ЧЕРНОВИК-ВОЛКОВОЙ');
  await page.getByTestId('employee-note-edit-input').fill('ИСПРАВЛЕНО-ВОЛКОВОЙ');
  await page.getByTestId('employee-note-edit-save').click();
  await expect(page.getByTestId(`employee-note-${noteId}`)).toContainText('ИСПРАВЛЕНО-ВОЛКОВОЙ');
  await expect(page.getByTestId(`employee-note-${noteId}`)).not.toContainText('ЧЕРНОВИК-ВОЛКОВОЙ');

  await itemByName(page, 'Иванов').click();
  await expect(page.getByTestId('employee-notes')).not.toContainText('ИСПРАВЛЕНО-ВОЛКОВОЙ');
  await itemByName(page, 'Волкова').click();
  await expect(page.getByTestId(`employee-note-${noteId}`)).toContainText('ИСПРАВЛЕНО-ВОЛКОВОЙ');
});

test.describe('T26 review notes in Asia/Yekaterinburg', () => {
  test.use({ timezoneId: 'Asia/Yekaterinburg' });

  test('T26 review local time, search and editing keep the note id', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openTeam(page);
    await itemByName(page, 'Иванов').click();
    await page.getByTestId('profile-tab-notes').click();

    await page.getByTestId('employee-note-input').fill('Заметка про SSO');
    await page.getByTestId('employee-note-date').fill('2026-12-09');
    await page.getByTestId('employee-note-time').fill('09:00');
    await page.getByTestId('employee-note-save').click();
    await expect(page.getByTestId('employee-notes')).toContainText('Заметка про SSO');

    const first = page.getByTestId('employee-notes').locator('.employee-notes-list li', {
      hasText: 'Заметка про SSO',
    });
    const firstTestId = await first.getAttribute('data-testid');
    const noteId = firstTestId!.replace('employee-note-', '');
    // 09:00 entered in Yekaterinburg stays 09:00 (stored as 04:00 UTC).
    await expect(page.getByTestId(`employee-note-${noteId}`)).toContainText('09:00');
    await expect(page.getByTestId(`employee-note-${noteId}`)).not.toContainText('14:00');

    await page.getByTestId('employee-note-input').fill('Заметка про отпуск');
    await page.getByTestId('employee-note-date').fill('2026-12-10');
    await page.getByTestId('employee-note-time').fill('11:30');
    await page.getByTestId('employee-note-save').click();
    await expect(page.getByTestId('employee-notes')).toContainText('Заметка про отпуск');

    // Search filters the notes of the selected employee.
    await page.getByTestId('employee-note-search').fill('SSO');
    await expect(page.getByTestId(`employee-note-${noteId}`)).toBeVisible();
    await expect(page.getByTestId('employee-notes')).not.toContainText('Заметка про отпуск');
    await page.getByTestId('employee-note-search').fill('нет такого текста');
    await expect(page.getByTestId('employee-notes-empty')).toContainText('Ничего не найдено');
    await page.getByTestId('employee-note-search').fill('SSO');

    // Editing keeps the same id and the entered local time.
    await page.getByTestId(`employee-note-edit-${noteId}`).click();
    await expect(page.getByTestId('employee-note-edit-input')).toHaveValue('Заметка про SSO');
    await page.getByTestId('employee-note-edit-input').fill('Заметка про SSO исправлена');
    await page.getByTestId('employee-note-edit-save').click();
    await expect(page.getByTestId(`employee-note-${noteId}`)).toContainText('Заметка про SSO исправлена');
    await expect(page.getByTestId(`employee-note-${noteId}`)).toContainText('09:00');
    const testIds = await page
      .getByTestId('employee-notes')
      .locator('.employee-notes-list li')
      .evaluateAll((nodes) => nodes.map((node) => node.getAttribute('data-testid')));
    expect(testIds).toEqual([`employee-note-${noteId}`]);

    await page.getByTestId('employee-note-search').fill('');
    await expect(page.getByTestId('employee-notes')).toContainText('Заметка про отпуск');

    // The second note is deleted; the edited one keeps its id and text.
    const second = page.getByTestId('employee-notes').locator('.employee-notes-list li', {
      hasText: 'Заметка про отпуск',
    });
    await second.getByRole('button', { name: 'Удалить заметку' }).click();
    await expect(page.getByTestId('employee-notes')).not.toContainText('Заметка про отпуск');
    await expect(page.getByTestId(`employee-note-${noteId}`)).toContainText('Заметка про SSO исправлена');
  });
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
