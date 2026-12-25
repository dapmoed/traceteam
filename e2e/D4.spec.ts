import { test, expect, type Page } from '@playwright/test';

test.use({ locale: 'ru-RU' });

async function openRegister(page: Page): Promise<void> {
  await page.goto('/');
  await page.getByTestId('nav-register').click();
  await expect(page.getByTestId('register-screen')).toBeVisible();
}

test('D4 registry keeps a readable title and accessible actions at 1024 x 640', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.setViewportSize({ width: 1024, height: 640 });
  await openRegister(page);

  const grid = page.getByTestId('register-grid');
  await expect(grid).toHaveAttribute('data-compact', 'true');
  const metrics = await page.evaluate(() => {
    const rect = (el: Element | null) => {
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { x: r.x, left: r.left, y: r.y, width: r.width, height: r.height, right: r.right, bottom: r.bottom };
    };
    const titleCell = document.querySelector('[data-testid="register-title-TT-130"]') as HTMLElement;
    const titleText = titleCell?.querySelector('.register-title-text') as HTMLElement;
    const actionsCell = document.querySelector(
      '[data-testid="register-row-TT-130"] [role="gridcell"]:last-child',
    ) as HTMLElement;
    const edit = document.querySelector('[data-testid="register-edit-TT-130"]');
    const remove = document.querySelector('[data-testid="register-delete-TT-130"]');
    return {
      titleCell: rect(titleCell),
      titleText: rect(titleText),
      actionsCell: rect(actionsCell),
      edit: rect(edit),
      remove: rect(remove),
      grid: rect(document.querySelector('[data-testid="register-grid"]')),
    };
  });
  expect(metrics.titleCell?.width ?? 0).toBeGreaterThanOrEqual(180);
  expect(metrics.titleText?.width ?? 0).toBeGreaterThan(100);
  expect(metrics.actionsCell?.width ?? 0).toBeGreaterThanOrEqual(78);
  for (const button of [metrics.edit, metrics.remove]) {
    expect(button).not.toBeNull();
    expect(button!.left).toBeGreaterThanOrEqual(metrics.actionsCell!.x - 0.5);
    expect(button!.right).toBeLessThanOrEqual(metrics.actionsCell!.right + 0.5);
    expect(button!.right).toBeLessThanOrEqual(metrics.grid!.right + 0.5);
  }

  // A task without a Jira key is still recognized by its readable title.
  await page.getByTestId('register-create').click();
  await page.getByTestId('quick-title').fill('Задача без ключа');
  await page.getByTestId('quick-submit').click();
  const keyless = page.locator('.register-data-row', { hasText: 'Задача без ключа' }).first();
  await expect(keyless).toBeVisible();
  const keylessData = await keyless.evaluate((row) => {
    const key = row.querySelector('.register-key')?.textContent ?? '';
    const titleCell = row.querySelector('.register-title-cell') as HTMLElement;
    const text = row.querySelector('.register-title-text') as HTMLElement;
    return {
      key: key.trim(),
      titleWidth: titleCell.getBoundingClientRect().width,
      textWidth: text.getBoundingClientRect().width,
      textRight: text.getBoundingClientRect().right,
      cellRight: titleCell.getBoundingClientRect().right,
    };
  });
  expect(keylessData.key).toBe('');
  expect(keylessData.titleWidth).toBeGreaterThanOrEqual(180);
  expect(keylessData.textWidth).toBeGreaterThan(80);
  expect(keylessData.textRight).toBeLessThanOrEqual(keylessData.cellRight + 0.5);

  // Keyboard: F2 edits the selected keyless task, Escape cancels, actions are keyboard reachable.
  await keyless.click();
  await grid.focus();
  await page.keyboard.press('F2');
  const input = page.getByTestId('register-title-input');
  await expect(input).toHaveValue('Задача без ключа');
  await page.keyboard.press('Escape');
  await expect(input).toHaveCount(0);
  const editButton = page.getByRole('button', { name: 'Изменить название: Задача без ключа' });
  await editButton.focus();
  await page.keyboard.press('Enter');
  await expect(input).toBeVisible();
  await page.keyboard.press('Escape');

  // Shared horizontal scroll of the header and the rows, sticky header on vertical scroll.
  await page.getByTestId('register-panel-toggle').click();
  await expect(grid).toHaveAttribute('data-compact', 'false');
  const before = await page.evaluate(() => {
    const head = document.querySelector('[data-testid="register-head-title"]')!.getBoundingClientRect().x;
    const cell = document.querySelector('[data-testid="register-title-TT-130"]')!.getBoundingClientRect().x;
    return { head, cell };
  });
  const scroll = await page.evaluate(() => {
    const el = document.querySelector('[data-testid="register-grid"]') as HTMLElement;
    el.scrollLeft = 240;
    el.scrollTop = 90;
    const head = document.querySelector('[data-testid="register-head-title"]')!.getBoundingClientRect().x;
    const cell = document.querySelector('[data-testid="register-title-TT-130"]')!.getBoundingClientRect().x;
    const headY = document.querySelector('.register-head')!.getBoundingClientRect().y;
    const gridY = el.getBoundingClientRect().y;
    return { head, cell, headY, gridY, left: el.scrollLeft, max: el.scrollWidth - el.clientWidth };
  });
  expect(scroll.max).toBeGreaterThan(100);
  expect(scroll.left).toBeGreaterThan(100);
  expect(before.head - scroll.head).toBeCloseTo(before.cell - scroll.cell, 1);
  expect(before.head - scroll.head).toBeGreaterThan(100);
  expect(Math.abs(scroll.headY - scroll.gridY)).toBeLessThanOrEqual(1);
  expect(errors).toEqual([]);
});

