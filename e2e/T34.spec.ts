import { test, expect, type Page } from '@playwright/test';

test.use({ locale: 'ru-RU' });

async function openBackup(page: Page): Promise<void> {
  await page.goto('/');
  await page.getByTestId('nav-settings').click();
  await expect(page.getByTestId('settings-screen')).toBeVisible();
  await page.getByTestId('settings-section-backup').click();
  await expect(page.getByTestId('backup-screen')).toBeVisible();
}

test('T34 the section of the copies shows the state of the storage', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openBackup(page);

  await expect(page.getByTestId('backup-folder')).not.toBeEmpty();
  await expect(page.getByTestId('backup-keep')).toHaveValue('30');
  await expect(page.getByTestId('backup-keep-value')).toHaveText('30');
  await expect(page.getByTestId('backup-list')).toBeVisible();
  // The copies of the application are not encrypted and the screen says so.
  await expect(page.getByTestId('backup-encryption')).toContainText('не зашифрованы');
  // The stand does not pretend that it writes the copies to the disk.
  await expect(page.getByTestId('backup-demo-note')).toContainText('Демонстрационный режим');
});

test('T34 a manual copy is created and shown in the list', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openBackup(page);

  const before = await page.getByTestId('backup-list').getByRole('listitem').count();
  await page.getByTestId('backup-create').click();
  await expect(page.getByTestId('backup-notice')).toContainText('Копия создана');
  const after = await page.getByTestId('backup-list').getByRole('listitem').count();
  expect(after).toBe(before + 1);
  // The new copy is a manual one.
  await expect(page.getByTestId('backup-list')).toContainText('Ручная');
});

test('T34 the restore is done only after the confirmation of the source', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openBackup(page);

  const first = page.getByTestId('backup-list').getByRole('listitem').first();
  const name = await first.locator('.backup-item-title').textContent();
  await page.getByTestId(`backup-restore-${name}`).click();

  // The confirmation names the copy and the loss of the changes.
  await expect(page.getByTestId('backup-confirm')).toBeVisible();
  await expect(page.getByTestId('backup-confirm-text')).toContainText(String(name));
  await expect(page.getByTestId('backup-confirm-text')).toContainText('страховочной копией');
  // Without the confirmation the button stays disabled.
  await expect(page.getByTestId('backup-restore-confirm')).toBeDisabled();

  await page.getByTestId('backup-confirm-check').check();
  await expect(page.getByTestId('backup-restore-confirm')).toBeEnabled();
  await page.getByTestId('backup-restore-confirm').click();
  await expect(page.getByTestId('backup-notice')).toContainText('восстановлена');
  await expect(page.getByTestId('backup-confirm')).toHaveCount(0);
});

test('T34 the cancellation of the restore leaves the copies alone', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openBackup(page);

  const before = await page.getByTestId('backup-list').getByRole('listitem').count();
  const first = page.getByTestId('backup-list').getByRole('listitem').first();
  const name = await first.locator('.backup-item-title').textContent();
  await page.getByTestId(`backup-restore-${name}`).click();
  await page.getByTestId('backup-restore-cancel').click();

  await expect(page.getByTestId('backup-confirm')).toHaveCount(0);
  await expect(page.getByTestId('backup-notice')).toHaveCount(0);
  const after = await page.getByTestId('backup-list').getByRole('listitem').count();
  expect(after).toBe(before);
});

test('T34 the copy is checked apart before the restore', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openBackup(page);

  const first = page.getByTestId('backup-list').getByRole('listitem').first();
  const name = await first.locator('.backup-item-title').textContent();
  await page.getByTestId(`backup-verify-${name}`).click();
  await expect(page.getByTestId('backup-notice')).toContainText('проверена');
  await expect(page.getByTestId(`backup-verified-${name}`)).toBeVisible();
});

test('T34 the depth of the storage is kept after a restart', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openBackup(page);

  await page.getByTestId('backup-keep').fill('7');
  await expect(page.getByTestId('backup-keep-value')).toHaveText('7');

  await page.reload();
  await page.getByTestId('nav-settings').click();
  await page.getByTestId('settings-section-backup').click();
  await expect(page.getByTestId('backup-keep')).toHaveValue('7');
});

test('T34 a copy before the update is made by the application', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openBackup(page);

  await page.getByTestId('backup-create-update').click();
  await expect(page.getByTestId('backup-notice')).toContainText('Копия перед обновлением создана');
});

test('T34 a missed copy is made up by one catch-up copy', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  // The stand starts with copies of the last days only: the copy of the current
  // day is missing and the screen makes one catch-up copy.
  await page.addInitScript(() => {
    const day = (offset: number) => {
      const date = new Date();
      date.setDate(date.getDate() - offset);
      return date.toISOString().slice(0, 10);
    };
    const copies = [2, 3].map((offset) => ({
      name: `traceteam-${day(offset)}.db`,
      kind: 'daily',
      size: 524288,
      path: `/Демо/копии/traceteam-${day(offset)}.db`,
    }));
    window.localStorage.setItem('traceteam.demo.backups', JSON.stringify(copies));
  });
  await openBackup(page);

  await expect(page.getByTestId('backup-missed')).toBeVisible();
  await expect(page.getByTestId('backup-notice')).toContainText('догоняющая копия');
  // Exactly one catch-up copy: the copy of the previous day.
  await expect(page.getByTestId('backup-list').getByRole('listitem')).toHaveCount(3);
});

test('T34 a daily copy is made at start-up without visiting the settings', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.addInitScript(() => {
    if (window.localStorage.getItem('traceteam.demo.backups')) return;
    const day = (offset: number) => {
      const date = new Date();
      date.setDate(date.getDate() - offset);
      return date.toISOString().slice(0, 10);
    };
    const copies = [2, 3].map((offset) => ({
      name: `traceteam-${day(offset)}.db`,
      kind: 'daily',
      size: 524288,
      path: `/Демо/копии/traceteam-${day(offset)}.db`,
    }));
    window.localStorage.setItem('traceteam.demo.backups', JSON.stringify(copies));
  });
  await page.goto('/');
  await expect(page.getByTestId('workspace-demo')).toBeAttached();
  // The scheduler of the application lifecycle makes one catch-up copy
  // without opening the settings screen.
  await expect
    .poll(async () =>
      page.evaluate(() => {
        try {
          return (JSON.parse(localStorage.getItem('traceteam.demo.backups') || '[]') as unknown[]).length;
        } catch {
          return -1;
        }
      }),
    )
    .toBe(3);
  // The next start on the same day makes no second copy.
  await page.reload();
  await expect(page.getByTestId('workspace-demo')).toBeAttached();
  await page.waitForTimeout(300);
  const countAfterReload = await page.evaluate(() => {
    try {
      return (JSON.parse(localStorage.getItem('traceteam.demo.backups') || '[]') as unknown[]).length;
    } catch {
      return -1;
    }
  });
  expect(countAfterReload).toBe(3);
});
