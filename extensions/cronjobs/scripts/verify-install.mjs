// Optional local integration check against an installed OpenChamber server package:
// installs the built ZIP into a new isolated directory, grants the service there only,
// starts it through OpenChamber's own service host and reads /jobs once.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { readFile, mkdtemp, mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { homedir } from 'node:os';

const webRoot = process.env.OPENCHAMBER_WEB_DIR;
if (!webRoot) throw new Error('OPENCHAMBER_WEB_DIR muss auf das installierte Paket @openchamber/web zeigen.');
const guestsDir = ['build/server/lib/guests', 'server/lib/guests'].map((p) => join(webRoot, p)).find((p) => existsSync(p));
if (!guestsDir) throw new Error(`Kein server/lib/guests unter ${webRoot} gefunden.`);
const load = (name) => import(pathToFileURL(join(guestsDir, `${name}.js`)));
const { installGuestFromZipBuffer } = await load('install');
const { inspectGuestPackage, listInstalledGuests } = await load('catalog');
const { setCapabilityGrants } = await load('persist');
const { guestGrantScope } = await load('grant-scope');
const { beginGuestServiceHost, proxyGuestServiceRequest, stopAllGuestServices } = await load('service');

const webManifest = JSON.parse(await readFile(join(webRoot, 'package.json'), 'utf8'));
const manifest = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
const zip = await readFile(new URL(`../dist/cronjobs-${manifest.version}.zip`, import.meta.url));
const cache = join(homedir(), '.cache/openchamber/tmp/opencode');
await mkdir(cache, { recursive: true });
const directory = await mkdtemp(join(cache, 'cronjobs-verification-'));
const persistPath = join(directory, 'extensions.json');

try {
  const installed = await installGuestFromZipBuffer(zip, persistPath, { openchamberVersion: webManifest.version });
  assert.equal(installed.ok, true, JSON.stringify(installed));
  const [guest] = await listInstalledGuests({ persistPath });
  assert.equal(guest.id, 'cronjobs');
  assert.equal(guest.version, manifest.version);
  assert.equal((await inspectGuestPackage(guest.packageRoot, { openchamberVersion: webManifest.version })).ok, true);
  assert.deepEqual(guest.service.permissions, { exec: ['crontab', 'systemctl'] });
  assert.deepEqual(guest.capabilityGrants ?? [], [], 'nach der Installation ist noch nichts freigegeben');

  // Grant only this isolated test installation, never the live extension.
  await setCapabilityGrants(guest.id, persistPath, ['service'], guestGrantScope(guest));
  beginGuestServiceHost({ registryDir: directory });
  const result = await proxyGuestServiceRequest({
    guestId: guest.id, guestName: guest.name, packageRoot: guest.packageRoot, service: guest.service,
    granted: ['service'], persistPath, method: 'GET', path: '/jobs',
  });
  assert.equal(result.status, 200, result.body);
  const data = JSON.parse(result.body);
  for (const key of ['jobs', 'timers', 'scriptDirs', 'notes']) assert.ok(Array.isArray(data[key]), key);
  console.log(`OpenChamber ${webManifest.version}: Installation, Dienststart und /jobs ok `
    + `(${data.jobs.length} Cronjobs, ${data.timers.length} Timer).`);
} finally {
  await stopAllGuestServices().catch(() => {});
  await rm(directory, { recursive: true, force: true });
}
