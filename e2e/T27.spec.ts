import { test, expect, type Page } from '@playwright/test';

test.use({ locale: 'ru-RU' });

async function openDaily(page: Page): Promise<void> {
  await page.goto('/');
  await page.getByTestId('nav-daily').click();
  await expect(page.getByTestId('daily-screen')).toBeVisible();
}

test('T27 the first stage shows the composite tasks of the lead analysts', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openDaily(page);

  await expect(page.getByTestId('daily-analyst-stage')).toBeVisible();
  await expect(page.getByTestId('daily-parent-TT-125')).toBeVisible();
  await expect(page.getByTestId('daily-child-TT-126')).toBeVisible();
  await expect(page.getByTestId('daily-child-TT-127')).toBeVisible();

  // The discussion mark changes the progress of the meeting, not the task.
  const progress = await page.getByTestId('daily-progress').textContent();
  await page.getByTestId('daily-discuss-TT-125').click();
  await expect(page.getByTestId('daily-progress')).not.toHaveText(progress ?? '');
  await expect(page.getByTestId('daily-discuss-TT-125')).toHaveAttribute('aria-pressed', 'true');
});

test('T27 the second stage filters only the subtasks of the discussed parents', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openDaily(page);

  await page.getByTestId('daily-discuss-TT-125').click();
  await page.getByTestId('daily-stage-employee').click();
  await expect(page.getByTestId('daily-employee-stage')).toBeVisible();

  const row = page.getByTestId('daily-item-TT-127');
  await expect(row).toBeVisible();
  await expect(row).toContainText('Обсудили основную задачу');

  await page.getByTestId('daily-hide-discussed').check();
  await expect(page.getByTestId('daily-item-TT-127')).toBeHidden();
  await expect(page.getByTestId('daily-hidden-count')).toContainText('Скрыто строк');
  // The standalone work stays visible.
  await expect(page.getByTestId('daily-item-TT-130')).toBeVisible();
});

test('T27 the common notes of the meeting are saved', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openDaily(page);

  await page.getByTestId('daily-notes').fill('Договорились перенести ревью на четверг');
  await page.getByTestId('daily-notes').blur();
  await expect(page.getByTestId('daily-notes')).toHaveValue('Договорились перенести ревью на четверг');
});

test('T27 review the interrupted meeting keeps stage, marks and the last note after leaving', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openDaily(page);

  await page.getByTestId('daily-discuss-TT-125').click();
  await page.getByTestId('daily-notes').fill('Первая версия');
  await page.getByTestId('daily-notes').blur();
  await page.getByTestId('daily-notes').fill('Вторая версия заметки');
  await page.getByTestId('daily-notes').blur();
  await page.getByTestId('daily-stage-employee').click();
  await expect(page.getByTestId('daily-employee-stage')).toBeVisible();

  // Leaving the section and coming back resumes the same unfinished meeting.
  await page.getByTestId('nav-team').click();
  await page.getByTestId('nav-daily').click();
  await expect(page.getByTestId('daily-employee-stage')).toBeVisible();
  await expect(page.getByTestId('daily-stage-employee')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('daily-notes')).toHaveValue('Вторая версия заметки');

  await page.getByTestId('daily-stage-analyst').click();
  await expect(page.getByTestId('daily-progress')).toContainText('Этап 1: 1 из 18');
  await expect(page.getByTestId('daily-discuss-TT-125')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('daily-error')).toHaveCount(0);
});

