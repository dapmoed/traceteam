import { test, expect, type Page } from '@playwright/test';

test.use({ locale: 'ru-RU' });

async function openRegister(page: Page): Promise<void> {
  await page.goto('/');
  await page.getByTestId('nav-register').click();
  await expect(page.getByTestId('register-screen')).toBeVisible();
}

test('T22 registry shows the tree, selects rows and opens the task card', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openRegister(page);

  await expect(page.getByTestId('register-row-TT-125')).toBeVisible();
  await expect(page.getByTestId('register-row-TT-127')).toBeVisible();

  // One click selects the row and refreshes the details panel.
  await page.getByTestId('register-row-TT-127').click();
  await expect(page.getByTestId('register-details-title')).toContainText('Реализация SMTP-коннектора');
  await expect(page.getByTestId('register-details-key')).toContainText('TT-127');
  await expect(page.getByTestId('register-details-owner')).toContainText('Сидоров');

  // Double click opens the modal card of the work.
  await page.getByTestId('register-row-TT-127').dblclick();
  await expect(page.getByTestId('task-modal')).toBeVisible();
});

test('T22 keeps 27 px rows and restores panel, filters and sorting after a restart', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openRegister(page);

  const row = page.getByTestId('register-row-TT-130');
  const box = await row.boundingBox();
  expect(box?.height).toBe(27);

  await page.getByTestId('register-filters').click();
  await page.getByTestId('register-filter-status').selectOption('active');
  await page.getByTestId('register-sort').selectOption('end');
  await page.getByTestId('register-panel-toggle').click();
  await expect(page.getByTestId('register-details')).toHaveCount(0);

  await page.reload();
  await page.getByTestId('nav-register').click();
  await expect(page.getByTestId('register-screen')).toBeVisible();
  await expect(page.getByTestId('register-details')).toHaveCount(0);
  await page.getByTestId('register-filters').click();
  await expect(page.getByTestId('register-filter-status')).toHaveValue('active');
  await expect(page.getByTestId('register-sort')).toHaveValue('end');
});

test('T22 edits a title with the keyboard and copies the key', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openRegister(page);

  await page.getByTestId('register-row-TT-130').click();
  await page.getByTestId('register-grid').focus();
  await page.keyboard.press('F2');
  const input = page.getByTestId('register-title-input');
  await expect(input).toBeVisible();
  await input.fill('Работа из реестра');
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('register-title-TT-130')).toContainText('Работа из реестра');

  await page.getByTestId('register-grid').focus();
  await page.keyboard.press('ControlOrMeta+c');
  await expect(page.getByTestId('register-copied')).toContainText('TT-130');
});

test('T22 resizes a column and jumps to the planner with the selected work', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openRegister(page);
  // Column width is dragged by the header handle and survives a restart.
  const handle = page.getByTestId('register-resize-title');
  const before = await page.getByTestId('register-head-title').boundingBox();
  const box = await handle.boundingBox();
  if (!before || !box) throw new Error('no resize handle');
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 80, box.y + box.height / 2, { steps: 8 });
  await page.mouse.up();
  const after = await page.getByTestId('register-head-title').boundingBox();
  expect(after?.width ?? 0).toBeGreaterThan((before?.width ?? 0) + 40);

  await page.reload();
  await page.getByTestId('nav-register').click();
  const restored = await page.getByTestId('register-head-title').boundingBox();
  expect(restored?.width ?? 0).toBeCloseTo(after?.width ?? 0, 0);

  // The selected work is opened in the planner and highlighted.
  await page.getByTestId('register-row-TT-127').click();
  await page.getByTestId('register-go-planner').click();
  await expect(page.getByTestId('grid-scroll')).toBeVisible();
  const bar = page.locator('.task-bar[data-task-key="TT-127"]').first();
  await expect(bar).toHaveClass(/selected/);
});

