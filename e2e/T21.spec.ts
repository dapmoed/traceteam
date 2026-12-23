import { test, expect, type Page } from '@playwright/test';

// The app UI is Russian; use a Russian browser locale so native date inputs display like the mockups.
test.use({ locale: 'ru-RU' });

async function openCard(page: Page, key = 'TT-127'): Promise<void> {
  await page.goto('/');
  await page.locator(`.task-bar[data-task-key="${key}"]`).dblclick();
  await expect(page.getByTestId('task-modal')).toBeVisible();
}

function noteThread(page: Page, heading: string) {
  return page.locator('section.card-notes').filter({ has: page.locator('h4', { hasText: heading }) });
}

async function optionValueByText(page: Page, testId: string, text: string): Promise<string> {
  const value = await page
    .getByTestId(testId)
    .locator('option', { hasText: text })
    .first()
    .getAttribute('value');
  if (!value) throw new Error(`option ${text} not found in ${testId}`);
  return value;
}

test('T21 card opens from TT-127 bar with parent header, autosaves and returns focus on close', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openCard(page);

  const modal = page.getByTestId('task-modal');
  await expect(modal).toHaveAttribute('data-selected-id', /.+/);
  await expect(page.getByTestId('composite-key')).toHaveValue('TT-125');
  await expect(page.getByTestId('header-kind')).toHaveText('Составная задача');
  await expect(page.getByTestId('composite-title')).toHaveValue('Интеграция с корпоративной почтой');
  await expect(page.getByTestId('header-description')).toHaveValue(
    'Обмен письмами и календарём между порталом и почтовым сервером заказчика.',
  );
  await expect(page.getByTestId('header-lead').locator('option:checked')).toContainText('Иванов');
  await expect(page.getByTestId('header-initial-deadline')).toHaveText('18.12.2026');
  await expect(page.getByTestId('header-deadline')).toHaveText('18.12.2026');
  await expect(page.getByTestId('header-planned-end')).toHaveText('11.12.2026');
  await expect(page.getByTestId('header-actual-closed')).toHaveText('—');
  await expect(page.getByTestId('subtasks-progress')).toHaveText('Закрыто 0 из 3');
  await expect(page.locator('.subtask-item[aria-pressed="true"]')).toContainText('Реализация SMTP-коннектора');

  // Selected work fields.
  await expect(page.getByTestId('atomic-title')).toHaveValue('Реализация SMTP-коннектора');
  await expect(page.getByTestId('atomic-key')).toHaveValue('TT-127');
  await expect(page.getByTestId('atomic-status')).toHaveValue('active');
  await expect(page.getByTestId('atomic-employee').locator('option:checked')).toContainText('Сидоров');
  await expect(page.getByTestId('atomic-estimate')).toHaveValue('960');
  await expect(page.getByTestId('atomic-start')).toHaveValue('2026-12-09');
  await expect(page.getByTestId('atomic-end')).toHaveValue('2026-12-11');
  await expect(page.getByTestId('atomic-duration')).toHaveValue('3');
  await expect(page.getByTestId('atomic-first-plan')).toContainText('09.12 – 11.12');
  await expect(page.getByTestId('tab-main')).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByTestId('tab-comments')).toContainText('Комментарии 1');
  await expect(page.getByTestId('tab-dependencies')).toBeVisible();
  await expect(page.getByTestId('tab-history')).toBeVisible();

  // The calendar is covered by the backdrop and does not react to gestures.
  await expect(page.getByTestId('task-modal-backdrop')).toBeVisible();

  // Type in the selected work and immediately switch: the draft is flushed to TT-127.
  await page.getByTestId('atomic-title').fill('Реализация SMTP-коннектора (e2e)');
  await page.locator('.subtask-item').filter({ hasText: 'Согласование требований по почтовому шлюзу' }).click();
  await expect(page.getByTestId('atomic-title')).toHaveValue('Согласование требований по почтовому шлюзу');
  await expect(page.locator('.subtask-item[aria-pressed="true"]')).toContainText('Согласование требований');
  await expect(page.getByTestId('modal-save-text')).toHaveText('Изменения сохранены');

  // Return to TT-127: the saved title is there.
  await page.locator('.subtask-item').filter({ hasText: 'Реализация SMTP-коннектора (e2e)' }).click();
  await expect(page.getByTestId('atomic-title')).toHaveValue('Реализация SMTP-коннектора (e2e)');

  // Close via the cross: modal closes, focus returns to the original bar.
  await page.getByTestId('task-modal-close').click();
  await expect(page.getByTestId('task-modal')).toHaveCount(0);
  await expect(page.locator('.task-bar[data-task-key="TT-127"]')).toBeFocused();
  await expect(page.locator('.task-bar[data-task-key="TT-127"]')).toHaveAttribute(
    'title',
    /Реализация SMTP-коннектора \(e2e\)/,
  );
});

