// Thin wrapper around obs-websocket-js (OBS WebSocket v5).
import OBSWebSocket from 'obs-websocket-js';
import { EventEmitter } from 'node:events';

export const FILTER_PREFIX = 'tl_';

// OBS stores colours as 0xAABBGGRR. '#rrggbb' or '#rrggbbaa' → that integer.
export function hexToObsColor(hex) {
  const h = String(hex || '').replace('#', '');
  if (!/^[0-9a-f]{6}([0-9a-f]{2})?$/i.test(h)) return 0xffffffff;
  const r = parseInt(h.slice(0, 2), 16), g = parseInt(h.slice(2, 4), 16), b = parseInt(h.slice(4, 6), 16);
  const a = h.length === 8 ? parseInt(h.slice(6, 8), 16) : 255;
  return ((a << 24) | (b << 16) | (g << 8) | r) >>> 0;
}
const MONITOR = {
  none: 'OBS_MONITORING_TYPE_NONE',
  monitorOnly: 'OBS_MONITORING_TYPE_MONITOR_ONLY',
  monitorAndOutput: 'OBS_MONITORING_TYPE_MONITOR_AND_OUTPUT',
};

const RECONNECT_MS = 3000;

// Events: 'status' (connection / stream state changed), 'connected' (a new
// connection to OBS is up: nothing sent before it can be relied on).
export class ObsBridge extends EventEmitter {
  constructor() {
    super();
    this.connected = false;
    this.streaming = false;
    this.config = null;
    this.reconnectTimer = null;
    this.lastError = null;
    this.pending = new Set(); // reject functions of the requests in flight
    this.obs = this.openSocket();
  }

  // Every connection attempt gets its own socket, and a socket that is no
  // longer the current one is ignored: closing it on purpose is not a drop,
  // and an attempt overtaken by a newer one cannot touch the state.
  openSocket() {
    const obs = new OBSWebSocket();
    this.socketClosed = false;
    obs.on('ConnectionClosed', () => {
      if (this.obs !== obs) return;
      this.socketClosed = true;
      const dropped = this.connected;
      this.setDown();
      if (!dropped) return; // a failed attempt is reported by connect()
      this.emit('status', this.status());
      this.scheduleReconnect();
    });
    obs.on('ConnectionError', (err) => {
      if (this.obs === obs) this.lastError = err?.message || String(err);
    });
    obs.on('StreamStateChanged', (data) => {
      if (this.obs !== obs) return;
      const state = data.outputState || '';
      this.streaming = !!data.outputActive;
      this.streamStarting = state === 'OBS_WEBSOCKET_OUTPUT_STARTING';
      let streamError = null;
      if (state === 'OBS_WEBSOCKET_OUTPUT_STOPPED' && this.wasStarting) {
        streamError = 'OBS could not start the stream. Check the stream server and key in OBS Settings → Stream.';
      }
      this.wasStarting = this.streamStarting;
      this.emit('status', { ...this.status(), ...(streamError ? { streamError } : {}) });
    });
    return obs;
  }

  // Not connected: nothing is known about the stream any more, and requests
  // in flight will never be answered (the library leaves them hanging, which
  // would block the playout loop for good).
  setDown() {
    this.connected = false;
    this.streaming = false;
    this.streamStarting = false;
    this.wasStarting = false;
    const pending = [...this.pending];
    this.pending.clear();
    for (const reject of pending) reject(new Error('OBS connection closed'));
  }

  // Close the current socket on purpose and put a fresh one in its place.
  async replaceSocket() {
    const old = this.obs;
    const was = this.connected;
    this.obs = this.openSocket();
    this.setDown();
    if (was) this.emit('status', this.status());
    try { await old.disconnect(); } catch { /* ignore */ }
  }

  status() {
    return { connected: this.connected, streaming: this.streaming, starting: !!this.streamStarting, error: this.lastError };
  }

