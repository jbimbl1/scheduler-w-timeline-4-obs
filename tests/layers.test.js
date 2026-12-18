// Rebuilding the layers from an OBS scene: clips follow the source name.
import test from 'node:test';
import assert from 'node:assert/strict';
import { rebuildLayers } from '../server/scheduler.js';

const layer = (id, sourceName, sceneItemId, extra = {}) => ({ id, sourceName, sceneItemId, inputKind: 'ffmpeg_source', isGroup: false, color: null, autoHide: true, ...extra });
const source = (sourceName, sceneItemId) => ({ sourceName, sceneItemId, inputKind: 'ffmpeg_source', isGroup: false });
const clip = (id, layerId) => ({ id, layerId, start: 0, duration: 1 });
const ids = (r) => r.layers.map((l) => l.id);
const on = (r) => Object.fromEntries(r.clips.map((c) => [c.id, r.layers.find((l) => l.id === c.layerId).sourceName]));

test('a new source never takes over the clips of an old layer with its item id', () => {
  // scene change: "Web" happens to have the item id "Video" had
  const r = rebuildLayers({ layers: [layer('layer_1', 'Video', 1)], clips: [clip('a', 'layer_1')] }, [source('Web', 1)]);
  assert.deepEqual(r.clips, []);
  assert.equal(r.removed, 1);
  assert.notEqual(r.layers[0].id, 'layer_1');
});

test('a kept source keeps its id and settings, and no other layer shares it', () => {
  // "Video" was re-added in OBS (item 5) and a new source got item 1
  const schedule = { layers: [layer('layer_1', 'Video', 1, { color: '#123456', autoHide: false }), layer('layer_2', 'Logo', 2)], clips: [clip('a', 'layer_1'), clip('b', 'layer_2')] };
  const r = rebuildLayers(schedule, [source('New', 1), source('Video', 5), source('Logo', 2)]);
  assert.deepEqual(ids(r).slice(1), ['layer_1', 'layer_2']);
  assert.equal(new Set(ids(r)).size, 3);
  assert.deepEqual(on(r), { a: 'Video', b: 'Logo' });
  assert.equal(r.removed, 0);
  assert.deepEqual([r.layers[1].sceneItemId, r.layers[1].color, r.layers[1].autoHide], [5, '#123456', false]);
});

test('a source that is in the scene twice gets two layers', () => {
  const before = { layers: [layer('layer_1', 'Cam', 1)], clips: [clip('a', 'layer_1')] };
  const r = rebuildLayers(before, [source('Cam', 4), source('Cam', 7)]);
  assert.equal(r.layers[0].id, 'layer_1');
  assert.notEqual(r.layers[1].id, 'layer_1');
  assert.equal(r.clips[0].layerId, 'layer_1');
  // and syncing again, in another order, changes nothing
  const again = rebuildLayers({ layers: r.layers, clips: [clip('a', r.layers[0].id), clip('b', r.layers[1].id)] }, [source('Cam', 7), source('Cam', 4)]);
  assert.deepEqual(ids(again), [r.layers[1].id, 'layer_1']);
  assert.deepEqual(again.clips.map((c) => c.layerId), ['layer_1', r.layers[1].id]);
  // one of the two removed: its clips go to the one that is left
  const one = rebuildLayers({ layers: r.layers, clips: [clip('a', r.layers[0].id), clip('b', r.layers[1].id)] }, [source('Cam', 7)]);
  assert.equal(one.removed, 0);
  assert.deepEqual(on(one), { a: 'Cam', b: 'Cam' });
});

test('layers that already share an id (older schedules) are told apart', () => {
  const r = rebuildLayers({ layers: [layer('layer_1', 'Video', 5), layer('layer_1', 'New', 1)], clips: [clip('a', 'layer_1')] }, [source('New', 1), source('Video', 5)]);
  assert.equal(new Set(ids(r)).size, 2);
  assert.equal(r.layers[1].id, 'layer_1');
  assert.deepEqual(on(r), { a: 'Video' });
});

test('clips of sources that are gone are dropped and counted', () => {
  const r = rebuildLayers({ layers: [layer('x', 'A', 1), layer('y', 'B', 2)], clips: [clip('a', 'x'), clip('b', 'y'), clip('c', 'y')] }, [source('A', 1)]);
  assert.deepEqual(r.clips.map((c) => c.id), ['a']);
  assert.equal(r.removed, 2);
});