test('T21 card comments separate parent and work discussions, private notes follow the employee', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openCard(page);

  // Dependencies tab navigates to a sibling work and returns to the main tab.
  await page.getByTestId('tab-dependencies').click();
  await expect(page.getByTestId('dependencies-panel')).toContainText('Согласование требований по почтовому шлюзу');
  await expect(page.getByTestId('dependencies-panel')).toContainText('Интеграционное тестирование обмена');
  await page.getByTestId('dependencies-panel').getByRole('button', { name: /TT-126/ }).click();
  await expect(page.getByTestId('atomic-title')).toHaveValue('Согласование требований по почтовому шлюзу');
  await expect(page.getByTestId('tab-main')).toHaveAttribute('aria-selected', 'true');
  await page.getByTestId('tab-history').click();
  await expect(page.getByTestId('task-history')).toContainText('Согласование требований по почтовому шлюзу');
  await expect(page.getByTestId('task-history')).toContainText('Создана задача');
  await expect(page.getByTestId('task-history')).toContainText('Статус: Открыта → В работе');

  // Back to TT-127 and open comments.
  await page.getByTestId('tab-main').click();
  await page.locator('.subtask-item').filter({ hasText: 'Реализация SMTP-коннектора' }).click();
  await page.getByTestId('tab-comments').click();
  const parentThread = noteThread(page, 'Обсуждение задачи');
  const workThread = noteThread(page, 'Обсуждение работы');
  const privateThread = noteThread(page, 'Личные заметки о сотруднике');
  await expect(parentThread).toHaveCount(1);
  await expect(workThread).toHaveCount(1);
  await expect(privateThread).toHaveCount(1);
  await expect(workThread).toContainText('Согласовать с заказчиком поведение при повторной отправке.');
  await expect(privateThread).toContainText('Сидоров');
  await expect(privateThread).toContainText('Сильная сторона — сетевые протоколы; стоит дать задачу на ревью.');

  // Empty comment is rejected.
  await workThread.getByRole('button', { name: 'Добавить комментарий' }).click();
  await expect(workThread.locator('.form-error')).toContainText('Текст не может быть пустым');

  // New work comment and parent comment are stored separately.
  await workThread.locator('textarea').fill('E2E комментарий по работе');
  await workThread.getByRole('button', { name: 'Добавить комментарий' }).click();
  await expect(workThread).toContainText('E2E комментарий по работе');
  await expect(page.getByTestId('tab-comments')).toContainText('Комментарии 2');
  await parentThread.locator('textarea').fill('E2E комментарий к задаче');
  await parentThread.getByRole('button', { name: 'Добавить комментарий' }).click();
  await expect(parentThread).toContainText('E2E комментарий к задаче');
  await expect(workThread).not.toContainText('E2E комментарий к задаче');

  // Private note about the employee of the selected work.
  await privateThread.locator('textarea').fill('E2E личная заметка о Сидорове');
  await privateThread.getByRole('button', { name: 'Добавить заметку' }).click();
  await expect(privateThread).toContainText('E2E личная заметка о Сидорове');

  // Switching the work rebinds private notes to its employee; parent discussion stays.
  await page.getByTestId('tab-main').click();
  await page.locator('.subtask-item').filter({ hasText: 'Согласование требований по почтовому шлюзу' }).click();
  await page.getByTestId('tab-comments').click();
  await expect(noteThread(page, 'Обсуждение задачи')).toContainText('E2E комментарий к задаче');
  await expect(noteThread(page, 'Обсуждение работы')).not.toContainText('E2E комментарий по работе');
  const ivanovPrivate = noteThread(page, 'Личные заметки о сотруднике');
  await expect(ivanovPrivate).toContainText('Иванов');
  await expect(ivanovPrivate).not.toContainText('E2E личная заметка о Сидорове');
  await expect(ivanovPrivate).toContainText('Записей пока нет');

  // History shows the added comment event for the work.
  await page.getByTestId('tab-history').click();
  await expect(page.getByTestId('task-history')).toContainText('Добавлен комментарий');
});

