// Pure forecast math. No I/O: the service, the panel fixtures and the tests share it.
export const DAY_MS = 86_400_000;

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

const daysInUtcMonth = (year, month) => new Date(Date.UTC(year, month + 1, 0)).getUTCDate();

// The OpenCode Go allowance starts when the paid period starts. The API only
// exposes the reset time, so the start is the same calendar day one month
// earlier. Clamp the day for short months (31.03. -> 28.02.).
export const previousMonthSameTime = (resetMs) => {
  const reset = new Date(resetMs);
  const year = reset.getUTCFullYear();
  const month = reset.getUTCMonth();
  const previousMonth = month === 0 ? 11 : month - 1;
  const previousYear = month === 0 ? year - 1 : year;
  const day = Math.min(reset.getUTCDate(), daysInUtcMonth(previousYear, previousMonth));
  return Date.UTC(
    previousYear,
    previousMonth,
    day,
    reset.getUTCHours(),
    reset.getUTCMinutes(),
    reset.getUTCSeconds(),
    reset.getUTCMilliseconds(),
  );
};

const rounded = (value, digits = 2) => (Number.isFinite(value) ? Number(value.toFixed(digits)) : null);

const projectedEndAt = (now, usedPercent, elapsedDays) => {
  if (!(usedPercent > 0) || !(usedPercent < 100) || !(elapsedDays > 0)) return null;
  const perDay = usedPercent / elapsedDays;
  if (!(perDay > 0)) return null;
  return now + ((100 - usedPercent) / perDay) * DAY_MS;
};

export const computeForecast = ({ monthly, now = Date.now() }) => {
  const usedPercent = clamp(monthly.percent, 0, 100);
  const remainingPercent = clamp(100 - usedPercent, 0, 100);
  const periodEnd = monthly.resetsAt;
  const periodStart = previousMonthSameTime(periodEnd);
  const periodDays = (periodEnd - periodStart) / DAY_MS;
  const elapsedDays = clamp((now - periodStart) / DAY_MS, 0, periodDays);
  const daysLeft = clamp((periodEnd - now) / DAY_MS, 0, periodDays);

  const allowedPerDay = daysLeft > 0 ? remainingPercent / daysLeft : null;
  const currentPerDay = elapsedDays > 0 ? usedPercent / elapsedDays : null;
  const planPercent = periodDays > 0 ? (elapsedDays / periodDays) * 100 : null;
  const deltaPercent = planPercent === null ? null : usedPercent - planPercent;
  const projectedEnd = projectedEndAt(now, usedPercent, elapsedDays);
  const projectedBeforeReset = projectedEnd !== null && projectedEnd < periodEnd;
  const bufferDays = projectedEnd === null ? null : (projectedEnd - periodEnd) / DAY_MS;
  const paceRatio = allowedPerDay && allowedPerDay > 0 && currentPerDay !== null ? currentPerDay / allowedPerDay : null;

  let status = 'unknown';
  if (monthly.limited || usedPercent >= 100 || remainingPercent <= 0) status = 'empty';
  else if (usedPercent === 0) status = 'idle';
  else if (projectedEnd === null) status = 'unknown';
  else if (bufferDays !== null && Math.abs(bufferDays) <= 0.5) status = 'on';
  else if (projectedBeforeReset) status = 'over';
  else status = 'under';

  // Zero-usage days that would bring the average since the period start back
  // to the allowed pace. A useful "how long do I need to pause?" number.
  let pauseDays = null;
  if (projectedBeforeReset && usedPercent > 0 && remainingPercent > 0 && elapsedDays > 0) {
    pauseDays = Math.max(0, (usedPercent * daysLeft) / remainingPercent - elapsedDays);
  }

  const at = (percent) => projectedEndAt(now, clamp(percent, 0, 100), elapsedDays);
  const low = clamp(usedPercent - 0.5, 0, 100);
  const high = clamp(usedPercent + 0.5, 0, 100);
  const earliestEnd = at(high);
  const latestEnd = at(low);

  return {
    usedPercent: rounded(usedPercent, 1),
    remainingPercent: rounded(remainingPercent, 1),
    periodStart: new Date(periodStart).toISOString(),
    periodEnd: new Date(periodEnd).toISOString(),
    periodDays: rounded(periodDays, 2),
    elapsedDays: rounded(elapsedDays, 2),
    daysLeft: rounded(daysLeft, 2),
    allowedPerDay: rounded(allowedPerDay, 2),
    currentPerDay: rounded(currentPerDay, 2),
    planPercent: rounded(planPercent, 1),
    deltaPercent: rounded(deltaPercent, 1),
    paceRatio: rounded(paceRatio, 2),
    projectedEnd: projectedEnd === null ? null : new Date(projectedEnd).toISOString(),
    bufferDays: rounded(bufferDays, 1),
    projectedBeforeReset,
    status,
    pauseDays: rounded(pauseDays, 1),
    range: {
      earliestEnd: earliestEnd === null ? null : new Date(earliestEnd).toISOString(),
      latestEnd: latestEnd === null ? null : new Date(latestEnd).toISOString(),
    },
  };
};
