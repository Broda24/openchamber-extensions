import { test, expect } from '@playwright/test';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { guestFramePolicy } from '@openchamber/sdk';

let server;
let origin;
const root = new URL('../../', import.meta.url);
const files = new Map([
  ['/', ['tests/browser/host.html', 'text/html']],
  ['/panel/index.html', ['panel/index.html', 'text/html']],
  ['/panel/main.js', ['panel/main.js', 'text/javascript']],
  ['/panel/styles.css', ['panel/styles.css', 'text/css']],
]);

test.beforeAll(async () => {
  server = createServer(async (request, response) => {
    const pathname = new URL(request.url, 'http://test.invalid').pathname;
    const file = files.get(pathname);
    if (!file) { response.writeHead(404).end(); return; }
    const headers = { 'Content-Type': `${file[1]}; charset=utf-8`, 'Cache-Control': 'no-store' };
    if (pathname !== '/') {
      headers['Content-Security-Policy'] = guestFramePolicy(origin);
      headers['Access-Control-Allow-Origin'] = 'null';
    }
    response.writeHead(200, headers).end(await readFile(fileURLToPath(new URL(file[0], root))));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  origin = `http://127.0.0.1:${server.address().port}`;
});
test.afterAll(async () => { await new Promise((resolve) => server.close(resolve)); });

test.beforeEach(async ({ page }) => {
  page.__errors = [];
  page.on('pageerror', (error) => page.__errors.push(error.message));
});
test.afterEach(async ({ page }) => { expect(page.__errors).toEqual([]); });

const over = () => ({
  generatedAt: '2026-12-08T11:29:00.000Z',
  source: 'opencode api get /api/experimental/usage/limits',
  workspace: { id: 'wrk_test', name: 'Test' },
  windows: {
    rolling: { percent: 3, limited: false, resetsAt: 1796733711000, resetAt: '2026-12-08T12:41:51.000Z' },
    weekly: { percent: 11, limited: false, resetsAt: 1797206400000, resetAt: '2026-12-14T00:00:00.000Z' },
    monthly: { percent: 9, limited: false, resetsAt: 1799265111000, resetAt: '2027-01-06T19:51:51.000Z' },
  },
  forecast: {
    usedPercent: 9,
    remainingPercent: 91,
    periodStart: '2026-12-06T19:51:51.000Z',
    periodEnd: '2027-01-06T19:51:51.000Z',
    periodDays: 31,
    elapsedDays: 1.65,
    daysLeft: 29.35,
    allowedPerDay: 3.1,
    currentPerDay: 5.46,
    planPercent: 5.3,
    deltaPercent: 3.7,
    paceRatio: 1.76,
    projectedEnd: '2026-12-25T04:06:00.000Z',
    bufferDays: -12.7,
    projectedBeforeReset: true,
    status: 'over',
    pauseDays: 1.3,
    range: { earliestEnd: '2026-12-24T04:00:00.000Z', latestEnd: '2026-12-26T04:00:00.000Z' },
  },
  history: [
    { t: Date.parse('2026-12-06T19:51:51.000Z'), used: 0 },
    { t: Date.parse('2026-12-07T12:00:00.000Z'), used: 4 },
    { t: Date.parse('2026-12-08T11:29:00.000Z'), used: 9 },
  ],
  notes: [
    'Die Prozentwerte sind ganzzahlig; die Prognose kann um 1–2 Tage schwanken.',
    'Der Verlauf beginnt mit der Installation. <b>kein HTML</b>',
  ],
});

const under = () => {
  const data = over();
  data.forecast = {
    ...data.forecast,
    usedPercent: 20,
    remainingPercent: 80,
    daysLeft: 10,
    allowedPerDay: 8,
    currentPerDay: 0.95,
    projectedEnd: '2027-03-20T12:00:00.000Z',
    bufferDays: 73.2,
    projectedBeforeReset: false,
    status: 'under',
    pauseDays: null,
  };
  data.windows.monthly.percent = 20;
  data.history = data.history.map((point) => ({ ...point, used: point.used * 2 }));
  return data;
};

async function open(page, answer) {
  await page.goto(origin);
  await page.evaluate((answer) => { testHost.serviceAnswer = answer; testHost.reloadFrame(); }, answer);
  return page.frameLocator('iframe');
}

test('zeigt Monatsstand, Prognose, Chart und Limits', async ({ page }) => {
  const frame = await open(page, { ok: true, status: 200, body: JSON.stringify(over()) });

  await expect(frame.getByRole('heading', { name: 'OpenCode Go', level: 1 })).toBeVisible();
  await expect(frame.locator('.hero-number')).toContainText('9 %');
  await expect(frame.getByText('Über Plan')).toBeVisible();
  await expect(frame.locator('.forecast-text')).toContainText('25.12.2026');
  await expect(frame.locator('.forecast-text')).toContainText('12,7 Tage vor dem Reset');
  await expect(frame.getByRole('img', { name: 'Monatsverlauf des OpenCode-Go-Kontingents' })).toBeVisible();
  await expect(frame.getByRole('heading', { name: 'Limits' })).toBeVisible();
  await expect(frame.locator('.window-title').filter({ hasText: '5 Stunden' })).toBeVisible();
  await expect(frame.locator('.window-title').filter({ hasText: 'Woche' })).toBeVisible();
  await expect(frame.locator('.window-title').filter({ hasText: 'Monat' })).toBeVisible();
  await expect(frame.locator('.stat').filter({ hasText: 'Pause nötig' })).toContainText('1,3 Tage');
  // Daten werden als Text gezeigt, nie als HTML.
  await expect(frame.locator('.notes')).toContainText('<b>kein HTML</b>');
  await expect(frame.locator('b')).toHaveCount(0);
});

test('unter Plan: Puffer statt Pause', async ({ page }) => {
  const frame = await open(page, { ok: true, status: 200, body: JSON.stringify(under()) });
  await expect(frame.getByText('Im Plan')).toBeVisible();
  await expect(frame.locator('.forecast-text')).toContainText('Puffer');
  await expect(frame.locator('.stat').filter({ hasText: /^Puffer/ })).toContainText('73,2 Tage');
});

test('ohne Dienst: Hinweis auf die Freigabe', async ({ page }) => {
  const frame = await open(page, { ok: false, code: 'NO_SERVICE', error: 'Test: kein Dienst' });
  await expect(frame.getByText('Hintergrunddienst nicht freigegeben')).toBeVisible();
  await expect(frame.getByRole('button', { name: 'Erneut versuchen' })).toBeVisible();
});