test('T21 deadline renegotiation dialog: cancel, no-comment, comment, repeat and Escape', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openCard(page);

  // Cancel leaves the deadline unchanged.
  await page.getByTestId('header-deadline-edit').click();
  await expect(page.getByTestId('deadline-dialog')).toBeVisible();
  await expect(page.getByTestId('deadline-current')).toHaveText('18.12.2026');
  await expect(page.getByTestId('deadline-new')).toHaveValue('2026-12-18');
  await page.getByTestId('deadline-new').fill('2026-12-24');
  await page.getByTestId('deadline-cancel').click();
  await expect(page.getByTestId('deadline-dialog')).toHaveCount(0);
  await expect(page.getByTestId('header-deadline')).toHaveText('18.12.2026');

  // Escape closes only the dialog.
  await page.getByTestId('header-deadline-edit').click();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('deadline-dialog')).toHaveCount(0);
  await expect(page.getByTestId('task-modal')).toBeVisible();

  // 24 Dec without comment.
  await page.getByTestId('header-deadline-edit').click();
  await page.getByTestId('deadline-new').fill('2026-12-24');
  await page.getByTestId('deadline-confirm').click();
  await expect(page.getByTestId('deadline-dialog')).toHaveCount(0);
  await expect(page.getByTestId('header-deadline')).toHaveText('24.12.2026');
  await expect(page.getByTestId('header-initial-deadline')).toHaveText('18.12.2026');

  // 29 Dec with comment.
  await page.getByTestId('header-deadline-edit').click();
  await expect(page.getByTestId('deadline-current')).toHaveText('24.12.2026');
  await page.getByTestId('deadline-new').fill('2026-12-29');
  await page.getByTestId('deadline-comment').fill('Согласовано с заказчиком');
  await page.getByTestId('deadline-confirm').click();
  await expect(page.getByTestId('deadline-dialog')).toHaveCount(0);
  await expect(page.getByTestId('header-deadline')).toHaveText('29.12.2026');

  // History: two renegotiations, comment only on the second.
  await page.getByTestId('tab-history').click();
  const deadlineEvents = page.locator('[data-testid^="history-event-"][data-event-type="deadline_changed"]');
  await expect(deadlineEvents).toHaveCount(2);
  await expect(deadlineEvents.nth(0)).toContainText('29.12.2026');
  await expect(deadlineEvents.nth(0)).toContainText('Согласовано с заказчиком');
  await expect(deadlineEvents.nth(1)).toContainText('24.12.2026');
  await expect(deadlineEvents.nth(1)).not.toContainText('Согласовано с заказчиком');

  // Repeating 29 Dec does not add another event.
  await page.getByTestId('tab-main').click();
  await page.getByTestId('header-deadline-edit').click();
  await page.getByTestId('deadline-new').fill('2026-12-29');
  await page.getByTestId('deadline-comment').fill('Повтор');
  await page.getByTestId('deadline-confirm').click();
  await expect(page.getByTestId('deadline-dialog')).toHaveCount(0);
  await expect(page.getByTestId('header-deadline')).toHaveText('29.12.2026');
  await page.getByTestId('tab-history').click();
  await expect(deadlineEvents).toHaveCount(2);
});

