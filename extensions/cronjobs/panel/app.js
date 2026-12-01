// Panel source. Built into panel/main.js (IIFE) with esbuild; edit this file, not main.js.
import { connectHost } from '@openchamber/sdk';
import { applyHostReady } from '@openchamber/sdk/ui';

const REFRESH_MS = 60_000;
const FILTERS = [
  { id: 'all', label: 'Alle' },
  { id: 'cron', label: 'Cronjobs' },
  { id: 'timer', label: 'systemd-Timer' },
  { id: 'scripts', label: 'Skript-Ordner' },
];
const ORIGIN_LABEL = { user: 'Eigene crontab', system: '/etc/crontab', 'cron.d': '/etc/cron.d' };

const state = { data: null, error: null, loading: false, filter: 'all', query: '', loadedAt: null };
let app;

// ---------- kleine DOM-Helfer (nur textContent, nie innerHTML mit Daten) ----------
function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = String(text);
  return node;
}
function add(parent, ...children) {
  for (const child of children) if (child) parent.append(child);
  return parent;
}
const badge = (text, tone = 'neutral') => { const b = el('span', 'badge', text); b.dataset.tone = tone; return b; };

// ---------- Zeitformatierung in der Zeitzone des Servers ----------
function formatDate(iso, timeZone) {
  if (!iso) return '—';
  return new Intl.DateTimeFormat('de-DE', { timeZone, weekday: 'short', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })
    .format(new Date(iso));
}
export function relative(iso, now = Date.now()) {
  if (!iso) return '';
  const diff = new Date(iso).getTime() - now;
  const abs = Math.abs(diff);
  const minutes = Math.round(abs / 60_000);
  let text;
  if (abs < 45_000) text = diff >= 0 ? 'gleich' : 'gerade eben';
  else if (minutes < 60) text = `${minutes} Min.`;
  else if (minutes < 48 * 60) { const h = Math.floor(minutes / 60); const m = minutes % 60; text = m ? `${h} Std. ${m} Min.` : `${h} Std.`; }
  else text = `${Math.round(minutes / 1440)} Tagen`;
  if (abs < 45_000) return text;
  return diff >= 0 ? `in ${text}` : `vor ${text}`;
}

// ---------- Filter ----------
function matches(query, ...values) {
  if (!query) return true;
  const q = query.toLowerCase();
  return values.some((v) => v && String(v).toLowerCase().includes(q));
}
export function visibleItems(data, filter, query) {
  const jobs = filter === 'all' || filter === 'cron'
    ? data.jobs.filter((j) => matches(query, j.command, j.schedule, j.description, j.source, j.user, j.comment, j.group)) : [];
  const timers = filter === 'all' || filter === 'timer'
    ? data.timers.filter((t) => matches(query, t.unit, t.activates, t.description, ...t.schedules)) : [];
  const scriptDirs = filter === 'all' || filter === 'scripts'
    ? data.scriptDirs.map((d) => ({ ...d, scripts: matches(query, d.dir, d.label) ? d.scripts : d.scripts.filter((s) => matches(query, s.name)) }))
      .filter((d) => d.scripts.length) : [];
  return { jobs, timers, scriptDirs };
}

// ---------- Laden ----------
async function load(host) {
  if (state.loading) return;
  state.loading = true;
  render(host);
  try {
    const result = await host.serviceRequest({ method: 'GET', path: '/jobs' });
    if (result.status !== 200) {
      let message = `HTTP ${result.status}`;
      try { message = JSON.parse(result.body).error ?? message; } catch { /* keep status */ }
      throw Object.assign(new Error(message), { code: 'SERVICE_ERROR' });
    }
    state.data = JSON.parse(result.body);
    state.error = null;
    state.loadedAt = Date.now();
  } catch (error) {
    state.error = { code: error?.code ?? 'ERROR', message: error instanceof Error ? error.message : String(error) };
  } finally {
    state.loading = false;
    render(host);
  }
}

function errorView(host) {
  const box = el('section', 'empty');
  const { code, message } = state.error;
  if (code === 'NO_SERVICE') {
    add(box, el('h2', '', 'Hintergrunddienst nicht freigegeben'),
      el('p', '', 'Die Erweiterung liest Cronjobs über einen kleinen lokalen Dienst. Gib ihn unter Einstellungen → Erweiterungen → Cronjobs frei und lade danach neu.'));
  } else if (code === 'DISABLED') {
    add(box, el('h2', '', 'Erweiterung pausiert'), el('p', '', 'Die Erweiterung ist in Einstellungen → Erweiterungen pausiert.'));
  } else {
    add(box, el('h2', '', 'Cronjobs konnten nicht geladen werden'), el('p', 'mono', `${code}: ${message}`));
  }
  const retry = el('button', 'btn primary', 'Erneut versuchen');
  retry.addEventListener('click', () => load(host));
  return add(box, retry);
}

// ---------- Darstellung ----------
function nextCell(iso, tz) {
  const cell = el('div', 'when');
  if (!iso) return add(cell, el('span', 'muted', '—'));
  return add(cell, el('span', 'when-rel', relative(iso)), el('span', 'when-abs', formatDate(iso, tz)));
}

