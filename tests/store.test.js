import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { load } from '../server/store.js';

test('load: a damaged file is kept aside, a missing one is silently the default', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scheduler-store-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const warn = t.mock.method(console, 'warn', () => {});
  const fallback = { clips: [] };

  assert.deepEqual(load('schedule', fallback, dir), fallback);
  assert.equal(warn.mock.callCount(), 0);
  assert.deepEqual(fs.readdirSync(dir), []);

  fs.writeFileSync(path.join(dir, 'schedule.json'), '{"clips": [1, 2');
  assert.deepEqual(load('schedule', fallback, dir), fallback);
  assert.equal(warn.mock.callCount(), 1);
  const copy = fs.readdirSync(dir).find((f) => /^schedule\.corrupt-.+\.json$/.test(f));
  assert.equal(fs.readFileSync(path.join(dir, copy), 'utf8'), '{"clips": [1, 2');

  fs.writeFileSync(path.join(dir, 'schedule.json'), '{"clips": [1]}');
  assert.deepEqual(load('schedule', fallback, dir), { clips: [1] });
});
