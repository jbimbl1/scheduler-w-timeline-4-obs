import test from 'node:test';
import assert from 'node:assert/strict';
import { parseCountdown, formatCountdown, formatOf, countdownText } from '../shared/countdown.js';
import { Scheduler } from '../server/scheduler.js';

test('parseCountdown reads HH:MM:SS, MM:SS and SS', () => {
  assert.equal(parseCountdown('05:00'), 300000);
  assert.equal(parseCountdown('1:30:00'), 5400000);
  assert.equal(parseCountdown('45'), 45000);
  assert.equal(parseCountdown(' 90:00 '), 5400000);
  assert.ok(Number.isNaN(parseCountdown('')));
  assert.ok(Number.isNaN(parseCountdown('00:00')));
  assert.ok(Number.isNaN(parseCountdown('5m')));
  assert.ok(Number.isNaN(parseCountdown('1:2:3:4')));
});

test('formatCountdown rounds up and clamps at zero', () => {
  assert.equal(formatCountdown(300000, 'ms'), '05:00');
  assert.equal(formatCountdown(299500, 'ms'), '05:00');
  assert.equal(formatCountdown(299000, 'ms'), '04:59');
  assert.equal(formatCountdown(-5000, 'ms'), '00:00');
  assert.equal(formatCountdown(3725000, 'hms'), '01:02:05');
  assert.equal(formatCountdown(65000, 's'), '65');
  assert.equal(formatCountdown(0, 's'), '0');
});

test('format follows what was typed unless set', () => {
  assert.equal(formatOf('1:00:00'), 'hms');
  assert.equal(formatOf('05:00'), 'ms');
  assert.equal(formatOf('30'), 's');
  assert.equal(countdownText({ from: '05:00' }, 0, 61000), '03:59');
  assert.equal(countdownText({ from: '05:00', format: 'hms' }, 0, 0), '00:05:00');
  assert.equal(countdownText({ from: '05:00', format: 's' }, 0, 1000), '299');
  assert.equal(countdownText({ from: '10' }, 0, 20000), '0');
  // seek (razor split) counts as elapsed time
  assert.equal(countdownText({ from: '05:00' }, 0, 0, 60000), '04:00');
});

test('scheduler loads the countdown and rewrites the text once per second', async () => {
  const loads = [], texts = [];
  const obs = {
    connected: true,
    isMediaKind: () => false,
    loadText: async (name, kind, text) => { loads.push(text.text); },
    setText: async (name, text) => { texts.push(text); },
    applyAudio: async () => {}, applyFilters: async () => {}, applyTransform: async () => {},
    setItemEnabled: async () => {}, stopMedia: async () => {}, clearFilters: async () => {},
  };
  const t0 = 1_000_000;
  const schedule = {
    layers: [{ id: 'L1', sourceName: 'clock', inputKind: 'text_gdiplus_v3', sceneItemId: 1 }],
    clips: [{ id: 'c1', kind: 'countdown', layerId: 'L1', start: t0, duration: 5000, offset: 0, countdown: { from: '00:05' }, repeat: { type: 'none' }, settings: {} }],
  };
  const s = new Scheduler({ obs, getSchedule: () => schedule, getScene: () => 'Scene', log: { info() {}, warn() {}, error() {} } });
  await s.tick(t0);
  assert.deepEqual(loads, ['00:05']);
  await s.tick(t0 + 400);
  assert.deepEqual(texts, []);
  await s.tick(t0 + 1000);
  await s.tick(t0 + 1100);
  await s.tick(t0 + 4999);
  assert.deepEqual(texts, ['00:04', '00:01']);
  await s.tick(t0 + 5000); // card over → stopped, no more updates
  assert.deepEqual(texts, ['00:04', '00:01']);
});