  scheduleReconnect() {
    if (this.reconnectTimer || !this.config) return;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connect(this.config).catch(() => {});
    }, RECONNECT_MS);
  }

  cancelReconnect() {
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
  }

  async connect({ host, port, password }) {
    this.config = { host, port, password };
    this.cancelReconnect();
    this.replaceSocket(); // the old one closes in the background
    const obs = this.obs;
    try {
      await obs.connect(`ws://${host}:${port}`, password || undefined, { rpcVersion: 1 });
      if (this.obs !== obs) throw new Error('replaced by a newer connection');
      const st = await this.request(obs, 'GetStreamStatus');
      if (this.obs !== obs) throw new Error('replaced by a newer connection');
      if (this.socketClosed) throw new Error('OBS connection closed');
      this.connected = true;
      this.lastError = null;
      this.streaming = !!st.outputActive;
      this.emit('connected');
      this.emit('status', this.status());
      return this.status();
    } catch (err) {
      if (this.obs !== obs) throw err; // the newer attempt owns the state now
      this.replaceSocket();
      this.lastError = err?.message || String(err);
      this.emit('status', this.status());
      this.scheduleReconnect();
      throw err;
    }
  }

  async disconnect() {
    this.config = null;
    this.cancelReconnect();
    await this.replaceSocket();
  }

  async testConnection({ host, port, password }) {
    const probe = new OBSWebSocket();
    try {
      await probe.connect(`ws://${host}:${port}`, password || undefined, { rpcVersion: 1 });
      const scenes = await probe.call('GetSceneList');
      await probe.disconnect();
      return { ok: true, scenes: scenes.scenes.map((s) => s.sceneName).reverse() };
    } catch (err) {
      try { await probe.disconnect(); } catch { /* ignore */ }
      return { ok: false, error: err?.message || String(err) };
    }
  }

  ensure() {
    if (!this.connected) throw new Error('OBS is not connected');
  }

  call(name, args) { this.ensure(); return this.request(this.obs, name, args); }

  // A request that fails when the connection goes away before the answer.
  request(obs, name, args) {
    return new Promise((resolve, reject) => {
      this.pending.add(reject);
      const done = (settle) => (value) => { this.pending.delete(reject); settle(value); };
      obs.call(name, args).then(done(resolve), done(reject));
    });
  }

  async getScenes() {
    const res = await this.call('GetSceneList');
    return res.scenes.map((s) => s.sceneName).reverse();
  }

  // Scene sources in the same top-to-bottom order OBS shows them.
  async getSceneSources(sceneName) {
    const res = await this.call('GetSceneItemList', { sceneName });
    const items = [...res.sceneItems].sort((a, b) => b.sceneItemIndex - a.sceneItemIndex);
    return items.map((it) => ({
      sceneItemId: it.sceneItemId,
      sourceName: it.sourceName,
      inputKind: it.inputKind || null,
      isGroup: !!it.isGroup,
      enabled: !!it.sceneItemEnabled,
      index: it.sceneItemIndex,
    }));
  }

  async startStream() { await this.call('StartStream'); }
  async stopStream() { await this.call('StopStream'); }

  async getStreamStatus() {
    const st = await this.call('GetStreamStatus');
    this.streaming = !!st.outputActive;
    return st;
  }

  async setItemEnabled(sceneName, sceneItemId, enabled) {
    await this.call('SetSceneItemEnabled', { sceneName, sceneItemId, sceneItemEnabled: enabled });
  }

  // Default file settings per input kind, merged with per-instance overrides.
  fileSettings(inputKind, filePath, mediaType) {
    const kind = inputKind || '';
    if (kind.startsWith('ffmpeg_source')) return { is_local_file: true, local_file: filePath, looping: false, restart_on_activate: true, clear_on_media_end: true };
    if (kind.startsWith('image_source')) return { file: filePath };
    if (kind.startsWith('vlc_source')) return { playlist: [{ hidden: false, selected: false, value: filePath }], loop: false };
    // obs-mpv "mpv Media" source: same playlist shape as VLC. always_play keeps
    // the plugin from restarting playback when this app shows/hides the item,
    // which would discard the seek done right after loading.
    if (kind.startsWith('obs_mpv_source')) return { playlist: [{ hidden: false, selected: false, value: filePath }], loop: false, playback_behavior: 'always_play' };
    if (kind.startsWith('browser_source')) return { is_local_file: true, local_file: filePath };
    if (kind.startsWith('slideshow')) return { files: [{ hidden: false, selected: false, value: filePath }] };
    return mediaType === 'image' ? { file: filePath } : { is_local_file: true, local_file: filePath };
  }

  async loadMedia(sourceName, inputKind, filePath, mediaType, overrides = {}) {
    const settings = { ...this.fileSettings(inputKind, filePath, mediaType), ...overrides };
    await this.call('SetInputSettings', { inputName: sourceName, inputSettings: settings, overlay: true });
    await this.restartMedia(sourceName, inputKind);
  }

  // MPV instance: a URL (YouTube video / playlist, stream) or file played by
  // the obs-mpv "mpv Media" source. always_play keeps show/hide from
  // restarting playback (this app toggles the item itself).
  async loadMpv(sourceName, inputKind, mpv = {}, overrides = {}) {
    const settings = {
      playlist: [{ hidden: false, selected: false, value: String(mpv.url || '') }],
      loop: !!mpv.loop,
      shuffle: !!mpv.shuffle,
      yt_quality: mpv.quality || '1080',
      playback_behavior: 'always_play',
      ...overrides,
    };
    await this.call('SetInputSettings', { inputName: sourceName, inputSettings: settings, overlay: true });
    await this.restartMedia(sourceName, inputKind);
  }

  async loadBrowser(sourceName, browser = {}, overrides = {}) {
    const settings = {
      is_local_file: false,
      url: browser.url || 'about:blank',
      width: Number(browser.width) || 1920,
      height: Number(browser.height) || 1080,
      fps_custom: !!browser.fps,
      ...(browser.fps ? { fps: Number(browser.fps) } : {}),
      css: browser.css ?? '',
      shutdown: !!browser.shutdown,
      restart_when_active: !!browser.restartWhenActive,
      reroute_audio: !!browser.rerouteAudio,
      ...overrides,
    };
    await this.call('SetInputSettings', { inputName: sourceName, inputSettings: settings, overlay: true });
    if (browser.restartWhenActive) {
      try { await this.call('PressInputPropertiesButton', { inputName: sourceName, propertyName: 'refreshnocache' }); } catch { /* ignore */ }
    }
  }

  // Text sources: GDI+ (Windows) or FreeType 2.
  async loadText(sourceName, inputKind, text = {}, overrides = {}) {
    const kind = inputKind || '';
    const font = {
      face: text.fontFace || 'Arial',
      size: Number(text.fontSize) || 72,
      flags: (text.bold ? 1 : 0) | (text.italic ? 2 : 0),
      style: text.bold && text.italic ? 'Bold Italic' : text.bold ? 'Bold' : text.italic ? 'Italic' : 'Regular',
    };
    const color = hexToObsColor(text.color || '#ffffff');
    let settings;
    if (kind.startsWith('text_ft2')) {
      settings = { text: text.text || '', font, color1: color, color2: color, ...overrides };
    } else {
      settings = { text: text.text || '', font, color, align: text.align || 'left', ...overrides };
    }
    await this.call('SetInputSettings', { inputName: sourceName, inputSettings: settings, overlay: true });
  }

  // Point an image source at a file (the Video Instance's bug).
  async setImageFile(sourceName, file) {
    await this.call('SetInputSettings', { inputName: sourceName, inputSettings: { file }, overlay: true });
  }

  // Change the text of a text source (countdown ticks, programme titles),
  // and its font when one is given ({ face, size, style, flags }).
  async setText(sourceName, text, font = null) {
    const inputSettings = font ? { text, font } : { text };
    await this.call('SetInputSettings', { inputName: sourceName, inputSettings, overlay: true });
  }

  isTextKind(inputKind) { return (inputKind || '').startsWith('text_'); }

  isMediaKind(inputKind) {
    const k = inputKind || '';
    return k.startsWith('ffmpeg_source') || k.startsWith('vlc_source') || k.startsWith('obs_mpv_source');
  }

  async restartMedia(sourceName, inputKind) {
    if (!this.isMediaKind(inputKind)) return;
    try { await this.call('TriggerMediaInputAction', { inputName: sourceName, mediaAction: 'OBS_WEBSOCKET_MEDIA_INPUT_ACTION_RESTART' }); } catch { /* ignore */ }
  }

  async stopMedia(sourceName, inputKind) {
    if (!this.isMediaKind(inputKind)) return;
    try { await this.call('TriggerMediaInputAction', { inputName: sourceName, mediaAction: 'OBS_WEBSOCKET_MEDIA_INPUT_ACTION_STOP' }); } catch { /* ignore */ }
  }

  // Current media state of a source, or null when OBS cannot report it.
  async mediaStatus(sourceName) {
    try { return await this.call('GetMediaInputStatus', { inputName: sourceName }); } catch { return null; }
  }

  async seek(sourceName, ms) {
    try { await this.call('SetMediaInputCursor', { inputName: sourceName, mediaCursor: Math.max(0, Math.floor(ms)) }); return true; } catch { return false; }
  }

  // Seek once the media is actually playing (opening a file takes a moment and
  // a cursor set before that is discarded). `targetAt(now)` gives the wanted
  // cursor for the current wall-clock time so the seek stays in sync.
  async seekWhenPlaying(sourceName, targetAt, { tries = 16, intervalMs = 250 } = {}) {
    for (let i = 0; i < tries; i++) {
      if (!this.connected) return false;
      let st;
      try { st = await this.call('GetMediaInputStatus', { inputName: sourceName }); } catch { return false; }
      if (st.mediaState === 'OBS_MEDIA_STATE_PLAYING' || st.mediaState === 'OBS_MEDIA_STATE_PAUSED') {
        const want = Math.max(0, Math.floor(targetAt(Date.now())));
        if (st.mediaDuration && want >= st.mediaDuration) return false;
        if (Math.abs((st.mediaCursor || 0) - want) < 700) return true;
        // Seek exactly once: OBS lands on the nearest keyframe before the
        // target, so re-seeking would only push the cursor further back.
        await this.seek(sourceName, want);
        await new Promise((r) => setTimeout(r, intervalMs));
        try {
          const after = await this.call('GetMediaInputStatus', { inputName: sourceName });
          const landed = after.mediaCursor || 0;
          const behind = targetAt(Date.now()) - landed;
          if (behind > 1500) console.info(`seek ${sourceName}: landed ${Math.round(behind / 1000)}s early (keyframe)`);
          return landed > want * 0.25;
        } catch { return false; }
      }
      if (st.mediaState === 'OBS_MEDIA_STATE_ERROR' || st.mediaState === 'OBS_MEDIA_STATE_ENDED') return false;
      await new Promise((r) => setTimeout(r, intervalMs));
    }
    return false;
  }

  async applyAudio(sourceName, audio) {
    if (!audio) return;
    if (audio.volumeDb != null && Number.isFinite(Number(audio.volumeDb))) {
      try { await this.call('SetInputVolume', { inputName: sourceName, inputVolumeDb: Number(audio.volumeDb) }); } catch { /* not an audio source */ }
    }
    if (audio.muted != null) {
      try { await this.call('SetInputMute', { inputName: sourceName, inputMuted: !!audio.muted }); } catch { /* ignore */ }
    }
    if (audio.monitor && MONITOR[audio.monitor]) {
      try { await this.call('SetInputAudioMonitorType', { inputName: sourceName, monitorType: MONITOR[audio.monitor] }); } catch { /* ignore */ }
    }
  }

  // Replace the app-managed filters (prefixed tl_) on a source.
  async applyFilters(sourceName, filters = []) {
    await this.clearFilters(sourceName);
    let i = 0;
    for (const f of filters) {
      if (!f || f.enabled === false || !f.kind) continue;
      const filterName = `${FILTER_PREFIX}${i++}_${f.kind}`;
      try {
        await this.call('CreateSourceFilter', { sourceName, filterName, filterKind: f.kind, filterSettings: f.settings || {} });
      } catch (err) {
        console.warn(`filter ${f.kind} on ${sourceName}: ${err.message}`);
      }
    }
  }

  async clearFilters(sourceName) {
    let list;
    try { list = (await this.call('GetSourceFilterList', { sourceName })).filters; } catch { return; }
    for (const f of list) {
      if (!f.filterName.startsWith(FILTER_PREFIX)) continue;
      try { await this.call('RemoveSourceFilter', { sourceName, filterName: f.filterName }); } catch { /* ignore */ }
    }
  }

  async applyTransform(sceneName, sceneItemId, t) {
    if (!t || !t.enabled) return;
    const tr = {};
    if (t.positionX != null) tr.positionX = Number(t.positionX);
    if (t.positionY != null) tr.positionY = Number(t.positionY);
    if (t.scale != null) { tr.scaleX = Number(t.scale) / 100; tr.scaleY = Number(t.scale) / 100; }
    if (t.rotation != null) tr.rotation = Number(t.rotation);
    for (const k of ['cropLeft', 'cropTop', 'cropRight', 'cropBottom']) if (t[k] != null) tr[k] = Number(t[k]);
    if (!Object.keys(tr).length) return;
    try { await this.call('SetSceneItemTransform', { sceneName, sceneItemId, sceneItemTransform: tr }); } catch (err) { console.warn('transform:', err.message); }
  }
}