test('T27 review the finish is disabled after completion and the next meeting is separate', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openDaily(page);

  await page.getByTestId('daily-finish').evaluate((el: HTMLElement) => {
    el.click();
    el.click();
  });
  await expect(page.getByTestId('meeting-snapshot')).toBeVisible();
  await expect(page.getByTestId('daily-finish')).toBeDisabled();
  await expect(page.getByTestId('daily-finish-status')).toContainText('Встреча завершена');

  // The next meeting of the same day is a new draft with a new id, and it
  // starts only by the explicit action of the user (F08).
  await page.getByTestId('nav-team').click();
  await page.getByTestId('nav-daily').click();
  await expect(page.getByTestId('daily-screen')).toBeVisible();
  // The finished meeting is shown for reading, the new one is not started
  // without the explicit action.
  await expect(page.getByTestId('daily-finish')).toBeDisabled();
  await expect(page.getByTestId('meeting-snapshot')).toBeVisible();
  await page.getByTestId('daily-start-next').click();
  await expect(page.getByTestId('daily-finish')).toBeEnabled();
  await expect(page.getByTestId('meeting-snapshot')).toHaveCount(0);

  await page.getByTestId('daily-history').click();
  await expect(page.getByTestId('meeting-history').getByRole('button')).toHaveCount(2);
  const ids = await page
    .getByTestId('meeting-history')
    .getByRole('button')
    .evaluateAll((nodes) => nodes.map((n) => n.getAttribute('data-testid')));
  expect(new Set(ids).size).toBe(2);
  expect(ids.join(' ')).not.toContain('meeting-2026-12-09');
});

async function waitOps(page: Page, min: number): Promise<void> {
  await expect
    .poll(async () => Number((await page.getByTestId('workspace-demo').getAttribute('data-ops')) ?? 0))
    .toBeGreaterThanOrEqual(min);
}

const ops = async (page: Page): Promise<number> =>
  Number((await page.getByTestId('workspace-demo').getAttribute('data-ops')) ?? 0);

test('R09 review a task created during the meeting keeps the fixed agenda and is available next time', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openDaily(page);
  await waitOps(page, 1);
  const parentOrder = () =>
    page
      .locator('[data-testid="daily-analyst-stage"] article.daily-parent')
      .evaluateAll((nodes) => nodes.map((node) => node.getAttribute('data-testid')));
  const orderBefore = await parentOrder();
  expect(orderBefore.length).toBeGreaterThan(0);

  await page.getByTestId('daily-discuss-TT-125').click();
  await expect(page.getByTestId('daily-discuss-TT-125')).toHaveAttribute('aria-pressed', 'true');
  await waitOps(page, 2);
  const progressBefore = await page.getByTestId('daily-progress').textContent();

  // A new composite task is created from the daily after the meeting started.
  await page.getByTestId('daily-create').click();
  const dialog = page.getByTestId('daily-create-dialog');
  await expect(dialog).toBeVisible();
  await page.getByTestId('quick-title').fill('R09 НОВАЯ-РАБОТА');
  await page.getByTestId('quick-template').selectOption({ label: 'Стандартная задача разработки' });
  await page.getByTestId('quick-deadline').fill('2026-12-20');
  await page.getByTestId('quick-submit').click();
  await expect(dialog).toHaveCount(0);
  await waitOps(page, 3);

  // The current agenda is fixed: composition, order, counter and the mark are stable.
  expect(await parentOrder()).toEqual(orderBefore);
  await expect(page.getByTestId('daily-analyst-stage')).not.toContainText('R09 НОВАЯ-РАБОТА');
  await expect(page.getByTestId('daily-progress')).toHaveText(progressBefore ?? '');
  await expect(page.getByTestId('daily-discuss-TT-125')).toHaveAttribute('aria-pressed', 'true');

  // Leaving and reopening resumes the same draft with the same fixed agenda.
  await page.getByTestId('nav-team').click();
  await page.getByTestId('nav-daily').click();
  await expect(page.getByTestId('daily-screen')).toBeVisible();
  expect(await parentOrder()).toEqual(orderBefore);
  await expect(page.getByTestId('daily-analyst-stage')).not.toContainText('R09 НОВАЯ-РАБОТА');

  // The new work is available to the next meeting.
  await page.getByTestId('daily-finish').click();
  await expect(page.getByTestId('meeting-snapshot')).toBeVisible();
  await page.getByTestId('daily-start-next').click();
  await expect(page.getByTestId('daily-analyst-stage')).toContainText('R09 НОВАЯ-РАБОТА');
});

