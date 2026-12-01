// yt-dlp lookups for MPV instances: title, artist and length of a URL.
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { cleanTitle, splitArtistTitle, DEFAULT_CLEANUP } from './captions.js';

// Where yt-dlp may live. Windows: the obs-mpv plugin folder (installed by its
// install script), the old per-user plugin folder, then PATH. macOS / Linux:
// the obs-mpv plugin folders, Homebrew / pipx / system locations, then PATH.
export function ytDlpCandidates(env = process.env, platform = process.platform) {
  const win = platform === 'win32';
  const exe = win ? 'yt-dlp.exe' : 'yt-dlp';
  const out = [];
  if (env.YTDLP_PATH) out.push(env.YTDLP_PATH);
  if (win) {
    if (env.ProgramData) out.push(path.join(env.ProgramData, 'obs-studio', 'plugins', 'obs-mpv', 'bin', '64bit', exe));
    if (env.APPDATA) out.push(path.join(env.APPDATA, 'obs-studio', 'plugins', 'obs-mpv', 'bin', '64bit', exe));
  } else if (env.HOME) {
    const cfg = platform === 'darwin'
      ? path.join(env.HOME, 'Library', 'Application Support', 'obs-studio')
      : path.join(env.XDG_CONFIG_HOME || path.join(env.HOME, '.config'), 'obs-studio');
    out.push(path.join(cfg, 'plugins', 'obs-mpv', 'bin', exe));
    out.push(path.join(env.HOME, '.local', 'bin', exe));
  }
  const dirs = String(env.PATH || env.Path || '').split(win ? ';' : ':');
  if (!win) dirs.push('/opt/homebrew/bin', '/usr/local/bin', '/usr/bin');
  for (const dir of dirs) {
    const d = dir.trim().replace(/^"|"$/g, '');
    if (d) out.push(path.join(d, exe));
  }
  return [...new Set(out)];
}

export function findYtDlp(env = process.env, exists = (p) => { try { return fs.statSync(p).isFile(); } catch { return false; } }, platform = process.platform) {
  return ytDlpCandidates(env, platform).find(exists) || null;
}

const toMs = (sec) => (Number.isFinite(Number(sec)) && Number(sec) > 0 ? Math.round(Number(sec) * 1000) : null);

// URL of one flat-playlist entry (YouTube gives `url`; fall back to the id).
export function entryUrl(e) {
  if (!e) return '';
  if (typeof e.url === 'string' && /^\w+:\/\//.test(e.url)) return e.url;
  if (typeof e.webpage_url === 'string' && e.webpage_url) return e.webpage_url;
  if (e.id && (!e.ie_key || /youtube/i.test(e.ie_key))) return `https://www.youtube.com/watch?v=${e.id}`;
  return String(e.url || '');
}

// Removed / private videos stay in a playlist as placeholders.
const UNAVAILABLE = /^\[(private|deleted|unavailable)( video)?\]$/i;

// Pure: one song's { title, artist } from a video's metadata. "Artist - Title"
// in the (cleaned) title wins; otherwise the artist/channel fields, with
// YouTube's auto-generated " - Topic" channel suffix dropped.
export function songInfo(e, patterns = DEFAULT_CLEANUP) {
  const raw = String(e?.track || e?.title || e?.fulltitle || '').trim();
  const fromTags = String(e?.artist || e?.creator || '').trim();
  const channel = String(e?.channel || e?.uploader || '').replace(/\s+-\s+Topic$/i, '').trim();
  if (e?.track && fromTags) return { title: cleanTitle(e.track, patterns) || String(e.track).trim(), artist: fromTags };
  const parts = splitArtistTitle(cleanTitle(raw, patterns));
  return { title: parts.title || raw, artist: parts.artist || fromTags || channel };
}

// Pure: yt-dlp's -J output → what the modal needs.
//   { kind: 'video'|'playlist', title, artist, duration (ms or null), entries,
//     items (playlists only): [{ url, title, artist, duration }] }
export function parseProbe(json, patterns = DEFAULT_CLEANUP) {
  if (!json || typeof json !== 'object') throw new Error('yt-dlp returned no information');
  if (json._type === 'playlist' && Array.isArray(json.entries)) {
    const entries = json.entries.filter(Boolean);
    let total = 0;
    let complete = entries.length > 0;
    for (const e of entries) {
      const ms = toMs(e.duration);
      if (ms == null) complete = false; else total += ms;
    }
    const items = entries
      .filter((e) => !UNAVAILABLE.test(String(e.title || '').trim()))
      .map((e) => ({ url: entryUrl(e), ...songInfo(e, patterns), duration: toMs(e.duration) }))
      .filter((it) => it.url);
    return {
      kind: 'playlist',
      title: String(json.title || '').trim(),
      artist: String(json.uploader || json.channel || '').trim(),
      duration: complete ? total : null,
      entries: entries.length,
      items,
    };
  }
  return {
    kind: 'video',
    ...songInfo(json, patterns),
    duration: toMs(json.duration),
    entries: 1,
  };
}

// Runs yt-dlp on the URL (metadata only, playlists not expanded per video).
export function probeUrl(url, { bin = findYtDlp(), timeoutMs = 90000, patterns = DEFAULT_CLEANUP } = {}) {
  if (!bin) return Promise.reject(new Error('yt-dlp not found (install the obs-mpv plugin with yt-dlp, put yt-dlp on PATH, or set YTDLP_PATH)'));
  if (!/^\w+:\/\//.test(url)) return Promise.reject(new Error('Enter a full URL (https://…)'));
  const args = ['--no-warnings', '--no-playlist-reverse', '--flat-playlist', '--skip-download', '-J', url];
  return new Promise((resolve, reject) => {
    execFile(bin, args, { timeout: timeoutMs, windowsHide: true, maxBuffer: 64 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) {
        const msg = String(stderr || err.message).split(/\r?\n/).filter(Boolean).pop() || 'yt-dlp failed';
        return reject(new Error(msg.replace(/^ERROR:\s*/i, '')));
      }
      try { resolve(parseProbe(JSON.parse(stdout), patterns)); } catch (e) { reject(new Error(`could not read yt-dlp output: ${e.message}`)); }
    });
  });
}
