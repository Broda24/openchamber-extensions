import test from 'node:test';
import assert from 'node:assert/strict';
import { computeForecast, previousMonthSameTime } from '../service/forecast.js';

const iso = (ms) => new Date(ms).toISOString();
const monthly = (percent, resetsAt, limited = false) => ({ percent, resetsAt, limited });
const near = (actual, expected, epsilon = 0.011) => {
  assert.ok(Math.abs(actual - expected) < epsilon, `${actual} != ${expected}`);
};

test('Periodenstart: ein Kalendermonat zurück, kurze Monate geklemmt', () => {
  assert.equal(iso(previousMonthSameTime(Date.UTC(2027, 0, 6, 19, 51, 51))), '2026-12-06T19:51:51.000Z');
  assert.equal(iso(previousMonthSameTime(Date.UTC(2026, 2, 31, 12, 0, 0))), '2026-02-28T12:00:00.000Z');
  assert.equal(iso(previousMonthSameTime(Date.UTC(2026, 0, 31, 0, 0, 0))), '2025-12-31T00:00:00.000Z');
});

test('über Plan: 9 % nach 1,65 Tagen', () => {
  const now = Date.UTC(2026, 11, 8, 11, 29, 0);
  const reset = Date.UTC(2027, 0, 6, 19, 51, 51);
  const f = computeForecast({ monthly: monthly(9, reset), now });

  assert.equal(f.status, 'over');
  assert.equal(f.usedPercent, 9);
  assert.equal(f.remainingPercent, 91);
  near(f.periodDays, 31);
  near(f.elapsedDays, 1.65);
  near(f.daysLeft, 29.35);
  near(f.allowedPerDay, 3.1);
  near(f.currentPerDay, 5.46);
  near(f.pauseDays, 1.3);
  assert.equal(f.projectedBeforeReset, true);
  near(f.bufferDays, -12.7, 0.2);
  assert.match(f.projectedEnd, /^2026-12-25T/);
});

test('unter Plan: Volumen reicht über den Reset hinaus', () => {
  const reset = Date.UTC(2027, 0, 6, 19, 51, 51);
  const now = Date.UTC(2026, 11, 27, 19, 51, 51);
  const f = computeForecast({ monthly: monthly(20, reset), now });

  assert.equal(f.status, 'under');
  near(f.currentPerDay, 0.95);
  near(f.allowedPerDay, 8);
  assert.equal(f.projectedBeforeReset, false);
  assert.equal(f.pauseDays, null);
  assert.ok(f.bufferDays > 0);
});

test('genau im Plan: Prognose trifft den Reset', () => {
  const reset = Date.UTC(2027, 0, 6, 19, 51, 51);
  const now = Date.UTC(2026, 11, 22, 7, 51, 51);
  const f = computeForecast({ monthly: monthly(50, reset), now });

  assert.equal(f.status, 'on');
  near(f.bufferDays, 0, 0.05);
  assert.equal(f.pauseDays, null);
});

test('kein Verbrauch und Limit erreicht', () => {
  const reset = Date.UTC(2027, 0, 6, 19, 51, 51);
  const now = Date.UTC(2026, 11, 8, 11, 29, 0);
  const idle = computeForecast({ monthly: monthly(0, reset), now });
  assert.equal(idle.status, 'idle');
  assert.equal(idle.projectedEnd, null);
  assert.equal(idle.pauseDays, null);

  const empty = computeForecast({ monthly: monthly(100, reset), now });
  assert.equal(empty.status, 'empty');
  assert.equal(empty.remainingPercent, 0);
  assert.equal(empty.projectedEnd, null);
});

test('Unsicherheitsbereich: höherer Verbrauch endet früher', () => {
  const reset = Date.UTC(2027, 0, 6, 19, 51, 51);
  const now = Date.UTC(2026, 11, 8, 11, 29, 0);
  const f = computeForecast({ monthly: monthly(9, reset), now });
  assert.ok(new Date(f.range.earliestEnd) < new Date(f.range.latestEnd));
});
