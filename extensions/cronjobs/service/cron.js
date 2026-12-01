// Pure helpers for reading crontabs and systemd timers. No I/O here, so the tests
// can exercise every rule without touching the machine.

const MONTH_NAMES = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const DAY_NAMES = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

const FIELDS = [
  { name: 'minute', min: 0, max: 59 },
  { name: 'hour', min: 0, max: 23 },
  { name: 'dayOfMonth', min: 1, max: 31 },
  { name: 'month', min: 1, max: 12, names: MONTH_NAMES, offset: 1 },
  { name: 'dayOfWeek', min: 0, max: 7, names: DAY_NAMES, offset: 0 },
];

export const MACROS = {
  '@yearly': '0 0 1 1 *',
  '@annually': '0 0 1 1 *',
  '@monthly': '0 0 1 * *',
  '@weekly': '0 0 * * 0',
  '@daily': '0 0 * * *',
  '@midnight': '0 0 * * *',
  '@hourly': '0 * * * *',
};

function parseValue(text, field) {
  const lower = text.toLowerCase();
  if (field.names) {
    const index = field.names.indexOf(lower.slice(0, 3));
    if (index >= 0 && lower.length === 3) return index + field.offset;
  }
  if (!/^\d+$/.test(text)) throw new Error(`Ungültiger Wert „${text}“ im Feld ${field.name}`);
  const value = Number(text);
  if (value < field.min || value > field.max) throw new Error(`Wert ${value} außerhalb ${field.min}–${field.max} im Feld ${field.name}`);
  return value;
}

/** Parses one cron field into a sorted list of allowed values plus whether it was "*". */
export function parseField(text, field) {
  const values = new Set();
  let star = false;
  for (const part of text.split(',')) {
    if (part === '') throw new Error(`Leerer Listeneintrag im Feld ${field.name}`);
    const [range, stepText, extra] = part.split('/');
    if (extra !== undefined) throw new Error(`Ungültiger Schritt „${part}“`);
    const step = stepText === undefined ? 1 : Number(stepText);
    if (!Number.isInteger(step) || step < 1) throw new Error(`Ungültiger Schritt „${part}“`);
    let start;
    let end;
    if (range === '*') {
      start = field.min;
      end = field.name === 'dayOfWeek' ? 6 : field.max;
      if (stepText === undefined) star = true;
    } else if (range.includes('-')) {
      const [a, b] = range.split('-');
      start = parseValue(a, field);
      end = parseValue(b, field);
      if (end < start) throw new Error(`Bereich „${range}“ läuft rückwärts`);
    } else {
      start = parseValue(range, field);
      end = stepText === undefined ? start : (field.name === 'dayOfWeek' ? 6 : field.max);
    }
    for (let v = start; v <= end; v += step) values.add(field.name === 'dayOfWeek' && v === 7 ? 0 : v);
  }
  return { values: [...values].sort((a, b) => a - b), star };
}

/** Parses a five-field expression or a macro. Returns null for @reboot. */
export function parseSchedule(expression) {
  const trimmed = expression.trim();
  if (trimmed.toLowerCase() === '@reboot') return { reboot: true };
  const expanded = MACROS[trimmed.toLowerCase()] ?? trimmed;
  const parts = expanded.split(/\s+/);
  if (parts.length !== 5) throw new Error(`Erwartet 5 Zeitfelder, gefunden ${parts.length}`);
  const parsed = {};
  FIELDS.forEach((field, i) => { parsed[field.name] = parseField(parts[i], field); });
  return parsed;
}

function dayMatches(schedule, date) {
  const dom = schedule.dayOfMonth;
  const dow = schedule.dayOfWeek;
  const domOk = dom.values.includes(date.getDate());
  const dowOk = dow.values.includes(date.getDay());
  // Vixie cron: if both day fields are restricted, either one may match.
  if (!dom.star && !dow.star) return domOk || dowOk;
  if (!dom.star) return domOk;
  if (!dow.star) return dowOk;
  return true;
}

