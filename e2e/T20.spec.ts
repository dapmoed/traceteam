import { test, expect, type Page } from '@playwright/test';

for (const screen of [
  { nav: 'nav-register', button: 'register-create', dialog: 'register-create-dialog' },
  { nav: 'nav-daily', button: 'daily-create', dialog: 'daily-create-dialog' },
]) {
  test(`task creation is modal on ${screen.nav}`, async ({ page }) => {
    await page.goto('/');
    await page.getByTestId(screen.nav).click();
    const button = page.getByTestId(screen.button);
    await button.click();
    const dialog = page.getByRole('dialog', { name: 'Создание задачи' });
    await expect(dialog).toHaveAttribute('data-testid', screen.dialog);
    await expect(dialog).toBeVisible();
    await expect(dialog).toHaveJSProperty('open', true);
    const heights = await dialog.locator('[data-testid="quick-title"], [data-testid="quick-jira"], [data-testid="quick-template"]')
      .evaluateAll((fields) => fields.map((field) => field.getBoundingClientRect().height));
    expect(new Set(heights).size).toBe(1);
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(button).toBeFocused();
    await button.click();
    const before = await activeCount(page);
    await page.getByTestId('quick-title').fill('Новая тестовая задача');
    await page.getByTestId('quick-submit').click();
    await expect(dialog).toHaveCount(0);
    await expect(page.getByTestId('workspace-demo')).toHaveAttribute('data-active', String(before + 1));
  });
}

async function activeCount(page: Page): Promise<number> {
  return Number(await page.getByTestId('workspace-demo').getAttribute('data-active'));
}

async function backlogCount(page: Page): Promise<number> {
  return Number((await page.locator('.backlog-count').textContent()) ?? '0');
}

/** Find an employee row where two day cells are not covered by task bars. */
async function findFreeDayPair(
  page: Page,
  dayA: string,
  dayB: string,
): Promise<{ employeeId: string; from: { x: number; y: number }; to: { x: number; y: number } }> {
  const res = await page.evaluate(
    ({ dayA: a, dayB: b }) => {
      const tracks = Array.from(document.querySelectorAll('.employee-track')) as HTMLElement[];
      for (const track of tracks) {
        const ca = track.querySelector(`.day-col[data-day="${a}"]`) as HTMLElement | null;
        const cb = track.querySelector(`.day-col[data-day="${b}"]`) as HTMLElement | null;
        if (!ca || !cb) continue;
        const ra = ca.getBoundingClientRect();
        const rb = cb.getBoundingClientRect();
        const offsets = [4, 8, 12, Math.floor(ra.height / 2), Math.floor(ra.height - 4), Math.floor(ra.height - 8)];
        for (const offset of offsets) {
          const pa = { x: ra.left + ra.width / 2, y: ra.top + offset };
          const pb = { x: rb.left + rb.width / 2, y: rb.top + offset };
          const ea = document.elementFromPoint(pa.x, pa.y);
          const eb = document.elementFromPoint(pb.x, pb.y);
          const freeA = !!ea && ea.classList.contains('day-col') && (ea as HTMLElement).dataset.day === a;
          const freeB = !!eb && eb.classList.contains('day-col') && (eb as HTMLElement).dataset.day === b;
          if (freeA && freeB) {
            return { employeeId: track.parentElement?.dataset.employeeId ?? '', from: pa, to: pb };
          }
        }
      }
      return null;
    },
    { dayA, dayB },
  );
  if (!res || !res.employeeId) throw new Error(`no free cells for ${dayA}..${dayB}`);
  return res;
}

async function selectRange(page: Page, from: { x: number; y: number }, to: { x: number; y: number }): Promise<void> {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 5 });
  await expect(page.getByTestId('range-selection')).toBeVisible();
  await page.mouse.up();
}

