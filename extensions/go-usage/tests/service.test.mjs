import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import net from 'node:net';

const token = 'test-token-123';

const freePort = () => new Promise((resolve, reject) => {
  const server = net.createServer();
  server.once('error', reject);
  server.listen(0, '127.0.0.1', () => {
    const port = server.address().port;
    server.close(() => resolve(port));
  });
});

const waitForHealth = async (url, headers) => {
  const deadline = Date.now() + 8_000;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url, { headers });
      if (response.ok) return;
    } catch { /* service is still starting */ }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error('Der Dienst wurde nicht rechtzeitig bereit.');
};

const stop = (child) => new Promise((resolve) => {
  if (child.exitCode !== null || child.signalCode !== null) { resolve(); return; }
  child.once('exit', resolve);
  child.kill('SIGTERM');
  setTimeout(() => child.kill('SIGKILL'), 2_000).unref();
});

test('Dienst: liest Usage, cached und schreibt den Verlauf', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'go-usage-service-'));
  const fake = join(dir, 'fake-opencode');
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const headers = { Authorization: `Bearer ${token}` };
  let child;
  let stderr = '';

  try {
    await writeFile(fake, `#!/usr/bin/env node
const now = Date.now();
const payload = {
  data: {
    workspace: { id: 'wrk_test', name: 'Test', usageURL: 'https://opencode.ai/console/wrk_test/activity/overview' },
    go: {
      rolling: { status: 'ok', percent: 3, limited: false, resetsAt: now + 60 * 60 * 1000 },
      weekly: { status: 'ok', percent: 11, limited: false, resetsAt: now + 5 * 86400000 },
      monthly: { status: 'ok', percent: 9, limited: false, resetsAt: now + 30 * 86400000 }
    }
  }
};
process.stdout.write(JSON.stringify(payload));
`, 'utf8');
    await chmod(fake, 0o755);

    child = spawn(process.execPath, [new URL('../service/main.js', import.meta.url).pathname], {
      env: {
        ...process.env,
        OPENCHAMBER_SERVICE_PORT: String(port),
        OPENCHAMBER_SERVICE_TOKEN: token,
        OPENCHAMBER_SERVICE_DATA_DIR: dir,
        OPENCODE_BINARY: fake,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    child.stderr.on('data', (chunk) => { stderr += chunk; });

    await waitForHealth(`${base}/health`, headers);

    const unauthorized = await fetch(`${base}/usage`);
    assert.equal(unauthorized.status, 401);

    const first = await fetch(`${base}/usage`, { headers });
    assert.equal(first.status, 200, stderr);
    const data = await first.json();
    assert.equal(data.forecast.usedPercent, 9);
    assert.equal(data.forecast.status, 'over');
    assert.equal(data.windows.monthly.percent, 9);
    assert.equal(data.windows.weekly.percent, 11);
    assert.equal(data.workspace.name, 'Test');
    assert.equal(data.history.length, 1);
    assert.ok(Array.isArray(data.notes) && data.notes.length >= 2);

    const cached = await fetch(`${base}/usage`, { headers });
    const cachedData = await cached.json();
    assert.equal(cachedData.generatedAt, data.generatedAt, 'innerhalb des Cache-Fensters wird nicht neu gelesen');

    const refreshed = await fetch(`${base}/usage/refresh`, { headers });
    assert.equal(refreshed.status, 200, stderr);
    const refreshedData = await refreshed.json();
    assert.ok(refreshedData.generatedAt >= data.generatedAt);

    const wrongMethod = await fetch(`${base}/usage`, { method: 'POST', headers });
    assert.equal(wrongMethod.status, 405);
  } finally {
    if (child) await stop(child);
    await rm(dir, { recursive: true, force: true });
  }
});