test('D4 registry keeps 24 compact rows and full actions at 1440 x 900 in both themes', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.setViewportSize({ width: 1440, height: 900 });
  await openRegister(page);
  await expect(page.getByTestId('register-grid')).toHaveAttribute('data-compact', 'false');

  for (const theme of ['light', 'dark']) {
    const html = page.locator('html');
    if ((await html.getAttribute('data-theme')) !== theme) {
      await page.getByTestId('theme-toggle').click();
      await expect(html).toHaveAttribute('data-theme', theme);
    }
    const data = await page.evaluate(() => {
      const grid = document.querySelector('[data-testid="register-grid"]') as HTMLElement;
      const body = document.querySelector('[data-testid="register-body"]') as HTMLElement;
      const rows = [...document.querySelectorAll('.register-data-row')] as HTMLElement[];
      const gridRect = grid.getBoundingClientRect();
      const bodyRect = body.getBoundingClientRect();
      const visible = rows.filter((row) => {
        const r = row.getBoundingClientRect();
        return r.top >= bodyRect.top - 1 && r.bottom <= gridRect.bottom + 1;
      }).length;
      const actionsCell = document.querySelector(
        '[data-testid="register-row-TT-130"] [role="gridcell"]:last-child',
      ) as HTMLElement;
      const edit = document.querySelector('[data-testid="register-edit-TT-130"]')!.getBoundingClientRect();
      const remove = document.querySelector('[data-testid="register-delete-TT-130"]')!.getBoundingClientRect();
      const cell = actionsCell.getBoundingClientRect();
      const title = document.querySelector('[data-testid="register-title-TT-130"]')!.getBoundingClientRect();
      return {
        rowHeight: rows[0]?.getBoundingClientRect().height,
        visible,
        cell: { left: cell.left, right: cell.right, width: cell.width },
        edit: { left: edit.left, right: edit.right },
        remove: { left: remove.left, right: remove.right },
        titleWidth: title.width,
      };
    });
    expect(data.rowHeight).toBe(27);
    expect(data.visible).toBeGreaterThanOrEqual(24);
    expect(data.titleWidth).toBeGreaterThanOrEqual(180);
    expect(data.cell.width).toBeGreaterThanOrEqual(78);
    expect(data.edit.left).toBeGreaterThanOrEqual(data.cell.left - 0.5);
    expect(data.edit.right).toBeLessThanOrEqual(data.cell.right + 0.5);
    expect(data.remove.left).toBeGreaterThanOrEqual(data.cell.left - 0.5);
    expect(data.remove.right).toBeLessThanOrEqual(data.cell.right + 0.5);
  }
  expect(errors).toEqual([]);
});

