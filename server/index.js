import express from 'express';
import http from 'node:http';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { load, save, DEFAULT_CONFIG, DEFAULT_SCHEDULE, DEFAULT_TEMPLATES } from './store.js';
import { MediaLibrary, isInsideFolders, probeDuration } from './media.js';
import { ObsBridge } from './obs.js';
import { Scheduler, pruneSchedule, rebuildLayers } from './scheduler.js';
import { CaptionRunner, sanitizeCaptions, cleanTitle, splitArtistTitle } from './captions.js';
import { probeUrl } from './ytdlp.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 3000);

let config = load('config', DEFAULT_CONFIG);
config.captions = sanitizeCaptions(config.captions);
let schedule = load('schedule', DEFAULT_SCHEDULE);
let templates = load('templates', DEFAULT_TEMPLATES);
const durationCache = load('durations', {});
const library = new MediaLibrary({
  getFolders: () => config.mediaFolders || [],
  durations: durationCache,
  saveDurations: () => save('durations', durationCache),
  onChange: () => broadcast({ type: 'media', count: library.files.length }),
});

const obs = new ObsBridge();
const captions = new CaptionRunner({ obs, getScene: () => config.scene });
const scheduler = new Scheduler({
  obs,
  getSchedule: () => schedule,
  getScene: () => config.scene,
  getMedia: () => library.files,
  onPlayout: (active) => broadcast({ type: 'playout', active }),
  captions,
  getCaptions: () => config.captions,
});

const app = express();
app.use(express.json({ limit: '10mb' }));
app.use(express.static(path.join(__dirname, '..', 'public')));
app.use('/shared', express.static(path.join(__dirname, '..', 'shared')));

const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/ws' });
wss.on('error', () => {}); // listen errors are handled on `server` below

function broadcast(msg) {
  const data = JSON.stringify(msg);
  for (const client of wss.clients) {
    if (client.readyState === 1) client.send(data);
  }
}

wss.on('connection', (ws) => {
  ws.send(JSON.stringify({ type: 'status', ...obs.status() }));
  ws.send(JSON.stringify({ type: 'playout', active: scheduler.activeState() }));
});

obs.on('status', (st) => broadcast({ type: 'status', ...st }));
// OBS may have been restarted: send it everything that should be playing again
obs.on('connected', () => { scheduler.reset(); captions.reset(); });

// ---------- helpers ----------
const ok = (res, data = {}) => res.json({ ok: true, ...data });
const fail = (res, err, code = 400) => res.status(code).json({ ok: false, error: err?.message || String(err) });

async function connectObs() {
  if (!config.setupComplete) return;
  try {
    await obs.connect(config.obs);
    console.log(`OBS connected at ${config.obs.host}:${config.obs.port}`);
  } catch (err) {
    console.warn(`OBS connect failed: ${err.message} (will retry)`);
  }
}

// Rebuild layers from the OBS scene, keeping clips attached by source name.
async function syncLayers() {
  const sources = await obs.getSceneSources(config.scene);
  const { layers, clips, removed } = rebuildLayers(schedule, sources);
  schedule = { layers, clips };
  save('schedule', schedule);
  scheduler.reset();
  captions.reset();
  broadcast({ type: 'schedule', schedule });
  return { schedule, removed };
}

// ---------- config ----------
app.get('/api/config', (req, res) => ok(res, { config }));

app.post('/api/config', async (req, res) => {
  const body = req.body || {};
  const next = {
    obs: {
      host: String(body.obs?.host || '127.0.0.1').trim(),
      port: Number(body.obs?.port || 4455),
      password: String(body.obs?.password ?? ''),
    },
    scene: String(body.scene || ''),
    mediaFolders: (body.mediaFolders || []).map((f) => String(f).trim()).filter(Boolean),
    captions: sanitizeCaptions(body.captions ?? config.captions),
    setupComplete: true,
  };
  const sceneChanged = next.scene !== config.scene;
  const obsChanged = ['host', 'port', 'password'].some((k) => String(next.obs[k]) !== String(config.obs?.[k] ?? ''));
  config = next;
  save('config', config);
  // reconnecting restarts what is playing, so only when there is a reason to
  if (obsChanged || !obs.connected) await connectObs();
  await library.rescan();
  if (obs.connected && (sceneChanged || schedule.layers.length === 0) && config.scene) {
    try { await syncLayers(); } catch (err) { console.warn('sync after config:', err.message); }
  }
  ok(res, { config, status: obs.status() });
});

// MPV instance: title / artist / length of a URL via yt-dlp. Playlists also
// list every song (url, title, artist, length) for playlist mode.
app.post('/api/mpv/probe', async (req, res) => {
  try { ok(res, await probeUrl(String(req.body?.url || '').trim(), { patterns: config.captions?.cleanupPatterns })); } catch (err) { fail(res, err); }
});

// Preview of the music caption title cleanup for the settings form.
app.post('/api/captions/preview', (req, res) => {
  const { title, patterns } = req.body || {};
  const list = sanitizeCaptions({ cleanupPatterns: patterns }).cleanupPatterns;
  const cleaned = cleanTitle(String(title || ''), list);
  ok(res, { cleaned, ...splitArtistTitle(cleaned) });
});

