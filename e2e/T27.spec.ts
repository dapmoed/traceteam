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

  // The next meeting of the same day is a new draft with a new id.
  await page.getByTestId('nav-team').click();
  await page.getByTestId('nav-daily').click();
  await expect(page.getByTestId('daily-screen')).toBeVisible();
  await page.getByTestId('daily-finish').click();
  await expect(page.getByTestId('meeting-snapshot')).toBeVisible();

  await page.getByTestId('daily-history').click();
  await expect(page.getByTestId('meeting-history').getByRole('button')).toHaveCount(2);
  const ids = await page
    .getByTestId('meeting-history')
    .getByRole('button')
    .evaluateAll((nodes) => nodes.map((n) => n.getAttribute('data-testid')));
  expect(new Set(ids).size).toBe(2);
  expect(ids.join(' ')).not.toContain('meeting-2026-12-09');
});