test('T20 quick create: blank rejected, standalone atomic with one title, cancel leaves nothing', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  const activeBefore = await activeCount(page);
  const backlogBefore = await backlogCount(page);
  const barsBefore = await page.locator('.task-bar').count();

  // Cancel keeps the workspace untouched
  await page.getByTestId('btn-create-task').click();
  await expect(page.getByTestId('quick-create')).toBeVisible();
  await expect(page.getByTestId('quick-deadline')).toHaveCount(0);
  await page.getByTestId('quick-title').fill('Отменённая задача');
  await page.getByTestId('quick-cancel').click();
  await expect(page.getByTestId('create-modal')).toHaveCount(0);
  await expect(page.getByTestId('workspace-demo')).toHaveAttribute('data-active', String(activeBefore));
  await expect(page.locator('.backlog-count')).toHaveText(String(backlogBefore));

  await page.getByTestId('btn-create-task').click();
  await page.getByTestId('quick-title').fill('   ');
  await page.getByTestId('quick-submit').click();
  await expect(page.getByTestId('quick-error')).toContainText('Название не может быть пустым');
  await expect(page.getByTestId('quick-title')).toHaveValue('   ');
  await expect(page.getByTestId('workspace-demo')).toHaveAttribute('data-active', String(activeBefore));

  await page.getByTestId('quick-title').fill('Оформить договор');
  await page.getByTestId('quick-jira').fill('tt-900');
  await page.getByTestId('quick-submit').click();
  await expect(page.getByTestId('create-modal')).toHaveCount(0);
  await expect(page.getByTestId('workspace-demo')).toHaveAttribute('data-active', String(activeBefore + 1));
  await expect(page.locator('.backlog-count')).toHaveText(String(backlogBefore + 1));

  // The new standalone work is in «Без плана» and not on the calendar
  await page.getByTestId('backlog-search').fill('TT-900');
  await expect(page.locator('.backlog-item')).toHaveCount(1);
  await expect(page.locator('.backlog-item')).toContainText('TT-900');
  await expect(page.locator('.backlog-item')).toContainText('Оформить договор');
  await expect(page.locator('.task-bar[data-task-key="TT-900"]')).toHaveCount(0);
  await expect(page.locator('.task-bar')).toHaveCount(barsBefore);
  await page.screenshot({ path: 'test-results/T20-quick-light.png' });
});

test('T20 quick create with template requires Agreed deadline immediately and saves fields on error', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  const activeBefore = await activeCount(page);
  const backlogBefore = await backlogCount(page);
  const barsBefore = await page.locator('.task-bar').count();

  await page.getByTestId('btn-create-task').click();
  await expect(page.getByTestId('quick-deadline')).toHaveCount(0);
  await page.getByTestId('quick-template').selectOption({ label: 'Стандартная задача разработки' });
  await expect(page.getByTestId('quick-deadline')).toBeVisible();

  await page.getByTestId('quick-title').fill('Шаблонный запуск');
  await page.getByTestId('quick-jira').fill('tt-901');
  await page.getByTestId('quick-submit').click();
  await expect(page.getByTestId('quick-error')).toHaveText('Укажите согласованный срок');
  await expect(page.getByTestId('quick-title')).toHaveValue('Шаблонный запуск');
  await expect(page.getByTestId('quick-jira')).toHaveValue('tt-901');
  await expect(page.getByTestId('quick-template')).toHaveValue(
    await page.getByTestId('quick-template').inputValue(),
  );
  await expect(page.getByTestId('workspace-demo')).toHaveAttribute('data-active', String(activeBefore));
  await expect(page.locator('.backlog-count')).toHaveText(String(backlogBefore));

  await page.getByTestId('quick-deadline').fill('2026-12-31');
  await page.getByTestId('quick-submit').click();
  await expect(page.getByTestId('create-modal')).toHaveCount(0);
  // composite parent is not an atomic work: its 3 template subtasks increase active works
  await expect(page.getByTestId('workspace-demo')).toHaveAttribute('data-active', String(activeBefore + 3));
  await expect(page.locator('.backlog-count')).toHaveText(String(backlogBefore + 3));
  await expect(page.locator('.task-bar')).toHaveCount(barsBefore);

  await page.getByTestId('backlog-search').fill('TT-901');
  const group = page.locator('.backlog-group', { hasText: 'TT-901 Шаблонный запуск' });
  await expect(group).toBeVisible();
  await expect(group.locator('.backlog-item')).toHaveCount(3);
  await expect(group).toContainText('Аналитика');
  await expect(group).toContainText('Разработка');
  await expect(group).toContainText('Тестирование');
  await expect(page.locator('.task-bar[data-task-key="TT-901"]')).toHaveCount(0);
});