test('T21 periods, statuses and Jira link inside the card', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openCard(page);

  // Jira opener uses the configured base and own keys; clearing falls back to the parent key.
  await page.evaluate(() => {
    (window as unknown as { __opened: string[] }).__opened = [];
    window.open = ((url: string | URL) => {
      (window as unknown as { __opened: string[] }).__opened.push(String(url));
      return null;
    }) as typeof window.open;
  });
  await page.getByTestId('composite-key-open').click();
  await page.getByTestId('atomic-key-open').click();
  const opened = await page.evaluate(() => (window as unknown as { __opened: string[] }).__opened);
  expect(opened).toEqual([
    'https://jira.example.org/browse/TT-125',
    'https://jira.example.org/browse/TT-127',
  ]);
  await page.getByTestId('atomic-key').fill('https://jira.example.org/browse/tt-777?focused=true');
  await page.getByTestId('atomic-key').blur();
  await expect(page.getByTestId('atomic-key')).toHaveValue('TT-777');
  await expect(page.locator('.task-bar[data-task-key="TT-777"]')).toHaveCount(1);
  await page.getByTestId('atomic-key').fill('не ключ');
  await page.getByTestId('atomic-key-open').click();
  await expect(page.getByTestId('atomic-key-error')).toContainText('Некорректный ключ Jira');
  await page.getByTestId('atomic-key').fill('TT-126');
  await expect(page.getByTestId('atomic-key-duplicate')).toContainText('TT-126');
  await page.getByTestId('atomic-key').blur();
  await expect(page.locator('.task-bar[data-task-key="TT-126"]')).toHaveCount(2);
  await page.getByTestId('atomic-key').fill('');
  await page.getByTestId('atomic-key').blur();
  await expect(page.locator('.task-bar[data-task-key=""]').filter({ hasText: 'TT-125' })).toHaveCount(1);

  // Split the period on 10 Dec, change the gap and merge it back by zero gap.
  await page.getByTestId('atomic-add-period').click();
  await page.getByTestId('atomic-add-period-confirm').click();
  await expect(page.getByTestId('atomic-add-period-error')).toContainText('дату');
  await page.getByTestId('atomic-add-period-date').fill('2026-12-10');
  await page.getByTestId('atomic-add-period-confirm').click();
  await expect(page.locator('.period-row')).toHaveCount(2);
  await expect(page.getByTestId('period-row-first').getByTestId('atomic-start')).toHaveValue('2026-12-09');
  await expect(page.getByTestId('period-row-first').getByTestId('atomic-end')).toHaveValue('2026-12-09');
  await expect(page.getByTestId('period-row-first').getByTestId('atomic-duration')).toHaveValue('1');
  const secondGap = page.locator('input[data-testid^="period-gap-"]');
  await expect(secondGap).toHaveValue('0');
  const secondStart = page.locator('input[data-testid^="period-start-"]');
  await expect(secondStart).toHaveValue('2026-12-10');
  await secondGap.fill('1');
  await expect(secondStart).toHaveValue('2026-12-11');
  await expect(page.getByTestId('atomic-end')).toHaveValue('2026-12-09');
  await secondGap.fill('0');
  await expect(page.locator('.period-row')).toHaveCount(1);
  await expect(page.getByTestId('atomic-start')).toHaveValue('2026-12-09');
  await expect(page.getByTestId('atomic-end')).toHaveValue('2026-12-11');
  await expect(page.getByTestId('atomic-duration')).toHaveValue('3');

  // Duration resizes the end of the only period.
  await page.getByTestId('atomic-duration').fill('2');
  await page.getByTestId('atomic-duration').blur();
  await expect(page.getByTestId('atomic-end')).toHaveValue('2026-12-10');

  // Unplan, assign an employee immediately and place the work from the card.
  await page.getByTestId('atomic-unplan').click();
  await expect(page.getByTestId('atomic-plan-empty')).toHaveText('Нет плана');
  await expect(page.getByTestId('atomic-start')).toHaveValue('');
  await expect(page.getByTestId('atomic-employee')).toHaveValue('');
  const ivanov = await optionValueByText(page, 'atomic-employee', 'Иванов');
  await page.getByTestId('atomic-employee').selectOption(ivanov);
  await expect(page.getByTestId('atomic-employee')).toHaveValue(ivanov);
  await page.getByTestId('atomic-duration').fill('4');
  await page.getByTestId('atomic-duration').blur();
  await page.getByTestId('atomic-start').fill('2026-12-14');
  await expect(page.getByTestId('atomic-start')).toHaveValue('2026-12-14');
  await expect(page.getByTestId('atomic-end')).toHaveValue('2026-12-17');
  await expect(page.getByTestId('atomic-duration')).toHaveValue('4');
  await expect(page.locator('.task-bar[data-task-id]').filter({ hasText: 'Реализация SMTP-коннектора' })).toHaveCount(0);

  // Pause requires the reason prompt; the comment is stored in history.
  await page.getByTestId('atomic-status').selectOption('paused');
  await expect(page.getByTestId('atomic-pause')).toBeVisible();
  await page.getByTestId('pause-comment').fill('Ожидаем доступ к SMTP');
  await page.getByTestId('pause-confirm').click();
  await expect(page.getByTestId('atomic-status')).toHaveValue('paused');
  await expect(page.getByTestId('atomic-pause')).toHaveCount(0);
  await page.getByTestId('tab-history').click();
  await expect(page.getByTestId('task-history')).toContainText('Статус: В работе → На паузе');
  await expect(page.getByTestId('task-history')).toContainText('Ожидаем доступ к SMTP');

  // Close and reopen: new empty cycle, planning fields unlocked again.
  await page.getByTestId('tab-main').click();
  await page.getByTestId('atomic-status').selectOption('closed');
  await expect(page.getByTestId('atomic-status')).toHaveValue('closed');
  await expect(page.getByTestId('atomic-start')).toBeDisabled();
  await expect(page.getByTestId('atomic-unplan')).toHaveCount(0);
  await page.getByTestId('atomic-status').selectOption('active');
  await expect(page.getByTestId('atomic-status')).toHaveValue('active');
  await expect(page.getByTestId('atomic-plan-empty')).toHaveText('Нет плана');
  await expect(page.getByTestId('atomic-start')).toHaveValue('');
  await expect(page.getByTestId('atomic-title')).toHaveValue('Реализация SMTP-коннектора');
  await page.getByTestId('tab-history').click();
  await expect(page.getByTestId('task-history')).toContainText('Статус: Закрыта → В работе');
  await expect(page.getByTestId('task-history')).toContainText('Создан цикл работы');
});

