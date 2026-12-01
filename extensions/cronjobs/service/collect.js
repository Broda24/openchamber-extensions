// Gathers cron jobs and systemd timers from the machine. Read-only: nothing here
// writes, installs or starts anything. All I/O goes through `deps` so tests can fake it.
import { execFile } from 'node:child_process';
import { readFile, readdir, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  describeSchedule, describeTimerSpec, nextRun, parseCrontab, parseSystemctlShow, usecToIso,
} from './cron.js';

const RUN_PARTS_DIRS = [
  { dir: '/etc/cron.hourly', schedule: '@hourly', label: 'stündlich' },
  { dir: '/etc/cron.daily', schedule: '@daily', label: 'täglich' },
  { dir: '/etc/cron.weekly', schedule: '@weekly', label: 'wöchentlich' },
  { dir: '/etc/cron.monthly', schedule: '@monthly', label: 'monatlich' },
  { dir: '/etc/cron.yearly', schedule: '@yearly', label: 'jährlich' },
];

function run(file, args, options = {}) {
  return new Promise((resolve) => {
    execFile(file, args, { timeout: 8000, maxBuffer: 4 * 1024 * 1024, ...options }, (error, stdout, stderr) => {
      resolve({ code: error ? (typeof error.code === 'number' ? error.code : -1) : 0, stdout: String(stdout ?? ''), stderr: String(stderr ?? ''), error });
    });
  });
}

export function defaultDeps() {
  const uid = typeof process.getuid === 'function' ? process.getuid() : null;
  const userEnv = { ...process.env };
  // The host passes only a minimal environment; `systemctl --user` needs the user bus.
  if (uid !== null && !userEnv.XDG_RUNTIME_DIR) userEnv.XDG_RUNTIME_DIR = `/run/user/${uid}`;
  return {
    run: (file, args, user = false) => run(file, args, user ? { env: userEnv } : {}),
    readFile: (p) => readFile(p, 'utf8'),
    readdir: (p) => readdir(p),
    stat: (p) => stat(p),
    now: () => new Date(),
    userName: () => { try { return os.userInfo().username; } catch { return process.env.USER ?? ''; } },
    hostName: () => os.hostname(),
  };
}

const isMissing = (error) => error && (error.code === 'ENOENT' || error.code === 'ENOTDIR');
const isDenied = (error) => error && (error.code === 'EACCES' || error.code === 'EPERM');

function cronJob(job, origin, now) {
  return {
    kind: 'cron',
    origin,
    source: job.source,
    line: job.line,
    user: job.user,
    schedule: job.schedule,
    description: job.error ? null : describeSchedule(job.schedule),
    next: job.parsed ? nextRun(job.parsed, now)?.toISOString() ?? null : null,
    command: job.command,
    comment: job.comment || null,
    group: job.group ?? null,
    error: job.error,
  };
}

async function readCrontabFile(deps, file, origin, now, out) {
  let text;
  try { text = await deps.readFile(file); } catch (error) {
    if (isMissing(error)) return false;
    out.notes.push({ tone: 'warning', text: `${file} ist nicht lesbar (${error.code ?? error.message}).` });
    return false;
  }
  const parsed = parseCrontab(text, { system: true, source: file });
  for (const job of parsed.jobs) out.jobs.push(cronJob(job, origin, now));
  for (const problem of parsed.problems) out.notes.push({ tone: 'warning', text: `${file}:${problem.line}: ${problem.message}` });
  if (parsed.environment.length) out.environment.push({ source: file, variables: parsed.environment });
  return true;
}

async function collectUserCrontab(deps, out, now) {
  const user = deps.userName();
  const result = await deps.run('crontab', ['-l']);
  if (result.code === 0) {
    const source = `crontab -l (${user})`;
    const parsed = parseCrontab(result.stdout, { system: false, source, defaultUser: user });
    for (const job of parsed.jobs) out.jobs.push(cronJob(job, 'user', now));
    for (const problem of parsed.problems) out.notes.push({ tone: 'warning', text: `${source}:${problem.line}: ${problem.message}` });
    if (parsed.environment.length) out.environment.push({ source, variables: parsed.environment });
    return;
  }
  if (/no crontab for/i.test(result.stderr)) {
    out.notes.push({ tone: 'info', text: `Benutzer ${user} hat keine eigene crontab.` });
    return;
  }
  if (result.error?.code === 'ENOENT') {
    out.notes.push({ tone: 'warning', text: 'Der Befehl crontab ist nicht installiert.' });
    return;
  }
  out.notes.push({ tone: 'warning', text: `crontab -l schlug fehl: ${(result.stderr || result.error?.message || '').trim()}` });
}

async function collectCronD(deps, out, now) {
  let names;
  try { names = await deps.readdir('/etc/cron.d'); } catch (error) {
    if (!isMissing(error)) out.notes.push({ tone: 'warning', text: `/etc/cron.d ist nicht lesbar (${error.code ?? error.message}).` });
    return;
  }
  for (const name of names.sort()) {
    if (name.startsWith('.')) continue;
    // Debian's cron ignores files whose names contain anything but letters, digits, _ and -.
    if (!/^[A-Za-z0-9_-]+$/.test(name)) {
      out.notes.push({ tone: 'info', text: `/etc/cron.d/${name} wird von cron wegen des Dateinamens ignoriert.` });
      continue;
    }
    await readCrontabFile(deps, `/etc/cron.d/${name}`, 'cron.d', now, out);
  }
}

