import { test, expect, type Page } from '@playwright/test';

test.use({ locale: 'ru-RU' });

interface Variant {
  name: string;
  url: string;
}

const VARIANTS: Variant[] = [
  { name: 'base', url: '/' },
  { name: 'history', url: '/?history=3y' },
];

async function nodes(page: Page): Promise<number> {
  return page.evaluate(() => document.querySelectorAll('*').length);
}

async function measureSearch(page: Page, value: string): Promise<number> {
  return page.evaluate((next) => {
    const input = document.querySelector('[data-testid="register-search"]') as HTMLInputElement | null;
    if (!input) throw new Error('register-search not found');
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
    if (!setter) throw new Error('no value setter');
    const start = performance.now();
    setter.call(input, next);
    input.dispatchEvent(new Event('input', { bubbles: true }));
    return Math.round((performance.now() - start) * 100) / 100;
  }, value);
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

function p95(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1)];
}

test('E2 browser stand: search, meeting stage and DOM nodes with and without three years of history', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const report: Record<string, unknown> = {};

  await page.setViewportSize({ width: 1440, height: 900 });
  for (const variant of VARIANTS) {
    const loadStart = Date.now();
    await page.goto(variant.url);
    await expect(page.getByTestId('workspace-demo')).toBeVisible();
    const loadMs = Date.now() - loadStart;

    await page.getByTestId('nav-register').click();
    await expect(page.getByTestId('register-screen')).toBeVisible();
    const footerRows = async (): Promise<number> => {
      const text = (await page.getByTestId('register-footer-rows').textContent()) ?? '';
      const match = text.match(/из\s+(\d+)/);
      if (!match) throw new Error(`no row count in "${text}"`);
      return Number(match[1]);
    };
    const totalRows = await footerRows();
    const renderedRows = await page.locator('.register-data-row').count();
    const scrollMetrics = await page.evaluate(() => {
      const grid = document.querySelector('[data-testid="register-grid"]') as HTMLElement;
      return { scrollHeight: grid.scrollHeight, clientHeight: grid.clientHeight, scrollTop: grid.scrollTop };
    });
    const registerNodes = await nodes(page);
    const topRow = (await page.locator('.register-data-row').first().getAttribute('data-testid')) ?? '';
    const searchRaw: number[] = [await measureSearch(page, '')];
    for (let round = 0; round < 5; round += 1) {
      for (const query of ['Реализация', 'историческая', 'TT-127', '']) {
        searchRaw.push(await measureSearch(page, query));
        await page.waitForTimeout(0);
      }
    }
    await expect(page.getByTestId('register-search')).toHaveValue('');
    const searchRowCount = await footerRows();
    expect(searchRowCount).toBe(totalRows);
    // Scrolling to the end renders the last rows, the virtual table keeps the
    // full scroll height and returns to the top window.
    const scrollCheck = await page.evaluate(async () => {
      const grid = document.querySelector('[data-testid="register-grid"]') as HTMLElement;
      const frame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      grid.scrollTop = grid.scrollHeight;
      await frame();
      await frame();
      const bottomTestId = document.querySelector('.register-data-row:last-of-type')?.getAttribute('data-testid') ?? '';
      const bottomRendered = document.querySelectorAll('.register-data-row').length;
      grid.scrollTop = 0;
      await frame();
      await frame();
      return { bottomRendered, bottomTestId };
    });
    expect(scrollCheck.bottomRendered).toBeGreaterThan(0);
    expect(scrollCheck.bottomTestId).not.toBe(topRow);

    await page.getByTestId('nav-daily').click();
    await expect(page.getByTestId('daily-screen')).toBeVisible();
    // After a finished meeting the daily is opened for reading, and the next
    // meeting starts by the explicit action of the user (F08).
    const startNext = page.getByTestId('daily-start-next');
    if (await startNext.count()) {
      await startNext.click();
      await expect(page.getByTestId('daily-finish')).toBeEnabled();
    }
    await expect(page.getByTestId('daily-analyst-stage')).toBeVisible();
    const dailyNodes = await nodes(page);
    const stageSyncMs = await page.evaluate(() => {
      const button = document.querySelector('[data-testid="daily-stage-employee"]') as HTMLButtonElement | null;
      if (!button) throw new Error('daily-stage-employee not found');
      const start = performance.now();
      button.click();
      return Math.round((performance.now() - start) * 100) / 100;
    });
    const stageStart = Date.now();
    await expect(page.getByTestId('daily-employee-stage')).toBeVisible();
    const stageRenderMs = Date.now() - stageStart;
    await expect(page.getByTestId('daily-stage-employee')).toHaveAttribute('aria-pressed', 'true');
    const employeeNodes = await nodes(page);

    report[variant.name] = {
      loadMs,
      totalRows,
      renderedRows,
      scrollMetrics,
      registerNodes,
      searchRaw,
      searchMedianMs: median(searchRaw),
      searchP95Ms: p95(searchRaw),
      scrollCheck,
      dailyNodes,
      stageSyncMs,
      stageRenderMs,
      employeeNodes,
    };
  }

  console.log('E2_BROWSER', JSON.stringify(report));
  expect(errors).toEqual([]);
  expect((report.base as { totalRows: number }).totalRows).toBe(113);
  expect((report.history as { totalRows: number }).totalRows).toBe(413);
  for (const variant of VARIANTS) {
    const data = report[variant.name] as {
      totalRows: number;
      renderedRows: number;
      scrollMetrics: { scrollHeight: number; clientHeight: number };
    };
    expect(data.renderedRows).toBeLessThan(data.totalRows);
    // The scroll height matches the full set of 27 px rows even when only a window is rendered.
    expect(data.scrollMetrics.scrollHeight).toBeGreaterThanOrEqual(data.totalRows * 27);
    expect(data.scrollMetrics.scrollHeight).toBeLessThan(data.totalRows * 27 + 80);
  }
});