function jobRow(job, tz) {
  const row = el('article', 'row');
  row.dataset.kind = 'cron';
  const main = el('div', 'row-main');
  const head = el('div', 'row-head');
  add(head, el('span', 'title', job.description ?? job.schedule), el('code', 'expr', job.schedule));
  if (job.error) head.append(badge('Ungültig', 'error'));
  const command = el('code', 'command', job.command);
  command.title = job.command;
  const meta = el('div', 'meta');
  add(meta, badge(ORIGIN_LABEL[job.origin] ?? job.origin, job.origin === 'user' ? 'primary' : 'neutral'));
  if (job.group) meta.append(badge(job.group, 'info'));
  add(meta, el('span', '', `als ${job.user || '?'}`), el('span', 'muted', `${job.source}:${job.line}`));
  add(main, head, command);
  if (job.comment) main.append(el('p', 'comment', job.comment));
  if (job.error) main.append(el('p', 'error-text', job.error));
  main.append(meta);
  return add(row, main, nextCell(job.next, tz));
}

function timerRow(timer, tz) {
  const row = el('article', 'row');
  row.dataset.kind = 'timer';
  const main = el('div', 'row-main');
  const head = el('div', 'row-head');
  add(head, el('span', 'title', timer.unit));
  if (timer.scope === 'user') head.append(badge('Benutzer', 'primary'));
  if (timer.active && timer.active !== 'active') head.append(badge(timer.active, 'warning'));
  if (timer.enabled && timer.enabled !== 'enabled' && timer.enabled !== 'static') head.append(badge(timer.enabled, 'neutral'));
  main.append(head);
  if (timer.description) main.append(el('p', 'desc', timer.description));
  for (const spec of timer.schedules) main.append(el('code', 'command', spec));
  const meta = el('div', 'meta');
  if (timer.activates) meta.append(el('span', '', `startet ${timer.activates}`));
  meta.append(el('span', 'muted', `zuletzt: ${timer.last ? `${formatDate(timer.last, tz)} (${relative(timer.last)})` : 'nie'}`));
  if (timer.persistent) meta.append(badge('Persistent', 'neutral'));
  main.append(meta);
  return add(row, main, nextCell(timer.next, tz));
}

function scriptDirCard(dir, tz) {
  const card = el('article', 'row');
  card.dataset.kind = 'scripts';
  const main = el('div', 'row-main');
  const head = el('div', 'row-head');
  add(head, el('span', 'title', dir.dir), badge(dir.label, 'neutral'));
  main.append(head);
  const list = el('div', 'scripts');
  for (const script of dir.scripts) {
    const chip = el('code', 'script', script.name);
    if (script.executable === false || script.ignored) {
      chip.dataset.off = 'true';
      chip.title = script.ignored ? 'Wird wegen des Dateinamens von run-parts ignoriert' : 'Nicht ausführbar – wird übersprungen';
    }
    list.append(chip);
  }
  main.append(list);
  main.append(el('div', 'meta muted', dir.via
    ? `ausgeführt über ${dir.via.source}:${dir.via.line} · ${dir.via.description ?? dir.via.schedule}`
    : 'Kein crontab-Eintrag gefunden, der diesen Ordner ausführt.'));
  return add(card, main, nextCell(dir.via?.next ?? null, tz));
}

function section(title, count, children, emptyText) {
  const box = el('section', 'section');
  const head = el('h2', 'section-title');
  add(head, el('span', '', title), el('span', 'count', count));
  box.append(head);
  if (!children.length) box.append(el('p', 'muted empty-line', emptyText));
  for (const child of children) box.append(child);
  return box;
}

function stat(label, value, sub) {
  const box = el('div', 'stat');
  add(box, el('span', 'stat-label', label), el('span', 'stat-value', value));
  if (sub) box.append(el('span', 'stat-sub', sub));
  return box;
}

function summary(data) {
  // Timers that fire every few seconds would always win here, so only cron jobs count.
  const upcoming = data.jobs.map((j) => ({ next: j.next, name: `${j.description ?? j.schedule} · ${j.command}` }))
    .filter((x) => x.next && new Date(x.next).getTime() > Date.now()).sort((a, b) => a.next.localeCompare(b.next));
  const first = upcoming[0];
  const own = data.jobs.filter((j) => j.origin === 'user').length;
  const service = data.cronService;
  const wrap = el('div', 'stats');
  add(wrap,
    stat('Cronjobs', data.jobs.length, `${own} eigene, ${data.jobs.length - own} System`),
    stat('systemd-Timer', data.timers.length, `${data.timers.filter((t) => t.scope === 'user').length} Benutzer-Timer`),
    stat('Nächster Cronjob', first ? relative(first.next) : '—', first ? first.name : ''),
    stat('cron-Dienst', service?.state === 'active' ? 'läuft' : (service?.state ?? '?'), service?.name ? `${service.name}.service` : ''),
  );
  wrap.lastChild.dataset.tone = service?.state === 'active' ? 'success' : 'warning';
  return wrap;
}

