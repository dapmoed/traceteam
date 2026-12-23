import { test, expect, type Page } from '@playwright/test';

test.use({ locale: 'ru-RU' });

async function openRegister(page: Page): Promise<void> {
  await page.getByTestId('nav-register').click();
  await expect(page.getByTestId('register-screen')).toBeVisible();
}

async function openTrash(page: Page): Promise<void> {
  await page.getByTestId('nav-settings').click();
  await page.getByTestId('settings-section-trash').click();
  await expect(page.getByTestId('trash-screen')).toBeVisible();
}

test('T23 a deleted work leaves the registry, its parent stays and can be restored', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  await openRegister(page);

  // The parent of the removed work stays in the registry.
  await expect(page.getByTestId('register-row-TT-125')).toBeVisible();
  await page.getByTestId('register-delete-TT-128').click();
  await expect(page.getByTestId('register-notice')).toContainText('корзину');
  await expect(page.getByTestId('register-row-TT-128')).toHaveCount(0);
  await expect(page.getByTestId('register-row-TT-125')).toBeVisible();

  // The removed work is listed in the trash and can be restored.
  await openTrash(page);
  await expect(page.getByTestId('trash-list')).toContainText('Интеграционное тестирование обмена');
  await page.getByRole('button', { name: 'Восстановить' }).first().click();
  await expect(page.getByTestId('trash-notice')).toContainText('восстановлена');

  await openRegister(page);
  await expect(page.getByTestId('register-row-TT-128')).toBeVisible();
});

test('T23 the trash keeps the retention period and the purge is offered only when it is due', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  await openTrash(page);
  await expect(page.getByTestId('trash-screen')).toContainText('30 суток');
  // Nothing is expired in the stand, so the purge is not offered.
  await expect(page.getByTestId('trash-purge')).toBeDisabled();
});