test('R11 review a finished meeting is locked and the next meeting starts explicitly', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openDaily(page);
  await waitOps(page, 1);

  await page.getByTestId('daily-discuss-TT-125').click();
  await expect(page.getByTestId('daily-discuss-TT-125')).toHaveAttribute('aria-pressed', 'true');
  await page.getByTestId('daily-notes').fill('ОБЩАЯ-ДО-ФИНИША');
  await page.getByTestId('daily-notes').blur();
  await waitOps(page, 3);

  await page.getByTestId('daily-finish').click();
  await expect(page.getByTestId('meeting-snapshot')).toBeVisible();
  const finishMarkdown = await page.getByTestId('meeting-snapshot').getByTestId('snapshot-markdown').textContent();

  // Every mutation control is locked.
  await expect(page.getByTestId('daily-notes')).toBeDisabled();
  await expect(page.getByTestId('daily-stage-employee')).toBeDisabled();
  await expect(page.getByTestId('daily-create')).toBeDisabled();
  await expect(page.getByTestId('daily-discuss-TT-125')).toBeDisabled();

  // Even a DOM-level bypass of the disabled attribute leaves no late event or note.
  const opsAfterFinish = await ops(page);
  await page.getByTestId('daily-notes').evaluate((el: HTMLTextAreaElement) => {
    el.removeAttribute('disabled');
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
    setter?.call(el, 'ПОЗДНЯЯ-ЗАМЕТКА');
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.blur();
  });
  await page.getByTestId('daily-stage-employee').evaluate((el: HTMLElement) => {
    el.removeAttribute('disabled');
    el.click();
  });
  await page.getByTestId('daily-discuss-TT-125').evaluate((el: HTMLElement) => {
    el.removeAttribute('disabled');
    el.click();
  });
  await page.getByTestId('daily-create').evaluate((el: HTMLElement) => {
    el.removeAttribute('disabled');
    el.click();
  });
  await expect(page.getByTestId('daily-create-dialog')).toHaveCount(0);
  await expect(page.getByTestId('daily-analyst-stage')).toBeVisible();
  await expect(page.getByTestId('daily-notes')).toHaveValue('ОБЩАЯ-ДО-ФИНИША');
  await expect(page.getByTestId('daily-discuss-TT-125')).toHaveAttribute('aria-pressed', 'true');
  expect(await ops(page)).toBe(opsAfterFinish);

  // The next meeting is started explicitly and has its own id.
  await page.getByTestId('daily-start-next').click();
  await expect(page.getByTestId('meeting-snapshot')).toHaveCount(0);
  await expect(page.getByTestId('daily-notes')).toBeEnabled();
  await expect(page.getByTestId('daily-stage-analyst')).toHaveAttribute('aria-pressed', 'true');

  await page.getByTestId('daily-notes').fill('НОВАЯ-ВСТРЕЧА');
  await page.getByTestId('daily-notes').blur();
  await waitOps(page, opsAfterFinish + 2);
  await page.getByTestId('daily-finish').click();
  await expect(page.getByTestId('meeting-snapshot')).toBeVisible();

  await page.getByTestId('daily-history').click();
  const entries = page.locator('[data-testid="meeting-history"] button[data-testid^="meeting-history-"]');
  await expect(entries).toHaveCount(2);
  const ids = await entries.evaluateAll((nodes) => nodes.map((node) => node.getAttribute('data-testid')));
  expect(new Set(ids).size).toBe(2);
  expect(ids.join(' ')).not.toContain('meeting-2026-12-09');

  // The first finished meeting is unchanged; the second holds the new notes.
  const historyMarkdown = page.getByTestId('meeting-history').getByTestId('snapshot-markdown');
  await entries.nth(1).click();
  await expect(historyMarkdown).toContainText('ОБЩАЯ-ДО-ФИНИША');
  await expect(historyMarkdown).not.toContainText('НОВАЯ-ВСТРЕЧА');
  await expect(historyMarkdown).not.toContainText('ПОЗДНЯЯ-ЗАМЕТКА');
  expect(finishMarkdown ?? '').toContain('ОБЩАЯ-ДО-ФИНИША');
  await entries.nth(0).click();
  await expect(historyMarkdown).toContainText('НОВАЯ-ВСТРЕЧА');
});

