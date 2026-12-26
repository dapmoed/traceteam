import { test, expect } from '@playwright/test';

test.use({ locale: 'ru-RU' });

test('T28 the finished meeting shows the snapshot and exports Markdown without private notes', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');

  // A private note about an employee is written first.
  await page.getByTestId('nav-team').click();
  await page.getByTestId('team-list').getByRole('button', { name: /Сидоров/ }).click();
  await page.getByTestId('profile-tab-notes').click();
  await page.getByTestId('employee-note-input').fill('ЛИЧНАЯ-СТРОКА-не для экспорта');
  await page.getByTestId('employee-note-save').click();
  await expect(page.getByTestId('employee-notes')).toContainText('ЛИЧНАЯ-СТРОКА-не для экспорта');

  // The daily is finished.
  await page.getByTestId('nav-daily').click();
  await page.getByTestId('daily-discuss-TT-125').click();
  await page.getByTestId('daily-notes').fill('ОБЩАЯ-СТРОКА-договорились');
  await page.getByTestId('daily-notes').blur();
  await page.getByTestId('daily-finish').click();

  const snapshot = page.getByTestId('meeting-snapshot');
  await expect(snapshot).toBeVisible();
  await expect(page.getByTestId('snapshot-parents')).not.toHaveText('0');
  await expect(page.getByTestId('snapshot-discussed')).toHaveText('1');

  const markdown = page.getByTestId('snapshot-markdown');
  await expect(markdown).toContainText('## Этап 1');
  await expect(markdown).toContainText('## Этап 2');
  await expect(markdown).toContainText('ОБЩАЯ-СТРОКА-договорились');
  await expect(markdown).not.toContainText('ЛИЧНАЯ-СТРОКА-не для экспорта');

  // The sections of the export can be switched off.
  await page.getByTestId('snapshot-section-stage2').uncheck();
  await expect(markdown).not.toContainText('## Этап 2');
  await expect(markdown).toContainText('## Этап 1');
});

test('T28 review an old meeting is opened from history and exported without changing the snapshot', async ({ page }) => {
  await page.addInitScript(() => {
    const store: { text?: string } = {};
    Object.defineProperty(window, '__reviewCopiedText', { value: () => store.text, configurable: true });
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        writeText: (text: string) => {
          store.text = text;
          return Promise.resolve();
        },
      },
      configurable: true,
    });
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  await page.getByTestId('nav-daily').click();
  await page.getByTestId('daily-discuss-TT-125').click();
  await page.getByTestId('daily-notes').fill('ОБЩАЯ-СТРОКА-ИСТОРИИ');
  await page.getByTestId('daily-notes').blur();
  await page.getByTestId('daily-finish').click();
  const snapshot = page.getByTestId('meeting-snapshot');
  await expect(snapshot).toBeVisible();
  const firstMarkdown = await page.getByTestId('snapshot-markdown').textContent();

  // Leave and come back: the finished meeting is opened from history.
  await page.getByTestId('nav-team').click();
  await page.getByTestId('nav-daily').click();
  await page.getByTestId('daily-history').click();
  await expect(page.getByTestId('meeting-history')).toBeVisible();
  const finishedButton = page.getByTestId('meeting-history').getByRole('button', { name: /завершена/ });
  await expect(finishedButton).not.toHaveCount(0);
  await finishedButton.first().click();
  // The finished meeting of the day and the opened meeting of the history are
  // both on the screen: the checks of the history are bound to its panel (F08).
  const historySnapshot = page.getByTestId('meeting-history');
  await expect(historySnapshot.getByTestId('meeting-snapshot')).toBeVisible();

  // The export controls are available for an old meeting.
  await expect(historySnapshot.getByTestId('snapshot-save')).toBeEnabled();
  await expect(historySnapshot.getByTestId('snapshot-copy')).toBeEnabled();
  await expect(historySnapshot.getByTestId('snapshot-markdown')).toHaveText(firstMarkdown ?? '');
  await expect(historySnapshot.getByTestId('snapshot-markdown')).toContainText('ОБЩАЯ-СТРОКА-ИСТОРИИ');

  // The sections can be selected and return to the same Markdown.
  await historySnapshot.getByTestId('snapshot-section-stage2').uncheck();
  await expect(historySnapshot.getByTestId('snapshot-markdown')).not.toContainText('## Этап 2');
  await historySnapshot.getByTestId('snapshot-section-stage2').check();
  await expect(historySnapshot.getByTestId('snapshot-markdown')).toHaveText(firstMarkdown ?? '');

  // Copy and save work without changing the stored snapshot.
  await historySnapshot.getByTestId('snapshot-copy').click();
  const copied = await page.evaluate(
    () => (window as unknown as { __reviewCopiedText?: () => string | undefined }).__reviewCopiedText?.() ?? null,
  );
  expect(copied).toBe(firstMarkdown);
  const downloadPromise = page.waitForEvent('download');
  await historySnapshot.getByTestId('snapshot-save').click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toMatch(/\.md$/);

  // Reopening the same history entry gives the same Markdown.
  await page.getByTestId('nav-team').click();
  await page.getByTestId('nav-daily').click();
  await page.getByTestId('daily-history').click();
  await page
    .getByTestId('meeting-history')
    .getByRole('button', { name: /завершена/ })
    .first()
    .click();
  await expect(
    page.getByTestId('meeting-history').getByTestId('snapshot-markdown'),
  ).toHaveText(firstMarkdown ?? '');
});

