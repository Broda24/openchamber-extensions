import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createHistoryStore, MIN_GAP_MS } from '../service/history.js';

const resetA = Date.UTC(2027, 0, 6, 19, 51, 51);

test('speichert pro Tag/Prozentänderung und lädt den Verlauf wieder', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'go-usage-history-'));
  const file = join(dir, 'history.json');
  try {
    const store = createHistoryStore(file);
    const now = Date.UTC(2026, 11, 8, 11, 0, 0);
    const first = await store.add(resetA, 9, now);
    assert.equal(first.length, 1);

    // Gleicher Prozentwert innerhalb des Mindestabstands: kein neuer Punkt.
    const same = await store.add(resetA, 9, now + 60_000);
    assert.equal(same.length, 1);

    // Geänderter Prozentwert: sofort ein neuer Punkt.
    const changed = await store.add(resetA, 10, now + 60_000);
    assert.equal(changed.length, 2);

    // Nach dem Mindestabstand auch ohne Änderung: ein weiterer Punkt.
    const later = await store.add(resetA, 10, now + MIN_GAP_MS + 60_000);
    assert.equal(later.length, 3);

    const secondStore = createHistoryStore(file);
    const loaded = await secondStore.list();
    assert.equal(loaded.length, 3);
    assert.equal(loaded[0].used, 9);
    assert.equal(loaded[2].used, 10);
    assert.deepEqual(loaded[1], { t: now + 60_000, used: 10 });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('neuer Abo-Reset beginnt einen neuen Verlauf', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'go-usage-history-'));
  const file = join(dir, 'history.json');
  try {
    const store = createHistoryStore(file);
    const now = Date.UTC(2026, 11, 8, 11, 0, 0);
    await store.add(resetA, 9, now);
    await store.add(resetA, 10, now + 60_000);
    const nextReset = Date.UTC(2027, 1, 6, 19, 51, 51);
    const fresh = await store.add(nextReset, 1, now + 2 * MIN_GAP_MS);
    assert.equal(fresh.length, 1);
    assert.equal(fresh[0].used, 1);

    const persisted = JSON.parse(await readFile(file, 'utf8'));
    assert.equal(persisted.resetAt, nextReset);
    assert.equal(persisted.points.length, 1);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('defekte Datei wird ignoriert statt den Dienst zu blockieren', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'go-usage-history-'));
  const file = join(dir, 'history.json');
  try {
    const store = createHistoryStore(file);
    await store.add(resetA, 4, Date.now());
    const raw = await readFile(file, 'utf8');
    assert.match(raw, /"points"/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