test('T22 review keeps the title editor on a validation error and clears the optional Jira key', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openRegister(page);
  await expect(page.getByTestId('register-footer-saved')).toHaveText('Нет несохранённых изменений');

  // Invalid title: the editor stays with the entered text and the reason is shown.
  await page.getByTestId('register-edit-TT-130').click();
  const titleInput = page.getByTestId('register-title-input');
  await expect(titleInput).toBeVisible();
  await titleInput.fill('   ');
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('register-notice')).toContainText('Название не может быть пустым');
  await expect(titleInput).toBeVisible();
  await expect(titleInput).toHaveValue('   ');
  await expect(page.getByTestId('register-footer-saved')).toContainText('Название не может быть пустым');

  // A valid value closes the editor only after the save is confirmed.
  await titleInput.fill('Работа после ошибки');
  await page.keyboard.press('Enter');
  await expect(titleInput).toHaveCount(0);
  await expect(page.getByTestId('register-title-TT-130')).toContainText('Работа после ошибки');
  await expect(page.getByTestId('register-footer-saved')).toHaveText('Изменения сохранены');

  // Clearing the optional Jira key is saved as an empty key.
  const row = page.getByTestId('register-row-TT-130');
  await row.locator('.register-key').dblclick();
  const keyInput = page.getByTestId('register-key-input');
  await expect(keyInput).toHaveValue('TT-130');
  await keyInput.fill('');
  await page.keyboard.press('Enter');
  await expect(keyInput).toHaveCount(0);
  await expect(page.getByTestId('register-row-TT-130')).toHaveCount(0);
  const renamed = page.locator('.register-data-row', { hasText: 'Работа после ошибки' });
  await expect(renamed).toBeVisible();
  await expect(renamed.locator('.register-key')).toHaveText('');
  await expect(page.getByTestId('register-footer-saved')).toHaveText('Изменения сохранены');
});

test('R24 the register search hint fits the field at 1024 and 1440 in both themes and locales', async ({
  browser,
}) => {
  const errors: string[] = [];
  for (const locale of ['ru-RU', 'en-US']) {
    const context = await browser.newContext({
      viewport: { width: 1024, height: 640 },
      locale,
    });
    const page = await context.newPage();
    page.on('pageerror', (error) => errors.push(error.message));
    await page.goto('/');
    await page.getByTestId('nav-register').click();
    await expect(page.getByTestId('register-screen')).toBeVisible();
    // The details panel is open by default as on the screenshot of the review.
    await expect(page.getByTestId('register-details')).toBeVisible();
    await expect(page.getByTestId('register-search')).toHaveAttribute(
      'placeholder',
      'Поиск по ключу или названию',
    );
    for (const size of [
      { width: 1024, height: 640 },
      { width: 1440, height: 900 },
    ]) {
      await page.setViewportSize(size);
      for (const theme of ['light', 'dark']) {
        if ((await page.locator('html').getAttribute('data-theme')) !== theme) {
          await page.getByTestId('theme-toggle').click();
          await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
        }
        const metrics = await page.getByTestId('register-search').evaluate((element) => {
          const input = element as HTMLInputElement;
          const style = getComputedStyle(input);
          const canvas = document.createElement('canvas');
          const ctx = canvas.getContext('2d')!;
          ctx.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
          const textWidth = ctx.measureText(input.placeholder).width;
          const contentWidth =
            input.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
          const box = input.getBoundingClientRect();
          return { textWidth, contentWidth, boxWidth: box.width };
        });
        // The full hint fits without being cut off in both themes and sizes.
        expect(metrics.textWidth).toBeLessThanOrEqual(metrics.contentWidth);
        expect(metrics.boxWidth).toBeGreaterThanOrEqual(220);
        await expect(page.getByTestId('register-search')).toBeVisible();
      }
    }
    await page.setViewportSize({ width: 1024, height: 640 });
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow).toBeLessThanOrEqual(1);
    await context.close();
  }
  expect(errors).toEqual([]);
});
