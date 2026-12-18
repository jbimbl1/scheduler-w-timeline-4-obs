// Connection handling of ObsBridge with the WebSocket library stubbed out and
// the clock mocked: when it reconnects, and above all when it does not.
import test from 'node:test';
import assert from 'node:assert/strict';
import OBSWebSocket from 'obs-websocket-js';
import { ObsBridge } from '../server/obs.js';

const CFG = { host: '127.0.0.1', port: 1, password: '' };
const flush = async () => { for (let i = 0; i < 30; i++) await Promise.resolve(); };

// Stubs the library's sockets. `net.up` = is OBS running, `net.attempts` =
// connect() calls so far, `net.open` = sockets OBS has open right now.
function fakeNetwork(t) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const net = { up: true, hold: null, attempts: 0, open: new Set(), answer: async () => ({ outputActive: false }) };
  const close = (sock) => { if (net.open.delete(sock)) sock.emit('ConnectionClosed', new Error('closed')); };
  net.drop = async () => { for (const s of [...net.open]) close(s); await flush(); };
  net.wait = async (ms) => { t.mock.timers.tick(ms); await flush(); };
  t.mock.method(OBSWebSocket.prototype, 'connect', async function connect() {
    net.attempts++;
    if (!net.up) { this.emit('ConnectionClosed', new Error('refused')); throw new Error('refused'); }
    net.open.add(this);
    if (net.hold) await net.hold;
    if (!net.open.has(this)) throw new Error('closed while connecting');
  });
  t.mock.method(OBSWebSocket.prototype, 'disconnect', async function disconnect() { await null; close(this); });
  t.mock.method(OBSWebSocket.prototype, 'call', (name) => net.answer(name));
  return net;
}

test('connecting again on purpose does not start a reconnect loop', async (t) => {
  const net = fakeNetwork(t);
  const obs = new ObsBridge();
  await obs.connect(CFG);
  await obs.connect(CFG);
  await flush();
  for (let i = 0; i < 5; i++) await net.wait(3000);
  assert.equal(net.attempts, 2);
  assert.equal(net.open.size, 1, 'the first connection was closed');
  assert.equal(obs.connected, true);
});

test('a real drop is retried every 3 s until OBS is back', async (t) => {
  const net = fakeNetwork(t);
  const obs = new ObsBridge();
  let connected = 0;
  obs.on('connected', () => { connected++; });
  await obs.connect(CFG);
  net.up = false;
  await net.drop();
  assert.equal(obs.connected, false);
  for (let i = 0; i < 4; i++) await net.wait(3000);
  assert.equal(net.attempts, 5, 'one try per 3 s, failed tries included');
  net.up = true;
  await net.wait(3000);
  assert.equal(obs.connected, true);
  for (let i = 0; i < 4; i++) await net.wait(3000);
  assert.equal(net.attempts, 6, 'no more tries once connected');
  assert.equal(connected, 2, 'the connected event fires for every new connection');
});

test('connect() while a retry is pending replaces the retry', async (t) => {
  const net = fakeNetwork(t);
  const obs = new ObsBridge();
  net.up = false;
  await assert.rejects(obs.connect(CFG));
  net.up = true;
  await obs.connect(CFG);
  for (let i = 0; i < 3; i++) await net.wait(3000);
  assert.equal(net.attempts, 2);
  assert.equal(obs.connected, true);
});

test('overlapping connects: the newest wins and nothing keeps retrying', async (t) => {
  const net = fakeNetwork(t);
  const obs = new ObsBridge();
  let release;
  net.hold = new Promise((r) => { release = r; });
  const first = obs.connect(CFG).then(() => 'ok', () => 'failed');
  await flush();
  net.hold = null;
  const second = obs.connect({ ...CFG, port: 2 }).then(() => 'ok', () => 'failed');
  await flush();
  release();
  assert.deepEqual([await first, await second], ['failed', 'ok']);
  for (let i = 0; i < 3; i++) await net.wait(3000);
  assert.equal(net.attempts, 2);
  assert.equal(net.open.size, 1);
  assert.equal(obs.connected, true);
  // and the surviving one is still watched
  await net.drop();
  assert.equal(obs.connected, false);
  await net.wait(3000);
  assert.equal(obs.connected, true);
});

test('a lost connection clears the stream state and fails the requests in flight', async (t) => {
  const net = fakeNetwork(t);
  const obs = new ObsBridge();
  await obs.connect(CFG);
  const [sock] = net.open;
  sock.emit('StreamStateChanged', { outputActive: true, outputState: 'OBS_WEBSOCKET_OUTPUT_STARTED' });
  assert.equal(obs.status().streaming, true);
  sock.emit('StreamStateChanged', { outputActive: true, outputState: 'OBS_WEBSOCKET_OUTPUT_STARTING' });
  assert.equal(obs.status().starting, true);

  net.answer = () => new Promise(() => {}); // the library never settles these
  let failed = null;
  obs.call('SetInputSettings', {}).catch((err) => { failed = err; });
  let last = null;
  obs.on('status', (st) => { last = st; });
  await net.drop();
  assert.equal(last.streaming, false);
  assert.equal(last.starting, false);
  assert.ok(failed, 'the caller is not left waiting forever');
});