test.describe('R10 review the daily across local midnight in Asia/Yekaterinburg', () => {
  test.use({ timezoneId: 'Asia/Yekaterinburg' });

  test('R10 review the opened meeting keeps its day after midnight, sleep and wake', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    // 2026-12-09 23:59 in Yekaterinburg (UTC+5).
    await page.clock.install({ time: new Date('2026-12-09T18:59:00.000Z') });
    await page.goto('/?today=2026-12-09&daySync=1');
    await page.getByTestId('nav-daily').click();
    await expect(page.getByTestId('daily-screen')).toBeVisible();
    await expect(page.getByTestId('workspace-demo')).toHaveAttribute('data-day', '2026-12-09');

    await expect(page.getByTestId('daily-date')).toHaveText('09.12.2026');
    await expect(page.getByTestId('daily-analyst-stage')).toContainText('Дата встречи: 09.12.2026');
    await page.getByTestId('daily-discuss-TT-125').click();
    await page.getByTestId('daily-notes').fill('ПЕРЕД-ПОЛНОЧЬЮ');
    await page.getByTestId('daily-notes').blur();
    await waitOps(page, 3);

    // Midnight passes and the machine wakes up after a sleep.
    await page.clock.fastForward('00:03:00');
    await page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
      document.dispatchEvent(new Event('visibilitychange'));
      Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
      document.dispatchEvent(new Event('visibilitychange'));
      window.dispatchEvent(new Event('focus'));
    });
    await expect(page.getByTestId('workspace-demo')).toHaveAttribute('data-day', '2026-12-10');

    // The opened meeting keeps its own day in both stages.
    await expect(page.getByTestId('daily-date')).toHaveText('09.12.2026');
    await expect(page.getByTestId('daily-analyst-stage')).toContainText('Дата встречи: 09.12.2026');
    await page.getByTestId('daily-stage-employee').click();
    await expect(page.getByTestId('daily-employee-stage')).toContainText('Встреча: 09.12.2026');

    // Snapshot and history use the saved day, not the new day or the UTC prefix.
    await page.getByTestId('daily-finish').click();
    await expect(page.getByTestId('meeting-snapshot')).toBeVisible();
    await expect(page.getByTestId('snapshot-markdown')).toContainText('# Дейли 09.12.2026');
    await page.getByTestId('daily-history').click();
    await expect(page.getByTestId('meeting-history')).toContainText('09.12.2026');
    await expect(page.getByTestId('meeting-history')).not.toContainText('10.12.2026');

    // The next meeting uses the new day.
    await page.getByTestId('daily-start-next').click();
    await expect(page.getByTestId('daily-date')).toHaveText('10.12.2026');
    await expect(page.getByTestId('daily-analyst-stage')).toContainText('Дата встречи: 10.12.2026');
  });
});

test('G08 G14 finished daily keeps the saved result after navigation', async ({page}) => {
  await page.setViewportSize({width:1024,height:640});
  await page.goto('/');
  const t = (id: string) => page.getByTestId(id);
  await t('nav-daily').click();
  await t('daily-discuss-TT-125').click();
  await t('daily-notes').fill('Review815');
  await t('daily-notes').blur();
  await t('daily-finish').click();
  await expect(t('meeting-snapshot')).toBeVisible();
  const before = await t('daily-progress').innerText();
  await t('nav-team').click();
  await t('nav-daily').click();
  await expect(t('daily-progress')).toHaveText(before);
  await expect(t('daily-notes')).toHaveValue('Review815');
  await expect(t('daily-discuss-TT-125')).toHaveAttribute('aria-pressed','true');
  await expect(page.getByText('Встреча завершена', {exact:true})).toHaveCount(1);
});
