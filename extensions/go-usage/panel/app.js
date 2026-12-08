// Panel source. Built into panel/main.js (IIFE) with esbuild; edit this file, not main.js.
import { connectHost } from '@openchamber/sdk';
import { applyHostReady } from '@openchamber/sdk/ui';

const REFRESH_MS = 5 * 60 * 1000;
const SVG_NS = 'http://www.w3.org/2000/svg';
const WINDOWS = [
  { key: 'rolling', title: '5 Stunden', cap: 20, hint: 'Limit = 20 % des Monatsvolumens' },
  { key: 'weekly', title: 'Woche', cap: 50, hint: 'Limit = 50 % des Monatsvolumens' },
  { key: 'monthly', title: 'Monat', cap: 100, hint: 'Gesamtes Monatsvolumen' },
];

const state = { data: null, error: null, loading: false, loadedAt: null };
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
function strong(text) {
  return el('strong', '', text);
}
function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

// ---------- Formatierung ----------
const dateFmt = new Intl.DateTimeFormat('de-DE', { day: '2-digit', month: '2-digit', year: 'numeric' });
const dateTimeFmt = new Intl.DateTimeFormat('de-DE', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
const shortDateFmt = new Intl.DateTimeFormat('de-DE', { day: '2-digit', month: '2-digit' });

const pct = (value, digits = 1) => (Number.isFinite(value)
  ? `${value.toLocaleString('de-DE', { maximumFractionDigits: digits, minimumFractionDigits: 0 })} %`
  : '—');
const perDay = (value) => (Number.isFinite(value)
  ? `${value.toLocaleString('de-DE', { maximumFractionDigits: 2, minimumFractionDigits: 0 })} %/Tag`
  : '—');
const daysText = (value, digits = 1) => {
  if (!Number.isFinite(value)) return '—';
  const text = value.toLocaleString('de-DE', { maximumFractionDigits: digits, minimumFractionDigits: 0 });
  return `${text} ${Math.abs(value) === 1 ? 'Tag' : 'Tage'}`;
};
const dateText = (iso) => (iso ? dateFmt.format(new Date(iso)) : '—');
const dateTimeText = (iso) => (iso ? dateTimeFmt.format(new Date(iso)) : '—');
const shortDate = (value) => shortDateFmt.format(new Date(value));

function relative(iso, now = Date.now()) {
  if (!iso) return '';
  const diff = new Date(iso).getTime() - now;
  const abs = Math.abs(diff);
  const minutes = Math.round(abs / 60_000);
  let text;
  if (minutes < 1) text = 'jetzt';
  else if (minutes < 60) text = `${minutes} Min.`;
  else if (minutes < 48 * 60) {
    const h = Math.floor(minutes / 60);
    const m = minutes % 60;
    text = m ? `${h} Std. ${m} Min.` : `${h} Std.`;
  } else {
    const d = Math.round(minutes / 1440);
    text = `${d} ${d === 1 ? 'Tag' : 'Tagen'}`;
  }
  if (minutes < 1 && diff < 0) return 'gerade eben';
  return diff >= 0 ? `in ${text}` : `vor ${text}`;
}

const STATUS = {
  over: { label: 'Über Plan', tone: 'warning' },
  under: { label: 'Im Plan', tone: 'success' },
  on: { label: 'Im Plan', tone: 'success' },
  idle: { label: 'Kein Verbrauch', tone: 'info' },
  empty: { label: 'Limit erreicht', tone: 'error' },
  unknown: { label: 'Keine Prognose', tone: 'neutral' },
};

const badge = (text, tone = 'neutral') => {
  const node = el('span', 'badge', text);
  node.dataset.tone = tone;
  return node;
};

// ---------- Laden ----------
async function load(host, force = false) {
  if (state.loading) return;
  state.loading = true;
  render(host);
  try {
    const result = await host.serviceRequest({ method: 'GET', path: force ? '/usage/refresh' : '/usage' });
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

// ---------- Fehlerzustände ----------
function errorView(host) {
  const box = el('section', 'empty');
  const { code, message } = state.error;
  if (code === 'NO_SERVICE') {
    add(box,
      el('h2', '', 'Hintergrunddienst nicht freigegeben'),
      el('p', '', 'Die Erweiterung liest das Kontingent über einen kleinen lokalen Dienst. Gib ihn unter Einstellungen → Erweiterungen → OpenCode Go frei und lade danach neu.'));
  } else if (code === 'DISABLED') {
    add(box, el('h2', '', 'Erweiterung pausiert'), el('p', '', 'Die Erweiterung ist in Einstellungen → Erweiterungen pausiert.'));
  } else {
    add(box, el('h2', '', 'Kontingent konnte nicht gelesen werden'), el('p', 'mono', `${code}: ${message}`));
    box.append(el('p', 'muted', 'Die Erweiterung führt lokal „opencode api get /api/experimental/usage/limits“ aus. Prüfe, ob OpenCode läuft und mit einem OpenCode-Console-Konto angemeldet ist.'));
  }
  const retry = el('button', 'btn primary', 'Erneut versuchen');
  retry.type = 'button';
  retry.addEventListener('click', () => load(host, true));
  return add(box, retry);
}

// ---------- Kopf ----------
function topbar(host, data) {
  const bar = el('header', 'topbar');
  const brand = el('div', 'brand');
  add(brand, el('h1', '', 'OpenCode Go'), el('span', 'sub', 'Monatskontingent, Tagesbudget und Prognose'));

  const actions = el('div', 'actions');
  if (data) {
    const status = STATUS[data.forecast.status] ?? STATUS.unknown;
    actions.append(badge(status.label, status.tone));
  }
  if (state.loadedAt) {
    actions.append(el('span', 'muted small', `Stand ${new Date(state.loadedAt).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' })}`));
  }
  const refresh = el('button', 'btn', state.loading ? 'Lädt …' : 'Aktualisieren');
  refresh.type = 'button';
  refresh.disabled = state.loading;
  refresh.addEventListener('click', () => load(host, true));
  actions.append(refresh);
  return add(bar, brand, actions);
}

// ---------- Übersicht ----------
function progress(value, tone = 'primary') {
  const wrap = el('div', 'progress');
  const fill = el('span', 'progress-fill');
  fill.style.width = `${clamp(value, 0, 100)}%`;
  fill.dataset.tone = tone;
  wrap.append(fill);
  return wrap;
}

function summary(data) {
  const f = data.forecast;
  const tone = f.status === 'empty' ? 'error' : f.status === 'over' ? 'warning' : 'primary';
  const hero = el('section', 'card hero');
  const main = el('div', 'hero-main');
  add(main, el('span', 'eyebrow', 'Monatsvolumen'));
  const number = el('div', 'hero-number');
  add(number, el('span', '', pct(f.usedPercent)), el('span', 'hero-unit', 'verbraucht'));
  main.append(number);
  main.append(el('p', 'hero-sub', `${pct(f.remainingPercent)} verbleibend · Tagesbudget ${perDay(f.allowedPerDay)}`));
  main.append(progress(f.usedPercent, tone));

  const side = el('div', 'hero-side');
  const reset = el('div', 'hero-row');
  add(reset, el('span', 'muted', 'Reset'), el('strong', '', dateTimeText(f.periodEnd)));
  const left = el('div', 'hero-row');
  add(left, el('span', 'muted', 'Restzeit'), el('strong', '', daysText(f.daysLeft)));
  const period = el('div', 'hero-row');
  add(period, el('span', 'muted', 'Periode'), el('strong', '', `${dateText(f.periodStart)} – ${dateText(f.periodEnd)}`));
  side.append(reset, left, period);
  hero.append(main, side);

  const stats = el('div', 'stats');
  const forecastValue = f.status === 'over'
    ? dateText(f.projectedEnd)
    : f.status === 'under' || f.status === 'on' ? 'bis Reset' : '—';
  const forecastSub = f.status === 'over'
    ? `${daysText(Math.abs(f.bufferDays))} vor Reset`
    : f.status === 'under' || f.status === 'on' ? `${daysText(f.bufferDays)} Puffer` : '';
  stats.append(
    stat('Tagesbudget', perDay(f.allowedPerDay), f.daysLeft > 0 ? `für ${daysText(f.daysLeft)}` : ''),
    stat('Aktuelles Tempo', perDay(f.currentPerDay), f.elapsedDays > 0 ? `seit ${dateText(f.periodStart)}` : ''),
    stat('Prognose', forecastValue, forecastSub, f.status === 'over' ? 'warning' : f.status === 'under' ? 'success' : undefined),
    stat(
      f.status === 'over' ? 'Pause nötig' : 'Puffer',
      f.status === 'over' ? daysText(f.pauseDays) : f.status === 'under' ? daysText(f.bufferDays) : '—',
      f.status === 'over' ? 'um wieder auf Kurs zu kommen' : f.status === 'under' ? 'über den Reset hinaus' : '',
      f.status === 'over' ? 'warning' : f.status === 'under' ? 'success' : undefined,
    ),
  );

  return add(el('div', 'overview'), hero, stats);
}

function stat(label, value, sub, tone) {
  const box = el('div', 'stat');
  if (tone) box.dataset.tone = tone;
  add(box, el('span', 'stat-label', label), el('span', 'stat-value', value));
  if (sub) box.append(el('span', 'stat-sub', sub));
  return box;
}

// ---------- Prognose ----------
function forecastCard(data) {
  const f = data.forecast;
  const card = el('section', 'card');
  add(card, el('h2', 'card-title', 'Prognose'));

  const text = el('p', 'forecast-text');
  if (f.status === 'over') {
    text.append(
      document.createTextNode('Bei gleichbleibendem Tempo ist das Monatsvolumen am '),
      strong(dateText(f.projectedEnd)),
      document.createTextNode(' aufgebraucht – '),
      strong(`${daysText(Math.abs(f.bufferDays))} vor dem Reset`),
      document.createTextNode(` am ${dateTimeText(f.periodEnd)}.`),
    );
  } else if (f.status === 'under') {
    text.append(
      document.createTextNode('Bei gleichbleibendem Tempo reicht das Volumen bis zum Reset am '),
      strong(dateTimeText(f.periodEnd)),
      document.createTextNode(' – mit '),
      strong(`${daysText(f.bufferDays)} Puffer`),
      document.createTextNode('.'),
    );
  } else if (f.status === 'on') {
    text.append(
      document.createTextNode('Das Volumen reicht rechnerisch genau bis zum Reset am '),
      strong(dateTimeText(f.periodEnd)),
      document.createTextNode('.'),
    );
  } else if (f.status === 'idle') {
    text.append(
      document.createTextNode('In dieser Periode wurde noch kein Volumen verbraucht. Das Tagesbudget liegt bei '),
      strong(perDay(f.allowedPerDay)),
      document.createTextNode('.'),
    );
  } else if (f.status === 'empty') {
    text.append(
      document.createTextNode('Das Monatslimit ist erreicht. Der Reset erfolgt am '),
      strong(dateTimeText(f.periodEnd)),
      document.createTextNode('.'),
    );
  } else {
    text.append(document.createTextNode('Für eine Prognose fehlen noch Daten.'));
  }
  card.append(text);

  if (f.status === 'over' && Number.isFinite(f.pauseDays)) {
    const hint = el('p', 'hint');
    if (f.pauseDays < 0.1) {
      hint.append(document.createTextNode('Schon eine kurze Pause bringt dich wieder auf den erlaubten Schnitt.'));
    } else {
      hint.append(
        document.createTextNode('Zum Gegensteuern: etwa '),
        strong(daysText(f.pauseDays)),
        document.createTextNode(' ohne Verbrauch, danach wieder im Tagesbudget.'),
      );
    }
    card.append(hint);
  }

  const details = el('details', 'calc');
  details.append(el('summary', '', 'Wie wird gerechnet?'));
  const list = el('ul');
  list.append(
    item(`Tagesbudget = (100 − verbraucht) / Tage bis Reset = ${perDay(f.allowedPerDay)}.`),
    item(`Aktuelles Tempo = verbraucht / Tage seit Periodenstart = ${perDay(f.currentPerDay)}.`),
    item(`Prognose = jetzt + (100 − verbraucht) / aktuelles Tempo.`),
    item('Der Periodenstart ist der Reset-Zeitpunkt minus ein Kalendermonat. Prozentwerte sind ganzzahlig, deshalb schwankt die Prognose um ein bis zwei Tage.'),
    item('Das 5-Stunden- und das Wochenlimit können früher greifen; sie stehen unten getrennt.'),
  );
  details.append(list);
  card.append(details);
  return card;
}

function item(text) {
  return add(el('li'), document.createTextNode(text));
}

// ---------- Diagramm ----------
function svgNode(tag, attrs = {}) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, String(value));
  return node;
}

function burndown(data) {
  const f = data.forecast;
  const now = Date.now();
  const start = new Date(f.periodStart).getTime();
  const end = new Date(f.periodEnd).getTime();
  const span = Math.max(1, end - start);
  const width = 720;
  const height = 220;
  const pad = { left: 44, right: 18, top: 22, bottom: 30 };
  const x = (t) => pad.left + ((t - start) / span) * (width - pad.left - pad.right);
  const y = (value) => pad.top + (1 - value / 100) * (height - pad.top - pad.bottom);

  const svg = svgNode('svg', {
    viewBox: `0 0 ${width} ${height}`,
    role: 'img',
    'aria-label': 'Monatsverlauf des OpenCode-Go-Kontingents',
    class: 'burndown',
  });

  for (const value of [0, 25, 50, 75, 100]) {
    svg.append(svgNode('line', {
      x1: pad.left, x2: width - pad.right, y1: y(value), y2: y(value), class: 'chart-grid',
    }));
    if (value === 0 || value === 50 || value === 100) {
      const label = svgNode('text', {
        x: pad.left - 8, y: y(value) + 4, class: 'chart-label', 'text-anchor': 'end',
      });
      label.textContent = `${value} %`;
      svg.append(label);
    }
  }

  // Ideal line: a full period uses exactly 100 %.
  svg.append(svgNode('path', {
    d: `M ${x(start)} ${y(100)} L ${x(end)} ${y(0)}`,
    class: 'chart-ideal',
  }));

  const points = (Array.isArray(data.history) ? data.history : [])
    .filter((point) => Number.isFinite(point?.t) && Number.isFinite(point?.used))
    .filter((point) => point.t >= start && point.t <= end)
    .sort((a, b) => a.t - b.t);

  if (points.length >= 2) {
    const d = points.map((point, index) => `${index === 0 ? 'M' : 'L'} ${x(point.t)} ${y(100 - point.used)}`).join(' ');
    svg.append(svgNode('path', { d, class: 'chart-actual' }));
  }
  for (const point of points.slice(-1)) {
    svg.append(svgNode('circle', {
      cx: x(point.t), cy: y(100 - point.used), r: 3.5, class: 'chart-dot',
    }));
  }

  const current = f.currentPerDay;
  if (Number.isFinite(current) && current > 0 && Number.isFinite(f.usedPercent)) {
    const projectedEnd = f.projectedEnd ? new Date(f.projectedEnd).getTime() : end;
    let targetX;
    let targetValue;
    if (projectedEnd < end) {
      targetX = projectedEnd;
      targetValue = 100;
    } else {
      targetX = end;
      targetValue = clamp(f.usedPercent + current * f.daysLeft, 0, 100);
    }
    svg.append(svgNode('path', {
      d: `M ${x(now)} ${y(100 - f.usedPercent)} L ${x(targetX)} ${y(100 - targetValue)}`,
      class: f.status === 'over' ? 'chart-projection is-over' : 'chart-projection',
    }));
  }

  svg.append(svgNode('line', {
    x1: x(now), x2: x(now), y1: pad.top, y2: height - pad.bottom, class: 'chart-today',
  }));
  const todayLabel = svgNode('text', {
    x: x(now), y: 14, class: 'chart-label', 'text-anchor': 'middle',
  });
  todayLabel.textContent = 'heute';
  svg.append(todayLabel);

  const startLabel = svgNode('text', {
    x: x(start), y: height - 8, class: 'chart-label', 'text-anchor': 'start',
  });
  startLabel.textContent = shortDate(start);
  svg.append(startLabel);

  const endLabel = svgNode('text', {
    x: x(end), y: height - 8, class: 'chart-label', 'text-anchor': 'end',
  });
  endLabel.textContent = shortDate(end);
  svg.append(endLabel);

  return svg;
}

function chartCard(data) {
  const card = el('section', 'card');
  add(card, el('h2', 'card-title', 'Monatsverlauf'));

  const legend = el('div', 'legend');
  legend.append(
    legendItem('Ideal', 'ideal'),
    legendItem('Verlauf', 'actual'),
    legendItem('Prognose', data.forecast.status === 'over' ? 'projection is-over' : 'projection'),
  );
  card.append(legend);
  card.append(burndown(data));

  if ((data.history?.length ?? 0) < 2) {
    card.append(el('p', 'muted small', 'Der Verlauf beginnt mit der Installation. Die gestrichelte Linie zeigt die Prognose ab heute.'));
  }
  return card;
}

function legendItem(text, kind) {
  const item = el('span', 'legend-item');
  const swatch = el('span', 'legend-swatch');
  swatch.dataset.kind = kind;
  return add(item, swatch, document.createTextNode(text));
}

// ---------- Limits ----------
function windowsCard(data) {
  const card = el('section', 'card');
  add(card, el('h2', 'card-title', 'Limits'));
  card.append(el('p', 'muted small', 'Jedes Limit wird für sich gezählt. Das Monatslimit ist die Grundlage der Prognose.'));

  const grid = el('div', 'windows');
  for (const definition of WINDOWS) {
    const meter = data.windows?.[definition.key];
    if (!meter) continue;
    const window = el('article', 'window');
    const head = el('div', 'window-head');
    add(head, el('span', 'window-title', definition.title));
    if (meter.limited) head.append(badge('Limit erreicht', 'error'));
    window.append(head);
    window.append(el('div', 'window-value', `${pct(meter.percent)} von ${pct(definition.cap, 0)}`));
    window.append(progress(meter.percent, meter.limited ? 'error' : meter.percent > 80 ? 'warning' : 'primary'));
    const reset = el('div', 'window-reset');
    add(reset, el('span', '', `Reset ${relative(meter.resetAt)}`), el('span', 'muted', dateTimeText(meter.resetAt)));
    window.append(reset);
    window.append(el('span', 'window-hint', definition.hint));
    grid.append(window);
  }
  card.append(grid);
  return card;
}

// ---------- Hinweise ----------
function notesCard(data) {
  const card = el('section', 'card notes');
  add(card, el('h2', 'card-title', 'Hinweise'));
  const list = el('ul');
  for (const note of data.notes ?? []) list.append(item(note));
  card.append(list);
  const source = el('p', 'muted small');
  source.append(
    document.createTextNode('Quelle: lokaler OpenCode-Server, '),
    el('code', '', data.source),
    document.createTextNode('. Keine externen Anfragen, keine Zugangsdaten im Panel.'),
  );
  card.append(source);
  return card;
}

// ---------- Rendern ----------
function renderBody(host) {
  const body = app.querySelector('.content');
  if (!body) return;
  body.replaceChildren();
  const data = state.data;
  if (state.error) {
    const warn = el('p', 'note banner', `Aktualisierung fehlgeschlagen: ${state.error.message}. Angezeigt wird der letzte Stand.`);
    warn.dataset.tone = 'warning';
    body.append(warn);
  }
  body.append(summary(data), forecastCard(data), chartCard(data), windowsCard(data), notesCard(data));
}

function render(host) {
  const shell = el('div', 'shell');
  shell.append(topbar(host, state.data));

  if (state.error && !state.data) {
    shell.append(errorView(host));
  } else if (!state.data) {
    shell.append(add(el('div', 'empty'), el('span', 'spinner'), el('p', 'muted', 'Kontingent wird gelesen …')));
  } else {
    shell.append(el('main', 'content'));
    app.replaceChildren(shell);
    renderBody(host);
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
    setInterval(() => {
      if (document.visibilityState === 'visible') load(host);
    }, REFRESH_MS);
  });
}
