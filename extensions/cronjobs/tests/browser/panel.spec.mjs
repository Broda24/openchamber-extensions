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

const inHours = (h) => new Date(Date.now() + h * 3_600_000).toISOString();
const data = () => ({
  generatedAt: new Date().toISOString(), host: 'testhost', user: 'ops', timeZone: 'Europe/Berlin',
  cronService: { name: 'cron', state: 'active' },
  jobs: [
    { kind: 'cron', origin: 'user', source: 'crontab -l (ops)', line: 5, user: 'ops', schedule: '0 17 * * 1-5', description: 'Mo–Fr um 17:00',
      next: inHours(2), command: 'cd /srv/screener && ./run.sh <b>nicht fett</b>', comment: 'Screener-Lauf', group: 'aktien-screener', error: null },
    { kind: 'cron', origin: 'system', source: '/etc/crontab', line: 19, user: 'root', schedule: '25 6 * * *', description: 'Täglich um 06:25',
      next: inHours(10), command: 'cd / && run-parts --report /etc/cron.daily', comment: null, group: null, error: null },
  ],
  timers: [
    { kind: 'timer', scope: 'system', unit: 'apt-daily.timer', activates: 'apt-daily.service', description: 'Daily apt download activities',
      schedules: ['OnCalendar=*-*-* 06,18:00:00'], next: inHours(3), last: inHours(-5), persistent: true, active: 'active', enabled: 'enabled' },
  ],
  scriptDirs: [
    { dir: '/etc/cron.daily', schedule: '@daily', label: 'täglich', scripts: [{ name: 'logrotate', executable: true, ignored: false }, { name: 'alt', executable: false, ignored: false }],
      via: { source: '/etc/crontab', line: 19, schedule: '25 6 * * *', description: 'Täglich um 06:25', next: inHours(10) } },
  ],
  environment: [{ source: '/etc/crontab', variables: [{ name: 'SHELL', value: '/bin/sh' }] }],
  notes: [{ tone: 'info', text: 'Crontabs anderer Benutzer (auch root) sind ohne root-Rechte nicht lesbar.' }],
});

async function open(page, answer) {
  await page.goto(origin);
  await page.evaluate((answer) => { testHost.serviceAnswer = answer; testHost.reloadFrame(); }, answer);
  return page.frameLocator('iframe');
}

test('zeigt Cronjobs, Timer, Skript-Ordner und Hinweise', async ({ page }) => {
  const frame = await open(page, { ok: true, status: 200, body: JSON.stringify(data()) });
  await expect(frame.getByRole('heading', { name: 'Cronjobs', level: 1 })).toBeVisible();
  await expect(frame.getByText('ops@testhost · Europe/Berlin')).toBeVisible();
  await expect(frame.locator('main').getByText('Mo–Fr um 17:00')).toBeVisible();
  await expect(frame.getByText('aktien-screener')).toBeVisible();
  await expect(frame.getByText('Screener-Lauf')).toBeVisible();
  // Befehle werden als Text gezeigt, nie als HTML.
  await expect(frame.locator('main').getByText('./run.sh <b>nicht fett</b>')).toBeVisible();
  await expect(frame.locator('b')).toHaveCount(0);
  await expect(frame.locator('main').getByText('apt-daily.timer')).toBeVisible();
  await expect(frame.getByText('ausgeführt über /etc/crontab:19 · Täglich um 06:25')).toBeVisible();
  await expect(frame.getByText('läuft')).toBeVisible();
  await expect(frame.locator('.stat').nth(2)).toContainText('in 2 Std.');
  const requests = await page.evaluate(() => testHost.requests.filter((r) => r.type === 'service-request').map((r) => r.payload));
  expect(requests[0]).toMatchObject({ method: 'GET', path: '/jobs' });
});

test('Filter und Suche', async ({ page }) => {
  const frame = await open(page, { ok: true, status: 200, body: JSON.stringify(data()) });
  await frame.getByRole('tab', { name: 'systemd-Timer' }).click();
  await expect(frame.locator('main').getByText('apt-daily.timer')).toBeVisible();
  await expect(frame.locator('main').getByText('Mo–Fr um 17:00')).toHaveCount(0);
  await frame.getByRole('tab', { name: 'Alle' }).click();
  await frame.getByRole('searchbox', { name: 'Suchen' }).fill('screener');
  await expect(frame.locator('article.row')).toHaveCount(1);
  await expect(frame.locator('main').getByText('Mo–Fr um 17:00')).toBeVisible();
  await frame.getByRole('searchbox', { name: 'Suchen' }).fill('gibtsnicht');
  await expect(frame.getByText('Keine Treffer.')).toHaveCount(3);
});

test('erklärt fehlende Dienst-Freigabe und lädt erneut', async ({ page }) => {
  const frame = await open(page, { ok: false, code: 'NO_SERVICE', error: 'kein Dienst' });
  await expect(frame.getByRole('heading', { name: 'Hintergrunddienst nicht freigegeben' })).toBeVisible();
  await page.evaluate((body) => { testHost.serviceAnswer = { ok: true, status: 200, body }; }, JSON.stringify(data()));
  await frame.getByRole('button', { name: 'Erneut versuchen' }).click();
  await expect(frame.locator('main').getByText('Mo–Fr um 17:00')).toBeVisible();
});

test('Dienstfehler wird angezeigt', async ({ page }) => {
  const frame = await open(page, { ok: true, status: 500, body: JSON.stringify({ error: 'kaputt' }) });
  await expect(frame.getByText('SERVICE_ERROR: kaputt')).toBeVisible();
});