app.post('/api/fs/check', (req, res) => {
  const p = String(req.body?.path || '');
  try {
    const st = fs.statSync(p);
    ok(res, { exists: st.isDirectory(), path: path.resolve(p) });
  } catch {
    ok(res, { exists: false });
  }
});

// ---------- OBS ----------
app.post('/api/obs/test', async (req, res) => {
  const { host, port, password } = req.body || {};
  const result = await obs.testConnection({ host: host || '127.0.0.1', port: Number(port || 4455), password: password || '' });
  res.json(result);
});

app.get('/api/obs/status', async (req, res) => {
  try {
    if (obs.connected) await obs.getStreamStatus();
  } catch { /* fall through to cached */ }
  ok(res, obs.status());
});

app.get('/api/obs/scenes', async (req, res) => {
  try { ok(res, { scenes: await obs.getScenes() }); } catch (err) { fail(res, err); }
});

app.get('/api/obs/sources', async (req, res) => {
  try { ok(res, { sources: await obs.getSceneSources(String(req.query.scene || config.scene)) }); } catch (err) { fail(res, err); }
});

app.post('/api/obs/stream', async (req, res) => {
  try {
    if (req.body?.action === 'start') await obs.startStream();
    else if (req.body?.action === 'stop') await obs.stopStream();
    else throw new Error('action must be start or stop');
    ok(res, obs.status());
  } catch (err) { fail(res, err); }
});

// ---------- media ----------
app.get('/api/media', async (req, res) => {
  const media = req.query.refresh === '1' ? await library.rescan() : await library.list();
  ok(res, { media, folders: config.mediaFolders });
});

// On-demand length of one file (used when a card is dropped before the
// background probe reached that file).
app.get('/api/media/duration', async (req, res) => {
  const p = String(req.query.path || '');
  if (!p || !isInsideFolders(p, config.mediaFolders)) return res.status(403).json({ ok: false, error: 'outside media folders' });
  const entry = library.files.find((m) => m.path === p);
  if (entry && entry.duration != null) return ok(res, { duration: entry.duration });
  const ms = await probeDuration(p);
  if (entry) { entry.duration = ms; durationCache[`${entry.path}|${entry.size}|${Math.round(entry.mtime)}`] = ms; save('durations', durationCache); }
  ok(res, { duration: ms });
});

app.get('/api/media/file', (req, res) => {
  const p = String(req.query.path || '');
  if (!p || !isInsideFolders(p, config.mediaFolders)) return res.status(403).end();
  res.sendFile(path.resolve(p));
});

// ---------- schedule ----------
app.get('/api/schedule', (req, res) => ok(res, { schedule }));

app.put('/api/schedule', (req, res) => {
  const body = req.body || {};
  const clips = Array.isArray(body.clips) ? body.clips : schedule.clips;
  const layers = Array.isArray(body.layers) ? body.layers : schedule.layers;
  schedule = pruneSchedule({ layers, clips }, Date.now());
  save('schedule', schedule);
  broadcast({ type: 'schedule', schedule, origin: body.origin || null });
  ok(res, { schedule });
});

app.post('/api/schedule/sync', async (req, res) => {
  try { ok(res, await syncLayers()); } catch (err) { fail(res, err); }
});

// ---------- templates ----------
app.get('/api/templates', (req, res) => ok(res, { templates: templates.templates }));

app.put('/api/templates', (req, res) => {
  templates = { templates: Array.isArray(req.body?.templates) ? req.body.templates : [] };
  save('templates', templates);
  broadcast({ type: 'templates', templates: templates.templates });
  ok(res, { templates: templates.templates });
});

// SPA fallback
app.get(/^\/(?!api\/).*/, (req, res) => {
  res.sendFile(path.join(__dirname, '..', 'public', 'index.html'));
});

// Open the UI in the default browser (Windows / macOS / Linux). Set
// NO_BROWSER=1 to skip, e.g. when running headless or as a service.
function openBrowser(url) {
  if (process.env.NO_BROWSER) return;
  const [cmd, args] = process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url]]
    : process.platform === 'darwin' ? ['open', [url]]
    : ['xdg-open', [url]];
  import('node:child_process').then(({ spawn }) => {
    try {
      const child = spawn(cmd, args, { stdio: 'ignore', detached: true, windowsHide: true });
      child.on('error', () => {});
      child.unref();
    } catch { /* no browser available: the URL is printed above */ }
  });
}

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.log(`Port ${PORT} is already in use: the scheduler is probably already running. Opening http://localhost:${PORT}`);
    console.log('(Set PORT=… to run on another port.)');
    openBrowser(`http://localhost:${PORT}`);
    setTimeout(() => process.exit(0), 1500);
    return;
  }
  throw err;
});

server.listen(PORT, async () => {
  console.log(`Scheduler w/ Timeline for OBS running at http://localhost:${PORT}`);
  console.log('Keep this window open while scheduling. Press Ctrl+C to stop.');
  openBrowser(`http://localhost:${PORT}`);
  await connectObs();
  await library.rescan();
  scheduler.start();
});
