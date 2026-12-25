/* global setTimeout, fetch, process, window, document, performance, MutationObserver, console */
// E2 build/cold-start measurement (review #52).
// Usage: npm run build && node scripts/measure-build.mjs
// Serves dist/ with `vite preview` and loads it in Chromium with a cold cache.
// The phone context uses an iPhone user agent, 390x844 and 4x CPU throttling;
// the desktop context uses 1440x900 without throttling. Numbers are printed as
// E2_BUILD JSON. This is a browser stand measurement, not a physical iPhone.
import { spawn } from 'node:child_process';
import { chromium } from '@playwright/test';

const PORT = 4173;
const URL = `http://localhost:${PORT}/`;
const RUNS = 3;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitServer() {
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(URL);
      if (res.ok) return;
    } catch {
      /* not ready */
    }
    await sleep(150);
  }
  throw new Error('preview server did not start');
}

const server = spawn('npm', ['run', 'preview', '--', '--port', String(PORT), '--strictPort'], {
  stdio: 'ignore',
  detached: false,
});

let browser;
try {
  await waitServer();
  browser = await chromium.launch();
  const variants = [
    {
      name: 'phone',
      context: {
        viewport: { width: 390, height: 844 },
        deviceScaleFactor: 2,
        isMobile: true,
        hasTouch: true,
        userAgent:
          'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1',
      },
      cpuRate: Number(process.env.E2_CPU_RATE ?? '') || 4,
    },
    {
      name: 'desktop',
      context: { viewport: { width: 1440, height: 900 } },
      cpuRate: Number(process.env.E2_CPU_RATE ?? '') || 1,
    },
  ];
  const report = {};
  for (const variant of variants) {
    const runs = [];
    for (let i = 0; i < RUNS; i += 1) {
      const context = await browser.newContext({ ...variant.context, bypassCSP: false });
      const page = await context.newPage();
      const client = await context.newCDPSession(page);
      await client.send('Network.setCacheDisabled', { cacheDisabled: true });
      if (variant.cpuRate > 1) {
        await client.send('Emulation.setCPUThrottlingRate', { rate: variant.cpuRate });
      }
      await context.addInitScript(() => {
        window.__e2FirstRenderMs = null;
        const record = () => {
          const root = document.getElementById('root');
          if (root && root.childElementCount > 0 && window.__e2FirstRenderMs === null) {
            window.__e2FirstRenderMs = performance.now();
          }
        };
        const observer = new MutationObserver(record);
        document.addEventListener('DOMContentLoaded', () => {
          const root = document.getElementById('root');
          if (root) observer.observe(root, { childList: true });
          record();
        });
      });
      await page.goto(URL, { waitUntil: 'load' });
      await page.waitForFunction(() => (window.__e2FirstRenderMs ?? null) !== null, null, { timeout: 15_000 });
      const metrics = await page.evaluate(() => {
        const nav = performance.getEntriesByType('navigation')[0];
        const resources = performance
          .getEntriesByType('resource')
          .filter((entry) => entry.initiatorType === 'script' || /\\.js(\\?|$)/.test(entry.name))
          .map((entry) => ({
            name: entry.name.split('/').pop(),
            transferSize: entry.transferSize,
            encodedBodySize: entry.encodedBodySize,
          }));
        return {
          firstRenderMs: Math.round(window.__e2FirstRenderMs),
          domContentLoadedMs: Math.round(nav?.domContentLoadedEventEnd ?? 0),
          loadMs: Math.round(nav?.loadEventEnd ?? 0),
          jsResources: resources,
          jsTransferBytes: resources.reduce((sum, item) => sum + item.transferSize, 0),
          jsEncodedBytes: resources.reduce((sum, item) => sum + item.encodedBodySize, 0),
        };
      });
      runs.push(metrics);
      await context.close();
    }
    const pick = (key) => {
      const values = runs.map((run) => run[key]).sort((a, b) => a - b);
      return values[Math.floor(values.length / 2)];
    };
    report[variant.name] = {
      runs,
      median: {
        firstRenderMs: pick('firstRenderMs'),
        domContentLoadedMs: pick('domContentLoadedMs'),
        loadMs: pick('loadMs'),
        jsTransferBytes: pick('jsTransferBytes'),
        jsEncodedBytes: pick('jsEncodedBytes'),
      },
    };
  }
  console.log('E2_BUILD', JSON.stringify(report));
} finally {
  await browser?.close();
  server.kill('SIGTERM');
}