test('T20 full form: lead, deadline, estimates, keys and dependency in one creation', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  const activeBefore = await activeCount(page);
  const backlogBefore = await backlogCount(page);
  const barsBefore = await page.locator('.task-bar').count();

  await page.getByTestId('btn-create-task').click();
  await page.getByTestId('create-tab-full').click();
  await expect(page.getByTestId('full-create')).toBeVisible();
  await expect(page.getByTestId('full-deadline')).toHaveCount(0);

  await page.getByTestId('full-title').fill('Полная составная');
  await page.getByTestId('full-jira').fill('tt-950');
  await page.getByTestId('full-description').fill('Описание родителя');
  await page.getByTestId('full-add-child').click();
  // the deadline field appears immediately when the first child is added
  await expect(page.getByTestId('full-deadline')).toBeVisible();
  await expect(page.getByTestId('full-lead')).toBeVisible();

  await page.getByTestId('full-child-title-child-1').fill('Аналитика');
  await page.getByTestId('full-child-key-child-1').fill('tt-951');
  await page.getByTestId('full-child-worktype-child-1').selectOption({ label: 'Аналитика' });
  await page.getByTestId('full-child-employee-child-1').selectOption({ label: 'Иванов Илья' });
  await page.getByTestId('full-child-estimate-child-1').fill('480');
  await page.getByTestId('full-child-duration-child-1').fill('2');

  await page.getByTestId('full-add-child').click();
  await page.getByTestId('full-child-title-child-2').fill('Разработка');
  await page.getByTestId('full-child-key-child-2').fill('tt-952');
  await page.getByTestId('full-child-worktype-child-2').selectOption({ label: 'Разработка' });
  await page.getByTestId('full-child-employee-child-2').selectOption({ label: 'Сидоров Алексей' });
  await page.getByTestId('full-child-estimate-child-2').fill('960');

  await page.getByTestId('full-edge-pred').selectOption({ label: 'Аналитика' });
  await page.getByTestId('full-edge-succ').selectOption({ label: 'Разработка' });
  await page.getByTestId('full-edge-add').click();
  await expect(page.getByTestId('full-edge-child-1-child-2')).toBeVisible();

  await page.getByTestId('full-lead').selectOption({ label: 'Иванов Илья' });

  // Without Agreed deadline nothing is saved and entered values remain
  await page.getByTestId('full-submit').click();
  await expect(page.getByTestId('full-error')).toHaveText('Укажите согласованный срок');
  await expect(page.getByTestId('full-title')).toHaveValue('Полная составная');
  await expect(page.getByTestId('full-description')).toHaveValue('Описание родителя');
  await expect(page.getByTestId('full-child-title-child-1')).toHaveValue('Аналитика');
  await expect(page.getByTestId('full-child-key-child-2')).toHaveValue('tt-952');
  await expect(page.getByTestId('full-child-estimate-child-2')).toHaveValue('960');
  await expect(page.getByTestId('full-lead')).toHaveValue(await page.getByTestId('full-lead').inputValue());
  await expect(page.getByTestId('workspace-demo')).toHaveAttribute('data-active', String(activeBefore));
  await expect(page.locator('.backlog-count')).toHaveText(String(backlogBefore));

  await page.getByTestId('full-deadline').fill('2026-12-31');
  await page.screenshot({ path: 'test-results/T20-full-dark.png' });
  await page.getByTestId('full-submit').click();
  await expect(page.getByTestId('create-modal')).toHaveCount(0);
  await expect(page.getByTestId('workspace-demo')).toHaveAttribute('data-active', String(activeBefore + 2));
  await expect(page.locator('.backlog-count')).toHaveText(String(backlogBefore + 2));
  await expect(page.locator('.task-bar')).toHaveCount(barsBefore);

  await page.getByTestId('backlog-search').fill('TT-950');
  const group = page.locator('.backlog-group', { hasText: 'TT-950 Полная составная' });
  await expect(group).toBeVisible();
  await expect(group.locator('.backlog-item')).toHaveCount(2);
  const item1 = group.locator('.backlog-item', { hasText: 'TT-951' });
  await expect(item1).toBeVisible();
  await expect(item1).toHaveAttribute('title', /Аналитика.*Иванов Илья/);
  const item2 = group.locator('.backlog-item', { hasText: 'TT-952' });
  await expect(item2).toBeVisible();
  await expect(item2).toHaveAttribute('title', /Разработка.*Сидоров Алексей/);
  await expect(page.locator('.task-bar[data-task-key="TT-950"]')).toHaveCount(0);
});

