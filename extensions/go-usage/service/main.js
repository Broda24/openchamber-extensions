// Loopback service started by OpenChamber. It only reads the local OpenCode Go
// allowance and keeps a small history for the chart. It never changes anything.
import http from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import { join } from 'node:path';
import { computeForecast } from './forecast.js';
import { createHistoryStore } from './history.js';
import { readUsage } from './usage.js';

const port = Number(process.env.OPENCHAMBER_SERVICE_PORT);
const token = process.env.OPENCHAMBER_SERVICE_TOKEN ?? '';
const dataDir = process.env.OPENCHAMBER_SERVICE_DATA_DIR ?? '';
if (!port || !token) {
  console.error('OPENCHAMBER_SERVICE_PORT und OPENCHAMBER_SERVICE_TOKEN werden benötigt.');
  process.exit(1);
}

const store = createHistoryStore(join(dataDir || '.', 'history.json'));
const CACHE_MS = 60_000;
const NOTES = [
  'Die Prozentwerte sind ganzzahlig; die Prognose kann um 1–2 Tage schwanken.',
  'Der Periodenstart wird aus dem Reset abgeleitet (ein Kalendermonat zurück).',
  'Der Verlauf beginnt mit der Installation dieser Erweiterung.',
];

let cache = null;
let inflight = null;

const read = async (now) => {
  const usage = await readUsage();
  const history = await store.add(usage.windows.monthly.resetsAt, usage.windows.monthly.percent, now);
  return {
    generatedAt: new Date(now).toISOString(),
    source: 'opencode api get /api/experimental/usage/limits',
    workspace: usage.workspace,
    windows: usage.windows,
    forecast: computeForecast({ monthly: usage.windows.monthly, now }),
    history,
    notes: NOTES,
  };
};

const getData = async (force = false) => {
  const now = Date.now();
  if (!force && cache && now - cache.at < CACHE_MS) return cache.value;
  if (inflight) return inflight;
  inflight = read(now).finally(() => { inflight = null; });
  const value = await inflight;
  cache = { at: now, value };
  return value;
};

const expected = Buffer.from(`Bearer ${token}`);
const authorized = (header) => {
  const given = Buffer.from(String(header ?? ''));
  return given.length === expected.length && timingSafeEqual(given, expected);
};

const json = (res, status, body) => {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
};

const server = http.createServer((req, res) => {
  if (!authorized(req.headers.authorization)) { json(res, 401, { error: 'unauthorized' }); return; }
  if (req.method !== 'GET') { json(res, 405, { error: 'method-not-allowed' }); return; }

  const url = new URL(req.url ?? '/', 'http://127.0.0.1');
  if (url.pathname === '/health') { json(res, 200, { ok: true }); return; }
  if (url.pathname === '/usage' || url.pathname === '/usage/refresh') {
    getData(url.pathname === '/usage/refresh').then(
      (data) => json(res, 200, data),
      (error) => {
        console.error('[go-usage]', error);
        json(res, 502, { error: error instanceof Error ? error.message : 'Usage konnte nicht gelesen werden.' });
      },
    );
    return;
  }
  json(res, 404, { error: 'not-found' });
});

server.listen(port, '127.0.0.1');
const stop = () => server.close(() => process.exit(0));
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