test('T28 the history of the meetings shows the finished meeting', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  await page.getByTestId('nav-daily').click();
  await page.getByTestId('daily-finish').click();
  await expect(page.getByTestId('meeting-snapshot')).toBeVisible();

  await page.getByTestId('daily-history').click();
  await expect(page.getByTestId('meeting-history')).toBeVisible();
  await expect(page.getByTestId('meeting-history').getByRole('button')).not.toHaveCount(0);
});

test('R12 review a private note of stage 2 stays with one employee and out of the snapshot and export', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  await page.getByTestId('nav-daily').click();
  await page.getByTestId('daily-stage-employee').click();
  await expect(page.getByTestId('daily-employee-stage')).toBeVisible();

  const buttons = page.locator('[data-testid^="daily-private-note-"]');
  await expect(buttons).not.toHaveCount(0);
  const firstTestId = (await buttons.nth(0).getAttribute('data-testid'))!;
  const secondTestId = (await buttons.nth(1).getAttribute('data-testid'))!;
  const firstEmployeeId = firstTestId.replace('daily-private-note-', '');
  const secondEmployeeId = secondTestId.replace('daily-private-note-', '');

  await page.getByTestId(firstTestId).click();
  await expect(page.getByTestId('daily-private-notes')).toBeVisible();
  await expect(page.getByTestId('employee-note-input')).toBeFocused();
  await page.getByTestId('employee-note-input').fill('ЛИЧНАЯ-Р12-ПЕРВЫЙ');

  // Switching the recipient never moves the typed text to another employee.
  await page.getByTestId(secondTestId).click();
  await expect(page.getByTestId('employee-note-input')).toHaveValue('');
  await page.getByTestId('employee-note-input').fill('ЛИЧНАЯ-Р12-ВТОРОЙ');
  await page.getByTestId('employee-note-save').click();
  await expect(page.getByTestId('daily-private-notes')).toContainText('ЛИЧНАЯ-Р12-ВТОРОЙ');

  await page.getByTestId(firstTestId).click();
  await expect(page.getByTestId('employee-note-input')).toHaveValue('ЛИЧНАЯ-Р12-ПЕРВЫЙ');
  await expect(page.getByTestId('daily-private-notes')).not.toContainText('ЛИЧНАЯ-Р12-ВТОРОЙ');
  await page.getByTestId('employee-note-save').click();
  await expect(page.getByTestId('daily-private-notes')).toContainText('ЛИЧНАЯ-Р12-ПЕРВЫЙ');

  // Closing the note returns focus to the employee row and keeps the common notes clean.
  await page.getByTestId('daily-private-note-close').click();
  await expect(page.getByTestId('daily-private-notes')).toHaveCount(0);
  await expect(page.getByTestId(firstTestId)).toBeFocused();
  await expect(page.getByTestId('daily-notes')).toHaveValue('');

  // The finished snapshot and Markdown never include the personal text.
  await page.getByTestId('daily-finish').click();
  await expect(page.getByTestId('meeting-snapshot')).toBeVisible();
  await expect(page.getByTestId('snapshot-markdown')).not.toContainText('ЛИЧНАЯ-Р12');

  // Each employee sees only their own note in the team profile.
  await page.getByTestId('nav-team').click();
  await expect(page.getByTestId('team-screen')).toBeVisible();
  await page.getByTestId(`team-item-${firstEmployeeId}`).click();
  await page.getByTestId('profile-tab-notes').click();
  await expect(page.getByTestId('employee-notes')).toContainText('ЛИЧНАЯ-Р12-ПЕРВЫЙ');
  await expect(page.getByTestId('employee-notes')).not.toContainText('ЛИЧНАЯ-Р12-ВТОРОЙ');
  await page.getByTestId(`team-item-${secondEmployeeId}`).click();
  await page.getByTestId('profile-tab-notes').click();
  await expect(page.getByTestId('employee-notes')).toContainText('ЛИЧНАЯ-Р12-ВТОРОЙ');
  await expect(page.getByTestId('employee-notes')).not.toContainText('ЛИЧНАЯ-Р12-ПЕРВЫЙ');

  // The history export of the finished meeting still excludes the personal notes.
  await page.getByTestId('nav-daily').click();
  await page.getByTestId('daily-history').click();
  await page
    .getByTestId('meeting-history')
    .getByRole('button', { name: /завершена/ })
    .first()
    .click();
  await expect(page.getByTestId('meeting-history').getByTestId('snapshot-markdown')).not.toContainText(
    'ЛИЧНАЯ-Р12',
  );
});