test('D4 planner settings, row height and colors are applied after change and restart', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  await expect(page.getByTestId('planner')).toHaveAttribute('data-scale', '2');
  await expect(page.getByTestId('planner')).toHaveAttribute('data-panel-position', 'bottom');
  await expect(page.getByTestId('planner')).toHaveAttribute('data-row-height', '56');
  const defaultRow = page.locator('.employee-row[data-lanes="2"]').first();
  await expect(defaultRow).toBeVisible();
  expect(await defaultRow.evaluate((el) => el.getBoundingClientRect().height)).toBe(56);

  await page.getByTestId('nav-settings').click();
  await page.getByTestId('settings-section-planner').click();
  await page.getByTestId('settings-planner-scale').selectOption('1');
  await page.getByTestId('settings-planner-panel').selectOption('side');
  await page.getByTestId('settings-planner-row-height').fill('80');
  await page.getByTestId('settings-section-colors').click();
  await page.getByTestId('settings-color-status-open').fill('#123456');
  await page.getByTestId('settings-color-worktype-Разработка').fill('#224466');
  await page.getByTestId('settings-color-weekend').fill('#112233');
  await expect(page.locator('html')).toHaveCSS('--status-open-bg', '#123456');

  await page.reload();
  await page.getByTestId('nav-planner').click();
  const root = page.getByTestId('planner');
  await expect(root).toHaveAttribute('data-scale', '1');
  await expect(root).toHaveAttribute('data-panel-position', 'side');
  await expect(root).toHaveAttribute('data-row-height', '80');
  await expect(page.getByTestId('planner-title')).toHaveText('Декабрь 2026');
  await expect(page.getByTestId('day-column')).toHaveCount(31);
  await expect(page.getByTestId('backlog')).toHaveCSS('width', '320px');

  const geometry = await page.evaluate(() => {
    return [...document.querySelectorAll('.employee-row')].map((row) => ({
      lanes: Number((row as HTMLElement).dataset.lanes),
      height: row.getBoundingClientRect().height,
    }));
  });
  expect(geometry.length).toBeGreaterThan(0);
  for (const row of geometry) {
    expect(row.height).toBeCloseTo(Math.max(80, row.lanes * 24), 0);
  }

  const colors = await page.evaluate(() => {
    const rootStyle = getComputedStyle(document.documentElement);
    const openBar = document.querySelector('.task-bar[data-task-key="TT-131"]') as HTMLElement;
    const devBar = document.querySelector('.task-bar[data-task-key="TT-127"]') as HTMLElement;
    return {
      statusOpenVar: rootStyle.getPropertyValue('--status-open-bg').trim(),
      weekendVar: rootStyle.getPropertyValue('--day-weekend-bg').trim(),
      openBg: openBar ? getComputedStyle(openBar).backgroundColor : null,
      devBg: devBar ? getComputedStyle(devBar).backgroundColor : null,
    };
  });
  expect(colors.statusOpenVar.toLowerCase()).toBe('#123456');
  expect(colors.weekendVar.toLowerCase()).toBe('#112233');
  expect(colors.openBg).toBe('rgb(18, 52, 86)');
  expect(colors.devBg).toBe('rgb(34, 68, 102)');
  expect(errors).toEqual([]);
});

test('D4 the unified theme wins over the legacy shell key after restart', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  await page.getByTestId('nav-settings').click();
  await page.getByTestId('settings-theme').selectOption('dark');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await page.evaluate(() => {
    localStorage.setItem('traceteam.prefs', JSON.stringify({ theme: 'light', section: 'planner' }));
  });
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await page.getByTestId('nav-planner').click();
  await expect(page.getByTestId('planner')).toBeVisible();
});
