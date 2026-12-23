import { test, expect, type Page } from '@playwright/test';

test.use({ locale: 'ru-RU' });

async function openSync(page: Page): Promise<void> {
  await page.goto('/');
  await page.getByTestId('nav-settings').click();
  await expect(page.getByTestId('settings-screen')).toBeVisible();
  await page.getByTestId('settings-section-sync').click();
  await expect(page.getByTestId('sync-screen')).toBeVisible();
}

test('T36 the section of the sync shows the state of the service', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openSync(page);

  await expect(page.getByTestId('sync-running')).toContainText('Сервис');
  await expect(page.getByTestId('sync-last-success')).toContainText('Последний успешный обмен');
  // The stand says that it does not open the port.
  await expect(page.getByTestId('sync-demo-note')).toContainText('демонстрационном режиме');
});

test('T36 the QR code is shown only on request', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openSync(page);

  await expect(page.getByTestId('sync-pairing')).toHaveCount(0);
  await page.getByTestId('sync-start-pairing').click();
  await expect(page.getByTestId('sync-pairing')).toBeVisible();
  await expect(page.getByTestId('sync-qr')).toContainText('traceteam-pair-v1:');
  await expect(page.getByTestId('sync-qr-remaining')).toContainText('Осталось');
});

test('T36 the manual update reports the new revision', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openSync(page);

  await page.getByTestId('sync-refresh').click();
  await expect(page.getByTestId('sync-notice')).toContainText('ревизия');
});

test('T36 the found computers of the network are shown', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openSync(page);

  await page.getByTestId('sync-discover').click();
  await expect(page.getByTestId('sync-found')).toBeVisible();
  await expect(page.getByTestId('sync-found')).toContainText('192.168.1.20');
});

test('T36 the paired device is revoked by the user', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openSync(page);

  await expect(page.getByTestId('sync-device-demo-1')).toBeVisible();
  await page.getByTestId('sync-revoke-demo-1').click();
  await expect(page.getByTestId('sync-notice')).toContainText('отозвано');
  await expect(page.getByTestId('sync-devices-empty')).toBeVisible();
});

test('T36 the service is stopped by the user', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openSync(page);

  await page.getByTestId('sync-stop').click();
  await expect(page.getByTestId('sync-running')).toContainText('Сервис остановлен');
});