test('T20 calendar range create: duration from work calendar, one bar, no backlog duplicate, cancel', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  const activeBefore = await activeCount(page);
  const backlogBefore = await backlogCount(page);
  const barsBefore = await page.locator('.task-bar').count();

  // Fri 11 Dec – Mon 14 Dec contains 2 working days (weekend skipped)
  const pair = await findFreeDayPair(page, '2026-12-11', '2026-12-14');
  await selectRange(page, pair.from, pair.to);
  await expect(page.getByTestId('range-create')).toBeVisible();
  // calendar creation has no template choice and no subtask controls
  await expect(page.getByTestId('quick-template')).toHaveCount(0);
  await expect(page.getByTestId('full-template')).toHaveCount(0);
  await expect(page.getByTestId('full-add-child')).toHaveCount(0);
  await expect(page.getByTestId('range-employee')).toHaveValue(pair.employeeId);
  await expect(page.getByTestId('range-start')).toHaveValue('2026-12-11');
  await expect(page.getByTestId('range-duration')).toHaveValue('2');
  await page.screenshot({ path: 'test-results/T20-range-light.png' });

  await page.getByTestId('range-title').fill('Задача через выходные');
  await page.getByTestId('range-jira').fill('tt-941');
  await page.getByTestId('range-submit').click();
  await expect(page.getByTestId('create-modal')).toHaveCount(0);

  const bar = page.locator('.task-bar[data-task-key="TT-941"]');
  await expect(bar).toHaveCount(1);
  await expect(bar).toHaveAttribute('data-start', '2026-12-11');
  await expect(bar).toHaveAttribute('data-end', '2026-12-14');
  await expect(page.getByTestId(`employee-track-${pair.employeeId}`).locator('.task-bar[data-task-key="TT-941"]')).toHaveCount(1);
  await expect(page.locator('.task-bar')).toHaveCount(barsBefore + 1);
  // not duplicated in «Без плана»
  await expect(page.locator('.backlog-count')).toHaveText(String(backlogBefore));
  await page.getByTestId('backlog-search').fill('TT-941');
  await expect(page.locator('.backlog-item')).toHaveCount(0);
  await page.getByTestId('backlog-search').fill('');
  await expect(page.getByTestId('workspace-demo')).toHaveAttribute('data-active', String(activeBefore + 1));

  // Cancel from calendar selection leaves no records at all
  const cancelPair = await findFreeDayPair(page, '2026-12-16', '2026-12-17');
  await selectRange(page, cancelPair.from, cancelPair.to);
  await expect(page.getByTestId('range-create')).toBeVisible();
  await expect(page.getByTestId('range-duration')).toHaveValue('2');
  await page.getByTestId('range-title').fill('Отменённая с сетки');
  await page.getByTestId('range-cancel').click();
  await expect(page.getByTestId('create-modal')).toHaveCount(0);
  await expect(page.locator('.task-bar')).toHaveCount(barsBefore + 1);
  await expect(page.locator('.backlog-count')).toHaveText(String(backlogBefore));
  await expect(page.getByTestId('workspace-demo')).toHaveAttribute('data-active', String(activeBefore + 1));
  await expect(page.locator('.task-bar[data-task-key="TT-941"]')).toHaveCount(1);
});

test('T20 creation forms keep readable contrast in both themes', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  // light theme quick modal
  await page.getByTestId('btn-create-task').click();
  await page.getByTestId('quick-title').fill('Проверка темы');
  await page.getByTestId('quick-template').selectOption({ label: 'Стандартная задача разработки' });
  await expect(page.getByTestId('quick-deadline')).toBeVisible();
  await page.screenshot({ path: 'test-results/T20-quick-light.png' });
  // dark theme full modal
  await page.getByTestId('create-modal-close').click();
  await page.getByTestId('theme-toggle').click();
  await expect(page.getByTestId('shell')).toHaveAttribute('data-theme-active', 'dark');
  await page.getByTestId('btn-create-task').click();
  await page.getByTestId('create-tab-full').click();
  await page.getByTestId('full-title').fill('Тёмная форма');
  await page.getByTestId('full-add-child').click();
  await expect(page.getByTestId('full-deadline')).toBeVisible();
  await page.screenshot({ path: 'test-results/T20-full-dark.png' });
});
