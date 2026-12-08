import test from 'node:test';
import assert from 'node:assert/strict';
import { parseCliOutput, parseUsagePayload } from '../service/usage.js';

const localPayload = {
  location: { directory: '/home/ops' },
  data: {
    workspace: { id: 'wrk_test', name: 'Default', usageURL: 'https://opencode.ai/console/wrk_test/activity/overview' },
    go: {
      rolling: { status: 'ok', percent: 3, limited: false, resetsAt: 1796733711000 },
      weekly: { status: 'ok', percent: 11, limited: false, resetsAt: 1797206400000 },
      monthly: { status: 'ok', percent: 9, limited: false, resetsAt: 1799265111000 },
    },
  },
};

test('lokal: data.go mit Millisekunden-Reset', () => {
  const parsed = parseUsagePayload(localPayload);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.workspace.name, 'Default');
  assert.equal(parsed.windows.rolling.percent, 3);
  assert.equal(parsed.windows.weekly.percent, 11);
  assert.equal(parsed.windows.monthly.percent, 9);
  assert.equal(parsed.windows.monthly.resetAt, '2027-01-06T19:51:51.000Z');
});

test('öffentlich: usage mit ISO-Reset und rate-limited', () => {
  const parsed = parseUsagePayload({
    usage: {
      rolling: { status: 'ok', percent: 30, resetsAt: '2026-11-21T15:00:00.000Z' },
      weekly: { status: 'rate-limited', percent: 100, resetsAt: '2026-11-23T00:00:00.000Z' },
      monthly: { status: 'ok', percent: 50, resetsAt: '2026-12-01T00:00:00.000Z' },
    },
  });
  assert.equal(parsed.ok, true);
  assert.equal(parsed.windows.weekly.limited, true);
  assert.equal(parsed.windows.monthly.percent, 50);
  assert.equal(parsed.windows.monthly.resetsAt, Date.parse('2026-12-01T00:00:00.000Z'));
});

test('nicht angemeldet und kein Go-Abo', () => {
  assert.deepEqual(parseUsagePayload({ data: null }), { ok: false, reason: 'not-signed-in' });
  assert.deepEqual(parseUsagePayload({ data: {} }), { ok: false, reason: 'no-go' });
});

test('unerwartetes Format wird nicht stillschweigend übernommen', () => {
  const parsed = parseUsagePayload({ data: { go: { rolling: { percent: 3, resetsAt: 1 } } } });
  assert.equal(parsed.ok, false);
  assert.equal(parsed.reason, 'unexpected-shape');
  assert.equal(parsed.window, 'weekly');
});

test('CLI-Ausgabe: JSON auch nach einer Warnzeile', () => {
  assert.deepEqual(parseCliOutput('{"data":null}'), { data: null });
  assert.deepEqual(parseCliOutput('warn: something\n{"data":null}\n'), { data: null });
  assert.equal(parseCliOutput('kein json'), null);
  assert.equal(parseCliOutput(''), null);
});
