import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: './e2e',
  timeout: 30_000,
  expect: { timeout: 10_000 },
  // Файлы содержат независимые тесты (у каждого свой контекст и стенд в памяти),
  // поэтому их можно распределять по воркерам целиком, а не файлами.
  fullyParallel: true,
  // По умолчанию используем все логические ядра; E2E_WORKERS позволяет снизить
  // нагрузку на машине, например E2E_WORKERS=4.
  workers: process.env.E2E_WORKERS || '100%',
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