/** Next run strictly after `from`, in the process time zone. Null when none within ~5 years. */
export function nextRun(schedule, from = new Date()) {
  if (!schedule || schedule.reboot) return null;
  const start = new Date(from.getTime());
  start.setSeconds(0, 0);
  start.setMinutes(start.getMinutes() + 1);
  const day = new Date(start.getFullYear(), start.getMonth(), start.getDate());
  for (let i = 0; i < 366 * 5; i++) {
    if (schedule.month.values.includes(day.getMonth() + 1) && dayMatches(schedule, day)) {
      for (const hour of schedule.hour.values) {
        for (const minute of schedule.minute.values) {
          const candidate = new Date(day.getFullYear(), day.getMonth(), day.getDate(), hour, minute);
          // Skip times that do not exist (DST gap) and those already past.
          if (candidate.getHours() !== hour || candidate.getMinutes() !== minute) continue;
          if (candidate >= start) return candidate;
        }
      }
    }
    day.setDate(day.getDate() + 1);
  }
  return null;
}

const WEEKDAY_DE = ['So', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa'];
const MONTH_DE = ['Jan', 'Feb', 'Mär', 'Apr', 'Mai', 'Jun', 'Jul', 'Aug', 'Sep', 'Okt', 'Nov', 'Dez'];
const pad = (n) => String(n).padStart(2, '0');

function joinRuns(values, label) {
  // Collapse consecutive values to ranges: [1,2,3,5] -> "Mo–Mi, Fr".
  const parts = [];
  for (let i = 0; i < values.length; i++) {
    let j = i;
    while (j + 1 < values.length && values[j + 1] === values[j] + 1) j++;
    parts.push(j - i >= 2 ? `${label(values[i])}–${label(values[j])}` : values.slice(i, j + 1).map(label).join(', '));
    i = j;
  }
  return parts.join(', ');
}

function stepOf(field, min) {
  const v = field.values;
  if (v.length < 2 || v[0] !== min) return null;
  const step = v[1] - v[0];
  for (let i = 1; i < v.length; i++) if (v[i] - v[i - 1] !== step) return null;
  return step;
}

/** Short German description, e.g. "Mo–Fr um 17:00". Falls back to the raw expression. */
export function describeSchedule(expression) {
  let s;
  try { s = parseSchedule(expression); } catch { return expression; }
  if (s.reboot) return 'Beim Systemstart';
  const { minute, hour, dayOfMonth, month, dayOfWeek } = s;

  let time;
  if (minute.star && hour.star) time = 'jede Minute';
  else if (hour.star && stepOf(minute, 0) && !minute.star && minute.values.length > 1) time = `alle ${stepOf(minute, 0)} Minuten`;
  else if (hour.star && minute.values.length === 1) time = minute.values[0] === 0 ? 'stündlich' : `stündlich zur Minute ${minute.values[0]}`;
  else if (!hour.star && minute.values.length === 1 && hour.values.length >= 3 && stepOf(hour, 0)) {
    const m = minute.values[0];
    time = `alle ${stepOf(hour, 0)} Stunden${m ? ` zur Minute ${m}` : ''}`;
  } else if (!hour.star && minute.values.length === 1 && hour.values.length <= 6) {
    time = `um ${hour.values.map((h) => `${pad(h)}:${pad(minute.values[0])}`).join(', ')}`;
  } else if (!hour.star && minute.star) {
    time = `jede Minute zwischen ${joinRuns(hour.values, (h) => `${pad(h)} Uhr`)}`;
  } else {
    return expression;
  }

  const days = [];
  if (!dayOfWeek.star) days.push(joinRuns(dayOfWeek.values, (d) => WEEKDAY_DE[d]));
  if (!dayOfMonth.star) days.push(`am ${joinRuns(dayOfMonth.values, (d) => `${d}.`)}`);
  let dayText = days.join(' oder ');
  if (!month.star) dayText = `${dayText ? `${dayText} ` : ''}im ${joinRuns(month.values, (m) => MONTH_DE[m - 1])}`;
  if (!dayText) return time.startsWith('um ') ? `Täglich ${time}` : capitalize(time);
  return capitalize(`${dayText} ${time}`);
}

const capitalize = (text) => text.charAt(0).toUpperCase() + text.slice(1);

// The stock /etc/crontab explains the field layout in an ASCII diagram; that is not a job comment.
const isFormatDiagram = (line) => /^[.|*\s]*(\.-{3,}|\|\s*\|)/.test(line) || /command to be executed/.test(line)
  || /^Example of job definition/i.test(line) || /^[|\s]+$/.test(line);

/**
 * Parses crontab text. `system` = true for /etc/crontab and /etc/cron.d files,
 * which carry a user column after the schedule.
 */
export function parseCrontab(text, { system = false, source = '', defaultUser = '' } = {}) {
  const jobs = [];
  const environment = [];
  const problems = [];
  const lines = text.split(/\r?\n/);
  // Comment lines directly above a job (no blank line between) describe it.
  // "# BEGIN name" / "# END name" markers (as written by many tools) name a group.
  let comments = [];
  let group = null;
  lines.forEach((raw, index) => {
    const line = raw.trim();
    if (!line) { comments = []; return; }
    if (line.startsWith('#')) {
      const body = line.replace(/^#+\s?/, '').trim();
      const begin = /^BEGIN\s+(.+)$/.exec(body);
      if (begin) { group = begin[1].trim(); comments = []; return; }
      if (/^END\b/.test(body)) { group = null; comments = []; return; }
      if (body && !isFormatDiagram(body)) comments.push(body);
      return;
    }
    const comment = comments.slice(-3).join('\n');
    comments = [];
    const env = /^([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
    if (env) { environment.push({ name: env[1], value: env[2] }); return; }
    const tokens = line.split(/\s+/);
    const isMacro = tokens[0].startsWith('@');
    const scheduleCount = isMacro ? 1 : 5;
    const userCount = system ? 1 : 0;
    if (tokens.length < scheduleCount + userCount + 1) {
      problems.push({ source, line: index + 1, message: 'Zeile unvollständig', text: line });
      return;
    }
    const schedule = tokens.slice(0, scheduleCount).join(' ');
    // Keep the command exactly as written, including its internal spacing.
    let rest = line;
    for (let i = 0; i < scheduleCount + userCount; i++) rest = rest.replace(/^\S+\s+/, '');
    const user = system ? tokens[scheduleCount] : defaultUser;
    let parsed = null;
    let error = null;
    try { parsed = parseSchedule(schedule); } catch (e) { error = e.message; }
    jobs.push({ schedule, user, command: rest, comment, group, source, line: index + 1, parsed, error });
  });
  return { jobs, environment, problems };
}

/** Pulls the expressions out of `systemctl show -p TimersCalendar,TimersMonotonic` values. */
export function parseTimerSpecs(lines) {
  const specs = [];
  for (const line of lines) {
    const match = /^(TimersCalendar|TimersMonotonic)=\{\s*([A-Za-z]+)=(.*?)\s*;/.exec(line);
    if (match) specs.push({ kind: match[1] === 'TimersCalendar' ? 'calendar' : 'monotonic', key: match[2], value: match[3] });
  }
  return specs;
}

/** Splits `systemctl show` output of several units into records keyed by property. */
export function parseSystemctlShow(text) {
  const units = [];
  for (const block of text.split(/\n\s*\n/)) {
    const lines = block.split('\n').filter(Boolean);
    if (!lines.length) continue;
    const props = {};
    for (const line of lines) {
      const eq = line.indexOf('=');
      if (eq > 0) {
        const key = line.slice(0, eq);
        if (key !== 'TimersCalendar' && key !== 'TimersMonotonic') props[key] = line.slice(eq + 1);
      }
    }
    props.specs = parseTimerSpecs(lines);
    if (props.Id) units.push(props);
  }
  return units;
}

const MONOTONIC_DE = {
  OnActiveUSec: 'nach Aktivierung des Timers',
  OnBootUSec: 'nach Systemstart',
  OnStartupUSec: 'nach Start von systemd',
  OnUnitActiveUSec: 'nach letztem Start der Unit',
  OnUnitInactiveUSec: 'nach letztem Ende der Unit',
};

export function describeTimerSpec(spec) {
  if (spec.kind === 'calendar') return `OnCalendar=${spec.value}`;
  return `${spec.value} ${MONOTONIC_DE[spec.key] ?? spec.key}`;
}

/** systemd reports times as µs since epoch; 0 or missing means "none". */
export function usecToIso(usec) {
  const n = Number(usec);
  if (!Number.isFinite(n) || n <= 0) return null;
  return new Date(Math.floor(n / 1000)).toISOString();
}
