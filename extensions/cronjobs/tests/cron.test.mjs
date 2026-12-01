import test from 'node:test';
import assert from 'node:assert/strict';
import {
  describeSchedule, nextRun, parseCrontab, parseSchedule, parseSystemctlShow, describeTimerSpec, usecToIso,
} from '../service/cron.js';

process.env.TZ = 'Europe/Berlin';
const at = (y, mo, d, h = 0, mi = 0) => new Date(y, mo - 1, d, h, mi);
const fmt = (date) => date && `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')} ${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
const next = (expr, from) => fmt(nextRun(parseSchedule(expr), from));

test('Felder: Listen, Bereiche, Schritte, Namen, Sonntag als 7', () => {
  assert.deepEqual(parseSchedule('*/15 * * * *').minute.values, [0, 15, 30, 45]);
  assert.deepEqual(parseSchedule('0 9-17/4 * * *').hour.values, [9, 13, 17]);
  assert.deepEqual(parseSchedule('0 0 * jan,mar *').month.values, [1, 3]);
  assert.deepEqual(parseSchedule('0 0 * * mon-fri').dayOfWeek.values, [1, 2, 3, 4, 5]);
  assert.deepEqual(parseSchedule('0 0 * * 7').dayOfWeek.values, [0]);
  assert.deepEqual(parseSchedule('0 0 * * 5-7').dayOfWeek.values, [0, 5, 6]);
  assert.deepEqual(parseSchedule('5/20 * * * *').minute.values, [5, 25, 45]);
});

test('ungültige Ausdrücke werden abgelehnt', () => {
  for (const bad of ['* * * *', '60 * * * *', '* 24 * * *', '*/0 * * * *', '5-1 * * * *', 'x * * * *', '1,,2 * * * *']) {
    assert.throws(() => parseSchedule(bad), undefined, bad);
  }
});

test('nächster Lauf', () => {
  // Dienstag, 1.12.2026 20:10
  const now = at(2026, 12, 1, 20, 10);
  assert.equal(next('0 17 * * 1-5', now), '2026-12-02 17:00');
  assert.equal(next('30 22 * * 1-5', now), '2026-12-01 22:30');
  assert.equal(next('*/15 * * * *', now), '2026-12-01 20:15');
  assert.equal(next('10 20 * * *', now), '2026-12-02 20:10', 'genau jetzt zählt nicht');
  assert.equal(next('0 0 1 1 *', now), '2027-01-01 00:00');
  assert.equal(next('@weekly', now), '2026-12-06 00:00');
  assert.equal(next('0 6 29 2 *', now), '2028-02-29 06:00');
  assert.equal(nextRun(parseSchedule('@reboot'), now), null);
});

test('Tag-im-Monat ODER Wochentag, wenn beide eingeschränkt sind', () => {
  // 1. des Monats oder Freitag: ab Di 1.12. 20:10 ist Fr 4.12. zuerst dran.
  assert.equal(next('0 8 1 * 5', at(2026, 12, 1, 20, 10)), '2026-12-04 08:00');
  // Nur Wochentag eingeschränkt, Tag = *: nur Freitage.
  assert.equal(next('0 8 * * 5', at(2026, 12, 4, 9)), '2026-12-11 08:00');
});

test('Sommerzeit: nicht existierende Uhrzeit wird übersprungen', () => {
  // 29.03.2026 02:30 gibt es in Berlin nicht.
  assert.equal(next('30 2 * * *', at(2026, 3, 29, 0, 0)), '2026-03-30 02:30');
});

test('deutsche Beschreibung', () => {
  assert.equal(describeSchedule('0 17 * * 1-5'), 'Mo–Fr um 17:00');
  assert.equal(describeSchedule('25 6 * * *'), 'Täglich um 06:25');
  assert.equal(describeSchedule('55 * * * *'), 'Stündlich zur Minute 55');
  assert.equal(describeSchedule('0 * * * *'), 'Stündlich');
  assert.equal(describeSchedule('*/5 * * * *'), 'Alle 5 Minuten');
  assert.equal(describeSchedule('* * * * *'), 'Jede Minute');
  assert.equal(describeSchedule('57 6 1 * *'), 'Am 1. um 06:57');
  assert.equal(describeSchedule('0 6,18 * * 0,6'), 'So, Sa um 06:00, 18:00');
  assert.equal(describeSchedule('0 0 1 1 *'), 'Am 1. im Jan um 00:00');
  assert.equal(describeSchedule('@reboot'), 'Beim Systemstart');
  assert.equal(describeSchedule('0 */6 * * *'), 'Alle 6 Stunden');
  assert.equal(describeSchedule('15 */2 * * *'), 'Alle 2 Stunden zur Minute 15');
  assert.equal(describeSchedule('0 0 * * 1,3,5'), 'Mo, Mi, Fr um 00:00');
  assert.equal(describeSchedule('7,37 * * * *'), '7,37 * * * *');
  assert.equal(describeSchedule('kaputt'), 'kaputt');
});

test('crontab-Datei mit Benutzerspalte, Kommentaren, Gruppen und Variablen', () => {
  const text = [
    'SHELL=/bin/sh',
    '# BEGIN backup',
    '# Sichert die Datenbank',
    '0 3 * * *   root   /usr/local/bin/backup   --full  # nightly',
    '@reboot root /usr/bin/true',
    '# END backup',
    '',
    '# freistehend',
    '',
    '61 * * * * root kaputt',
    '* * * root',
  ].join('\n');
  const { jobs, environment, problems } = parseCrontab(text, { system: true, source: '/etc/cron.d/x' });
  assert.deepEqual(environment, [{ name: 'SHELL', value: '/bin/sh' }]);
  assert.equal(jobs.length, 3);
  assert.equal(jobs[0].user, 'root');
  assert.equal(jobs[0].command, '/usr/local/bin/backup   --full  # nightly');
  assert.equal(jobs[0].comment, 'Sichert die Datenbank');
  assert.equal(jobs[0].group, 'backup');
  assert.equal(jobs[0].line, 4);
  assert.equal(jobs[1].schedule, '@reboot');
  assert.equal(jobs[1].comment, '');
  assert.equal(jobs[2].group, null);
  assert.equal(jobs[2].comment, '', 'Leerzeile trennt Kommentar vom Job');
  assert.match(jobs[2].error, /außerhalb/);
  assert.equal(problems.length, 1);
  assert.equal(problems[0].line, 11);
});

test('Formatdiagramm aus /etc/crontab ist kein Kommentar', () => {
  const text = [
    '# Example of job definition:',
    '# .---------------- minute (0 - 59)',
    '# |  .------------- hour (0 - 23)',
    '# |  |  |  |  |',
    '# *  *  *  *  * user-name command to be executed',
    '17 * * * * root cd / && run-parts --report /etc/cron.hourly',
  ].join('\n');
  assert.equal(parseCrontab(text, { system: true }).jobs[0].comment, '');
});

test('Benutzer-crontab ohne Benutzerspalte', () => {
  const { jobs } = parseCrontab('*/5 * * * * echo hi > /tmp/x\n', { source: 'crontab -l', defaultUser: 'ops' });
  assert.equal(jobs[0].user, 'ops');
  assert.equal(jobs[0].command, 'echo hi > /tmp/x');
});

test('systemctl show auswerten', () => {
  const text = [
    'Unit=apt-daily.service',
    'TimersCalendar={ OnCalendar=*-*-* 06,18:00:00 ; next_elapse=Tue 2026-12-01 18:00:00 CET }',
    'Persistent=yes',
    'Id=apt-daily.timer',
    'Description=Daily apt download activities',
    '',
    'Unit=x.service',
    'TimersMonotonic={ OnUnitActiveUSec=30s ; next_elapse=20h }',
    'TimersMonotonic={ OnBootUSec=20s ; next_elapse=2min }',
    'Id=x.timer',
    'Description=X',
  ].join('\n');
  const units = parseSystemctlShow(text);
  assert.equal(units.length, 2);
  assert.equal(units[0].Persistent, 'yes');
  assert.deepEqual(units[0].specs, [{ kind: 'calendar', key: 'OnCalendar', value: '*-*-* 06,18:00:00' }]);
  assert.deepEqual(units[1].specs.map(describeTimerSpec), ['30s nach letztem Start der Unit', '20s nach Systemstart']);
  assert.equal(usecToIso(0), null);
  assert.equal(usecToIso(1796152148575658), '2026-12-01T19:09:08.575Z');
});
