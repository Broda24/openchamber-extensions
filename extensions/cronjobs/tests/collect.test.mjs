import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { collect } from '../service/collect.js';

process.env.TZ = 'Europe/Berlin';

const fsError = (code) => Object.assign(new Error(code), { code });

function fakeDeps({ files = {}, dirs = {}, commands = {} } = {}) {
  return {
    now: () => new Date('2026-12-01T19:10:00Z'),
    userName: () => 'ops',
    hostName: () => 'testhost',
    readFile: async (p) => { if (p in files) { if (files[p] instanceof Error) throw files[p]; return files[p]; } throw fsError('ENOENT'); },
    readdir: async (p) => { if (p in dirs) { if (dirs[p] instanceof Error) throw dirs[p]; return [...dirs[p]]; } throw fsError('ENOENT'); },
    stat: async (p) => { if (p === '/etc/anacrontab' && !('/etc/anacrontab' in files)) throw fsError('ENOENT'); return { mode: p.endsWith('noexec') ? 0o644 : 0o755 }; },
    run: async (file, args, user) => {
      const key = [file, ...args].join(' ');
      for (const [pattern, result] of Object.entries(commands)) {
        if (key.startsWith(pattern) && (!!user === pattern.includes('--user'))) return { code: 0, stdout: '', stderr: '', ...result };
      }
      return { code: 1, stdout: '', stderr: `unbekannt: ${key}` };
    },
  };
}

test('sammelt Benutzer-crontab, /etc/crontab, cron.d, run-parts und Timer', async () => {
  const deps = fakeDeps({
    files: {
      '/etc/crontab': 'SHELL=/bin/sh\n25 6 * * * root cd / && run-parts --report /etc/cron.daily\n',
      '/etc/cron.d/e2scrub_all': '16 3 * * * root /sbin/e2scrub_all\n',
    },
    dirs: {
      '/etc/cron.d': ['e2scrub_all', 'alt.dpkg-old', '.placeholder'],
      '/etc/cron.daily': ['logrotate', 'noexec', '.placeholder'],
      '/var/spool/cron/crontabs': fsError('EACCES'),
    },
    commands: {
      'crontab -l': { stdout: '# BEGIN screener\n0 17 * * 1-5 run.sh\n# END screener\n' },
      'systemctl list-timers': { stdout: JSON.stringify([{ next: 1796166000000000, last: 0, unit: 'a.timer', activates: 'a.service' }]) },
      'systemctl show a.timer': { stdout: 'Id=a.timer\nDescription=A\nTimersCalendar={ OnCalendar=daily ; next_elapse=x }\nActiveState=active\nUnitFileState=enabled\n' },
      'systemctl --user list-timers': { stdout: '[]' },
      'systemctl is-active cron.service': { stdout: 'active\n' },
    },
  });
  const data = await collect(deps);
  assert.equal(data.host, 'testhost');
  assert.deepEqual(data.cronService, { name: 'cron', state: 'active' });
  assert.deepEqual(data.jobs.map((j) => [j.origin, j.schedule]), [
    ['cron.d', '16 3 * * *'], ['system', '25 6 * * *'], ['user', '0 17 * * 1-5'],
  ], 'nach nächstem Lauf sortiert');
  const own = data.jobs.find((j) => j.origin === 'user');
  assert.equal(own.group, 'screener');
  assert.equal(own.user, 'ops');
  assert.equal(own.description, 'Mo–Fr um 17:00');
  assert.equal(own.next, '2026-12-02T16:00:00.000Z');
  const daily = data.scriptDirs.find((d) => d.dir === '/etc/cron.daily');
  assert.deepEqual(daily.scripts, [{ name: 'logrotate', executable: true, ignored: false }, { name: 'noexec', executable: false, ignored: false }]);
  assert.equal(daily.via.schedule, '25 6 * * *');
  assert.equal(data.timers.length, 1);
  assert.deepEqual(data.timers[0].schedules, ['OnCalendar=daily']);
  assert.equal(data.timers[0].last, null);
  assert.ok(data.notes.some((n) => n.text.includes('alt.dpkg-old')));
  assert.ok(data.notes.some((n) => n.text.includes('anderer Benutzer')));
  assert.deepEqual(data.environment[0].variables, [{ name: 'SHELL', value: '/bin/sh' }]);
});

test('fehlende crontab und fehlendes systemctl sind Hinweise, keine Fehler', async () => {
  const deps = fakeDeps({ commands: { 'crontab -l': { code: 1, stderr: 'no crontab for ops\n' } } });
  const enoent = Object.assign(new Error('spawn systemctl ENOENT'), { code: 'ENOENT' });
  const run = deps.run;
  deps.run = async (file, args, user) => (file === 'systemctl' ? { code: -1, stdout: '', stderr: '', error: enoent } : run(file, args, user));
  const data = await collect(deps);
  assert.equal(data.jobs.length, 0);
  assert.equal(data.timers.length, 0);
  assert.ok(data.notes.some((n) => n.text.includes('keine eigene crontab')));
  assert.ok(data.notes.some((n) => n.text.includes('systemctl ist nicht verfügbar')));
});

async function freePort() {
  return new Promise((resolve) => {
    const s = createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); });
  });
}

test('Dienst: Token-Pflicht, /health, /jobs, nur GET', async (t) => {
  const port = await freePort();
  const token = 'test-token';
  const child = spawn(process.execPath, [new URL('../service/main.js', import.meta.url).pathname], {
    env: { PATH: process.env.PATH, HOME: process.env.HOME, OPENCHAMBER_SERVICE_PORT: String(port), OPENCHAMBER_SERVICE_TOKEN: token },
    stdio: 'ignore',
  });
  t.after(() => child.kill('SIGTERM'));
  const url = `http://127.0.0.1:${port}`;
  const auth = { Authorization: `Bearer ${token}` };
  let health;
  for (let i = 0; i < 50; i++) {
    try { health = await fetch(`${url}/health`, { headers: auth }); break; } catch { await new Promise((r) => setTimeout(r, 100)); }
  }
  assert.equal(health?.status, 200);
  assert.equal((await fetch(`${url}/health`)).status, 401);
  assert.equal((await fetch(`${url}/health`, { headers: { Authorization: 'Bearer falsch' } })).status, 401);
  assert.equal((await fetch(`${url}/jobs`, { method: 'POST', headers: auth })).status, 405);
  assert.equal((await fetch(`${url}/nix`, { headers: auth })).status, 404);
  const jobs = await fetch(`${url}/jobs`, { headers: auth });
  assert.equal(jobs.status, 200);
  const data = await jobs.json();
  for (const key of ['jobs', 'timers', 'scriptDirs', 'notes', 'environment']) assert.ok(Array.isArray(data[key]), key);
  assert.equal(typeof data.timeZone, 'string');
});