test('T21 closing the last work closes the parent and actual close date can be corrected', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openCard(page);

  // Close TT-126, TT-128 and TT-127 in the card; the last one closes the parent.
  await page.locator('.subtask-item').filter({ hasText: 'Согласование требований по почтовому шлюзу' }).click();
  await page.getByTestId('atomic-status').selectOption('closed');
  await expect(page.getByTestId('atomic-status')).toHaveValue('closed');
  await page.locator('.subtask-item').filter({ hasText: 'Интеграционное тестирование обмена' }).click();
  await page.getByTestId('atomic-status').selectOption('closed');
  await expect(page.getByTestId('atomic-status')).toHaveValue('closed');
  await page.locator('.subtask-item').filter({ hasText: 'Реализация SMTP-коннектора' }).click();
  await page.getByTestId('atomic-status').selectOption('closed');
  await expect(page.getByTestId('atomic-status')).toHaveValue('closed');

  await expect(page.getByTestId('subtasks-progress')).toHaveText('Закрыто 3 из 3');
  await expect(page.getByTestId('header-actual-closed')).toHaveText('09.12.2026');
  await page.getByTestId('header-closed-on-edit').click();
  await expect(page.getByTestId('header-closed-on-input')).toHaveValue('2026-12-09');
  await page.getByTestId('header-closed-on-input').fill('2026-12-08');
  await page.getByTestId('header-closed-on-save').click();
  await expect(page.getByTestId('header-closed-on-form')).toHaveCount(0);
  await expect(page.getByTestId('header-actual-closed')).toHaveText('08.12.2026');

  // Reset returns the automatic close date.
  await page.getByTestId('header-closed-on-edit').click();
  await page.getByTestId('header-closed-on-reset').click();
  await expect(page.getByTestId('header-closed-on-form')).toHaveCount(0);
  await expect(page.getByTestId('header-actual-closed')).toHaveText('09.12.2026');
  await page.getByTestId('tab-history').click();
  await expect(page.getByTestId('task-history')).toContainText('Фактическая дата закрытия');
});

test('T21 card visual check in light and dark themes', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openCard(page);
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await page.screenshot({ path: 'test-results/T21-card-light.png' });

  // Close, switch the theme and reopen the same card.
  await page.getByTestId('task-modal-close').click();
  await expect(page.getByTestId('task-modal')).toHaveCount(0);
  await page.getByTestId('theme-toggle').click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await page.locator('.task-bar[data-task-key="TT-127"]').dblclick();
  await expect(page.getByTestId('task-modal')).toBeVisible();
  await expect(page.getByTestId('composite-key')).toHaveValue('TT-125');
  await page.screenshot({ path: 'test-results/T21-card-dark.png' });
});
