import { defineConfig, devices } from '@playwright/test';

/**
 * The number of the workers of Playwright (F22).
 *
 * The value of the environment variable is a string: a positive whole number
 * is converted into a number, a percentage is kept as it is, and the default
 * is 100% of the logical cores. An invalid value is reported with a clear
 * message instead of the `config.workers must be a number or percentage` of
 * Playwright.
 */
export function resolveWorkers(value: string | undefined): number | string {
  const raw = (value ?? '').trim();
  if (!raw) return '100%';
  if (raw.endsWith('%')) {
    const percent = Number(raw.slice(0, -1));
    if (!Number.isInteger(percent) || percent <= 0 || percent > 100) {
      throw new Error(
        `E2E_WORKERS должен быть положительным целым числом или процентом от 1 до 100: ${raw}`,
      );
    }
    return `${percent}%`;
  }
  const count = Number(raw);
  if (!Number.isInteger(count) || count <= 0) {
    throw new Error(
      `E2E_WORKERS должен быть положительным целым числом или процентом от 1 до 100: ${raw}`,
    );
  }
  return count;
}

export default defineConfig({
  testDir: './e2e',
  timeout: 30_000,
  expect: { timeout: 10_000 },
  // Файлы содержат независимые тесты (у каждого свой контекст и стенд в памяти),
  // поэтому их можно распределять по воркерам целиком, а не файлами.
  fullyParallel: true,
  // По умолчанию используем все логические ядра; E2E_WORKERS позволяет снизить
  // нагрузку на машине, например E2E_WORKERS=4.
  workers: resolveWorkers(process.env.E2E_WORKERS),
  reporter: [['list']],
  use: {
    baseURL: 'http://localhost:1420',
    trace: 'retain-on-failure',
  },
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } } },
    { name: 'webkit', use: { ...devices['Desktop Safari'], viewport: { width: 1440, height: 900 } } },
  ],
  webServer: {
    // E2E идут по production-сборке приложения в тестовом режиме `--mode e2e`:
    // её обслуживает `vite preview`, интерфейс отвечает быстрее dev-сервера.
    command: 'npm run e2e:serve',
    url: 'http://localhost:1420',
    reuseExistingServer: true,
    timeout: 60_000,
  },
});