async function collectRunParts(deps, out) {
  for (const entry of RUN_PARTS_DIRS) {
    let names;
    try { names = await deps.readdir(entry.dir); } catch (error) {
      if (!isMissing(error)) out.notes.push({ tone: 'warning', text: `${entry.dir} ist nicht lesbar (${error.code ?? error.message}).` });
      continue;
    }
    const scripts = [];
    for (const name of names.sort()) {
      if (name.startsWith('.')) continue;
      let executable = null;
      try { executable = ((await deps.stat(path.join(entry.dir, name))).mode & 0o111) !== 0; } catch { /* unknown */ }
      scripts.push({ name, executable, ignored: !/^[A-Za-z0-9_-]+$/.test(name) });
    }
    out.scriptDirs.push({ dir: entry.dir, schedule: entry.schedule, label: entry.label, scripts });
  }
}

async function collectTimers(deps, out, user) {
  const scopeArgs = user ? ['--user'] : [];
  const list = await deps.run('systemctl', [...scopeArgs, 'list-timers', '--all', '--output=json', '--no-pager'], user);
  if (list.code !== 0) {
    if (list.error?.code === 'ENOENT') {
      if (!user) out.notes.push({ tone: 'info', text: 'systemctl ist nicht verfügbar; systemd-Timer werden nicht angezeigt.' });
      return;
    }
    out.notes.push({ tone: user ? 'info' : 'warning', text: `${user ? 'Benutzer-' : ''}systemd-Timer nicht lesbar: ${(list.stderr || list.error?.message || '').trim().split('\n')[0]}` });
    return;
  }
  let rows;
  try { rows = JSON.parse(list.stdout || '[]'); } catch {
    out.notes.push({ tone: 'warning', text: 'Ausgabe von systemctl list-timers war kein JSON.' });
    return;
  }
  if (!Array.isArray(rows) || !rows.length) return;
  const ids = rows.map((r) => r.unit).filter((u) => typeof u === 'string' && u.endsWith('.timer'));
  const details = new Map();
  if (ids.length) {
    const show = await deps.run('systemctl', [...scopeArgs, 'show', ...ids, '-p', 'Id,Description,Unit,TimersCalendar,TimersMonotonic,Persistent,ActiveState,UnitFileState', '--no-pager'], user);
    if (show.code === 0) for (const unit of parseSystemctlShow(show.stdout)) details.set(unit.Id, unit);
  }
  for (const row of rows) {
    const detail = details.get(row.unit) ?? { specs: [] };
    out.timers.push({
      kind: 'timer',
      scope: user ? 'user' : 'system',
      unit: row.unit,
      activates: row.activates ?? detail.Unit ?? null,
      description: detail.Description ?? null,
      schedules: detail.specs.map(describeTimerSpec),
      next: usecToIso(row.next),
      last: usecToIso(row.last),
      persistent: detail.Persistent === 'yes',
      active: detail.ActiveState ?? null,
      enabled: detail.UnitFileState ?? null,
    });
  }
}

async function collectCronService(deps) {
  for (const name of ['cron', 'crond', 'cronie']) {
    const result = await deps.run('systemctl', ['is-active', `${name}.service`]);
    const state = result.stdout.trim();
    if (result.error?.code === 'ENOENT') return { name: null, state: 'unbekannt' };
    if (state && state !== 'inactive' && state !== 'unknown') return { name, state };
    if (state === 'inactive') {
      const exists = await deps.run('systemctl', ['cat', `${name}.service`]);
      if (exists.code === 0) return { name, state };
    }
  }
  return { name: null, state: 'nicht gefunden' };
}

export async function collect(deps = defaultDeps()) {
  const now = deps.now();
  const out = { jobs: [], scriptDirs: [], timers: [], environment: [], notes: [] };
  await collectUserCrontab(deps, out, now);
  await readCrontabFile(deps, '/etc/crontab', 'system', now, out);
  await collectCronD(deps, out, now);
  const hasAnacron = await deps.stat('/etc/anacrontab').then(() => true, () => false);
  if (hasAnacron) out.notes.push({ tone: 'info', text: '/etc/anacrontab ist vorhanden: cron.daily/weekly/monthly laufen über anacron.' });
  await collectRunParts(deps, out);
  await collectTimers(deps, out, false);
  await collectTimers(deps, out, true);
  const cronService = await collectCronService(deps);

  // Other users' crontabs (including root's) live in a spool only root can read.
  try { await deps.readdir('/var/spool/cron/crontabs'); } catch (error) {
    if (isDenied(error)) out.notes.push({ tone: 'info', text: 'Crontabs anderer Benutzer (auch root) liegen in /var/spool/cron/crontabs und sind ohne root-Rechte nicht lesbar.' });
  }

  // Tell which crontab line actually runs each run-parts folder (if any).
  for (const dir of out.scriptDirs) {
    const runner = out.jobs.find((job) => new RegExp(`run-parts\\b[^;|&]*${dir.dir.replace(/\./g, '\\.')}(?![\\w.-])`).test(job.command));
    dir.via = runner ? { source: runner.source, line: runner.line, schedule: runner.schedule, description: runner.description, next: runner.next } : null;
  }

  const byNext = (a, b) => (a.next ?? '9999').localeCompare(b.next ?? '9999');
  out.jobs.sort(byNext);
  out.timers.sort(byNext);
  return {
    generatedAt: now.toISOString(),
    host: deps.hostName(),
    user: deps.userName(),
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    cronService,
    ...out,
  };
}
