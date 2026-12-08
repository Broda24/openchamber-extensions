// Small, file-backed history for the burndown chart. One point per 30 minutes
// (or whenever the integer percentage changes) is plenty for a monthly view.
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

export const MAX_POINTS = 2000;
export const MIN_GAP_MS = 30 * 60 * 1000;

const isPoint = (value) => value && typeof value === 'object'
  && Number.isFinite(value.t) && Number.isFinite(value.used);

export const createHistoryStore = (filePath) => {
  let data = { resetAt: null, points: [] };
  let loaded = false;
  let queue = Promise.resolve();

  const load = async () => {
    if (loaded) return;
    loaded = true;
    try {
      const parsed = JSON.parse(await readFile(filePath, 'utf8'));
      if (parsed && typeof parsed === 'object') {
        data = {
          resetAt: Number.isFinite(parsed.resetAt) ? parsed.resetAt : null,
          points: Array.isArray(parsed.points) ? parsed.points.filter(isPoint).slice(-MAX_POINTS) : [],
        };
      }
    } catch (error) {
      if (error?.code !== 'ENOENT') console.warn(`[go-usage] Verlauf konnte nicht gelesen werden: ${error.message}`);
    }
  };

  const save = async () => {
    await mkdir(dirname(filePath), { recursive: true });
    const temporary = `${filePath}.tmp`;
    await writeFile(temporary, JSON.stringify(data), 'utf8');
    await rename(temporary, filePath);
  };

  const add = (resetAt, used, now = Date.now()) => {
    const task = async () => {
      await load();
      // A new paid period starts a new chart; old points would be misleading.
      if (data.resetAt !== resetAt) data = { resetAt, points: [] };
      const last = data.points[data.points.length - 1];
      if (!last || now - last.t >= MIN_GAP_MS || last.used !== used) {
        data.points.push({ t: now, used });
        if (data.points.length > MAX_POINTS) data.points.splice(0, data.points.length - MAX_POINTS);
        try {
          await save();
        } catch (error) {
          console.warn(`[go-usage] Verlauf konnte nicht gespeichert werden: ${error.message}`);
        }
      }
      return data.points.slice();
    };
    const result = queue.then(task, task);
    queue = result.catch(() => {});
    return result;
  };

  const list = async () => {
    await load();
    return data.points.slice();
  };

  return { add, list };
};