function toolbar(host) {
  const bar = el('div', 'toolbar');
  const tabs = el('div', 'segmented');
  tabs.setAttribute('role', 'tablist');
  for (const f of FILTERS) {
    const b = el('button', '', f.label);
    b.type = 'button';
    b.setAttribute('role', 'tab');
    b.setAttribute('aria-selected', String(state.filter === f.id));
    b.addEventListener('click', () => { state.filter = f.id; render(host); });
    tabs.append(b);
  }
  const search = el('input', 'search');
  search.type = 'search';
  search.placeholder = 'Befehl, Zeitplan, Datei …';
  search.setAttribute('aria-label', 'Suchen');
  search.value = state.query;
  search.addEventListener('input', () => {
    state.query = search.value;
    renderBody(host);
  });
  return add(bar, tabs, search);
}

function topbar(host) {
  const bar = el('header', 'topbar');
  const brand = el('div', 'brand');
  const sub = state.data ? `${state.data.user}@${state.data.host} · ${state.data.timeZone}` : 'Geplante Aufgaben dieses Systems';
  add(brand, el('h1', '', 'Cronjobs'), el('span', 'sub', sub));
  const actions = el('div', 'actions');
  if (state.loadedAt) actions.append(el('span', 'muted small', `Stand ${new Date(state.loadedAt).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit', second: '2-digit' })}`));
  const refresh = el('button', 'btn', state.loading ? 'Lädt …' : 'Aktualisieren');
  refresh.type = 'button';
  refresh.disabled = state.loading;
  refresh.addEventListener('click', () => load(host));
  actions.append(refresh);
  return add(bar, brand, actions);
}

function renderBody(host) {
  const body = app.querySelector('.content');
  if (!body) return;
  body.replaceChildren();
  const data = state.data;
  const tz = data.timeZone;
  const { jobs, timers, scriptDirs } = visibleItems(data, state.filter, state.query.trim());
  const searching = state.query.trim() !== '';
  if (state.filter === 'all' || state.filter === 'cron') {
    body.append(section('Cronjobs', jobs.length, jobs.map((j) => jobRow(j, tz)), searching ? 'Keine Treffer.' : 'Keine Cronjobs gefunden.'));
  }
  if (state.filter === 'all' || state.filter === 'timer') {
    body.append(section('systemd-Timer', timers.length, timers.map((t) => timerRow(t, tz)), searching ? 'Keine Treffer.' : 'Keine Timer gefunden.'));
  }
  if (state.filter === 'all' || state.filter === 'scripts') {
    body.append(section('Skript-Ordner (run-parts)', scriptDirs.reduce((n, d) => n + d.scripts.length, 0), scriptDirs.map((d) => scriptDirCard(d, tz)),
      searching ? 'Keine Treffer.' : 'Keine Skripte in /etc/cron.hourly … /etc/cron.yearly.'));
  }
  if (state.filter === 'all' && !searching && (data.notes.length || data.environment.length)) {
    const notes = el('section', 'section');
    notes.append(el('h2', 'section-title', 'Hinweise'));
    for (const note of data.notes) { const p = el('p', 'note', note.text); p.dataset.tone = note.tone; notes.append(p); }
    for (const env of data.environment) {
      const details = el('details', 'env');
      details.append(el('summary', '', `Umgebungsvariablen in ${env.source} (${env.variables.length})`));
      for (const v of env.variables) details.append(el('code', 'command', `${v.name}=${v.value}`));
      notes.append(details);
    }
    body.append(notes);
  }
}

function render(host) {
  const shell = el('div', 'shell');
  shell.append(topbar(host));
  if (state.error && !state.data) {
    shell.append(errorView(host));
  } else if (!state.data) {
    shell.append(add(el('div', 'empty'), el('span', 'spinner'), el('p', 'muted', 'Cronjobs werden gelesen …')));
  } else {
    if (state.error) {
      const warn = el('p', 'note banner', `Aktualisierung fehlgeschlagen (${state.error.code}): ${state.error.message}. Angezeigt wird der letzte Stand.`);
      warn.dataset.tone = 'warning';
      shell.append(warn);
    }
    const focused = document.activeElement?.classList?.contains('search');
    add(shell, summary(state.data), toolbar(host), el('main', 'content'));
    app.replaceChildren(shell);
    renderBody(host);
    if (focused) { const s = app.querySelector('.search'); s.focus(); s.setSelectionRange(s.value.length, s.value.length); }
    return;
  }
  app.replaceChildren(shell);
}

// ---------- Start ----------
if (typeof document !== 'undefined' && document.getElementById('app')) {
  app = document.getElementById('app');
  const host = connectHost();
  let started = false;
  host.onReady((context) => {
    applyHostReady(context, document.documentElement);
    if (started) return;
    started = true;
    load(host);
    setInterval(() => { if (document.visibilityState === 'visible') load(host); }, REFRESH_MS);
  });
}
