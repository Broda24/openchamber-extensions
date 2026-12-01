// Loopback service started by OpenChamber. It only answers GET requests and never
// changes a crontab or a timer.
import http from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import { collect } from './collect.js';

const port = Number(process.env.OPENCHAMBER_SERVICE_PORT);
const token = process.env.OPENCHAMBER_SERVICE_TOKEN ?? '';
if (!port || !token) {
  console.error('OPENCHAMBER_SERVICE_PORT und OPENCHAMBER_SERVICE_TOKEN werden benötigt.');
  process.exit(1);
}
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
  const url = new URL(req.url ?? '/', 'http://127.0.0.1');
  if (req.method !== 'GET') { json(res, 405, { error: 'method-not-allowed' }); return; }
  if (url.pathname === '/health') { json(res, 200, { ok: true }); return; }
  if (url.pathname === '/jobs') {
    collect().then(
      (data) => json(res, 200, data),
      (error) => json(res, 500, { error: error instanceof Error ? error.message : String(error) }),
    );
    return;
  }
  json(res, 404, { error: 'not-found' });
});

server.listen(port, '127.0.0.1');
const stop = () => server.close(() => process.exit(0));
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
