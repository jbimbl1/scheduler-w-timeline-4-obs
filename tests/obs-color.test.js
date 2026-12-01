import test from 'node:test';
import assert from 'node:assert/strict';
import { hexToObsColor } from '../server/obs.js';

test('hexToObsColor packs #rrggbb into OBS 0xAABBGGRR', () => {
  assert.equal(hexToObsColor('#ffffff'), 0xffffffff);
  assert.equal(hexToObsColor('#ff0000'), 0xff0000ff);
  assert.equal(hexToObsColor('#00ff00'), 0xff00ff00);
  assert.equal(hexToObsColor('#0000ff'), 0xffff0000);
  assert.equal(hexToObsColor('#00000080'), 0x80000000);
  assert.equal(hexToObsColor('garbage'), 0xffffffff);
});
