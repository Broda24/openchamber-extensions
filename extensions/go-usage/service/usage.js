// Reads the local OpenCode Go allowance through the OpenCode CLI. No network,
// no credentials: `opencode api` talks to the already signed-in local server.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { homedir } from 'node:os';
import { join } from 'node:path';

const runFile = promisify(execFile);
const WINDOWS = ['rolling', 'weekly', 'monthly'];

const toMs = (value) => {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string') {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
};

const normalizeMeter = (meter) => {
  if (!meter || typeof meter !== 'object') return null;
  const percent = typeof meter.percent === 'number' ? meter.percent : Number(meter.percent);
  const resetsAt = toMs(meter.resetsAt);
  if (!Number.isFinite(percent) || resetsAt === null) return null;
  return {
    percent: Math.min(100, Math.max(0, percent)),
    limited: meter.limited === true || meter.status === 'rate-limited',
    resetsAt,
    resetAt: new Date(resetsAt).toISOString(),
  };
};

// Accepts both the local shape ({ data: { go: ... } }) and the documented
// public shape ({ usage: { rolling, weekly, monthly } }).
export const parseUsagePayload = (payload) => {
  const root = payload && typeof payload === 'object' && Object.hasOwn(payload, 'data') ? payload.data : payload;
  if (root === null || root === undefined) return { ok: false, reason: 'not-signed-in' };
  const go = root && typeof root === 'object' ? root.go ?? root.usage : null;
  if (!go || typeof go !== 'object') return { ok: false, reason: 'no-go' };

  const windows = {};
  for (const key of WINDOWS) {
    const meter = normalizeMeter(go[key]);
    if (!meter) return { ok: false, reason: 'unexpected-shape', window: key };
    windows[key] = meter;
  }
  return {
    ok: true,
    workspace: root.workspace && typeof root.workspace === 'object' ? root.workspace : null,
    windows,
  };
};

export const parseCliOutput = (stdout) => {
  const text = String(stdout ?? '').trim();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    // The CLI can print a short warning before the JSON document.
    const first = text.indexOf('{');
    const last = text.lastIndexOf('}');
    if (first < 0 || last <= first) return null;
    try {
      return JSON.parse(text.slice(first, last + 1));
    } catch {
      return null;
    }
  }
};

const describeFailure = (error) => {
  const detail = String(error?.stderr ?? '').trim() || String(error?.message ?? '').trim();
  if (error?.code === 'ETIMEDOUT' || error?.killed) return 'OpenCode antwortet nicht rechtzeitig.';
  return detail || 'unbekannter Fehler';
};

export const readUsage = async ({ exec = runFile, env = process.env, timeout = 20_000 } = {}) => {
  const binary = env.OPENCODE_BINARY || 'opencode';
  const args = ['api', 'get', '/api/experimental/usage/limits'];
  const runOnce = (command) => exec(command, args, { timeout, maxBuffer: 2 * 1024 * 1024, env });

  let stdout;
  try {
    ({ stdout } = await runOnce(binary));
  } catch (error) {
    if (error?.code !== 'ENOENT') {
      throw new Error(`OpenCode-Usage konnte nicht gelesen werden: ${describeFailure(error)}`);
    }
    const fallback = join(homedir(), '.opencode', 'bin', 'opencode');
    try {
      ({ stdout } = await runOnce(fallback));
    } catch (fallbackError) {
      throw new Error(`Das OpenCode-CLI wurde nicht gefunden (${describeFailure(fallbackError)}). Läuft OpenCode auf diesem Server?`);
    }
  }

  const payload = parseCliOutput(stdout);
  if (!payload) throw new Error('Die OpenCode-CLI lieferte keine lesbare Usage-Antwort.');
  const parsed = parseUsagePayload(payload);
  if (!parsed.ok) {
    if (parsed.reason === 'not-signed-in') {
      throw new Error('OpenCode ist nicht mit einem OpenCode-Console-Konto angemeldet.');
    }
    if (parsed.reason === 'no-go') {
      throw new Error('Kein aktives OpenCode-Go-Abonnement gefunden.');
    }
    throw new Error(`Die Usage-Antwort hat ein unerwartetes Format (${parsed.window ?? 'unbekannt'}).`);
  }
  return { ...parsed, fetchedAt: Date.now() };
};
