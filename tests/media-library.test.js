// The server's media list: when it scans, and how lengths read in the
// background reach it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { MediaLibrary } from '../server/media.js';

const file = (name) => ({ path: `/m/${name}`, name, type: 'video', size: 1, mtime: 1 });
const flush = () => new Promise((r) => { setImmediate(r); });

test('empty folders are scanned once, not on every request', async () => {
  let scans = 0, changes = 0;
  const lib = new MediaLibrary({ getFolders: () => [], scan: async () => { scans++; return []; }, onChange: () => { changes++; } });
  await Promise.all([lib.list(), lib.list(), lib.list()]);
  assert.equal(scans, 1, 'the first requests share a scan');
  await lib.list();
  assert.equal(scans, 1);
  assert.equal(changes, 1);
  await lib.rescan();
  assert.equal(scans, 2, 'a refresh always scans');
});

test('a slow older scan does not replace the result of a newer one', async () => {
  const waiting = [];
  const lib = new MediaLibrary({ getFolders: () => [], scan: () => new Promise((r) => { waiting.push(r); }), probe: async () => false });
  const old = lib.rescan(), fresh = lib.rescan();
  waiting[1]([file('new.mp4')]);
  await fresh;
  waiting[0]([file('old.mp4')]);
  await old;
  assert.deepEqual((await lib.list()).map((f) => f.name), ['new.mp4']);
});

test('a rescan during a length probe still gets every length', async () => {
  const disk = ['a.mp4', 'broken.mp4'];
  const probed = [];
  const gates = [];
  const key = (f) => `${f.path}|${f.size}|${f.mtime}`;
  let saved = 0, changes = 0;
  const lib = new MediaLibrary({
    getFolders: () => [],
    scan: async () => disk.map(file), // new objects on every scan, like the real one
    probe: async (files, cache) => {
      probed.push(files.map((f) => f.name));
      await new Promise((r) => { gates.push(r); });
      for (const f of files) { f.duration = f.name === 'broken.mp4' ? null : 5000; cache[key(f)] = f.duration; }
      return true;
    },
    saveDurations: () => { saved++; },
    onChange: () => { changes++; },
  });
  await lib.rescan();
  disk.push('b.mp4');
  const list = await lib.rescan();
  assert.deepEqual(probed, [['a.mp4', 'broken.mp4']], 'one probe at a time');
  changes = 0;
  gates[0]();
  await flush();
  assert.equal(lib.files.find((f) => f.name === 'a.mp4').duration, 5000);
  assert.notEqual(lib.files, list, 'a new list, so plans made without the lengths are redone');
  assert.deepEqual(probed[1], ['b.mp4']);
  gates[1]();
  await flush();
  assert.equal(lib.files.find((f) => f.name === 'b.mp4').duration, 5000);
  assert.equal(lib.files.find((f) => f.name === 'broken.mp4').duration, null);
  assert.equal(probed.length, 2, 'the unreadable file is not tried again');
  assert.deepEqual([saved, changes], [2, 2]);
});
