import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { parseProbe, ytDlpCandidates, findYtDlp, songInfo, entryUrl } from '../server/ytdlp.js';

test('parseProbe: single video splits "Artist - Title" and cleans the title', () => {
  const r = parseProbe({ title: 'Daft Punk - Get Lucky (Official Video)', duration: 248.5, uploader: 'DaftPunkVEVO', artist: 'Daft Punk' });
  assert.deepEqual(r, { kind: 'video', title: 'Get Lucky', artist: 'Daft Punk', duration: 248500, entries: 1 });
});

test('parseProbe: falls back to uploader and reports unknown duration', () => {
  const r = parseProbe({ title: 'Live stream', uploader: 'Someone', is_live: true });
  assert.equal(r.artist, 'Someone');
  assert.equal(r.duration, null);
});

test('parseProbe: playlist sums entry durations', () => {
  const r = parseProbe({ _type: 'playlist', title: 'Mix', uploader: 'DJ', entries: [{ duration: 60 }, { duration: 90.4 }, null] });
  assert.equal(r.kind, 'playlist');
  assert.equal(r.duration, 150400);
  assert.equal(r.entries, 2);
});

test('parseProbe: playlist with an unknown entry length has no total', () => {
  const r = parseProbe({ _type: 'playlist', title: 'Mix', entries: [{ duration: 60 }, { duration: null }] });
  assert.equal(r.duration, null);
  assert.equal(r.entries, 2);
});

test('parseProbe rejects garbage', () => {
  assert.throws(() => parseProbe(null));
});

test('findYtDlp: env override, plugin folder, then PATH', () => {
  const env = { YTDLP_PATH: 'D:\\tools\\yt-dlp.exe', ProgramData: 'C:\\ProgramData', APPDATA: 'C:\\Users\\u\\AppData\\Roaming', PATH: '"C:\\bin";C:\\other' };
  const c = ytDlpCandidates(env, 'win32');
  assert.equal(c[0], 'D:\\tools\\yt-dlp.exe');
  assert.equal(c[1], path.join('C:\\ProgramData', 'obs-studio', 'plugins', 'obs-mpv', 'bin', '64bit', 'yt-dlp.exe'));
  assert.ok(c.includes(path.join('C:\\bin', 'yt-dlp.exe')), 'PATH entry quotes stripped');
  const exists = (p) => p === path.join('C:\\other', 'yt-dlp.exe');
  assert.equal(findYtDlp(env, exists, 'win32'), path.join('C:\\other', 'yt-dlp.exe'));
  assert.equal(findYtDlp(env, () => false, 'win32'), null);
});

test('findYtDlp on macOS / Linux: no .exe, plugin folders, Homebrew, PATH split on ":"', () => {
  const mac = ytDlpCandidates({ HOME: '/Users/u', PATH: '/a/bin:/b/bin' }, 'darwin');
  assert.ok(mac.every((p) => !p.endsWith('.exe')));
  assert.ok(mac.includes(path.join('/Users/u', 'Library', 'Application Support', 'obs-studio', 'plugins', 'obs-mpv', 'bin', 'yt-dlp')));
  assert.ok(mac.includes(path.join('/a/bin', 'yt-dlp')) && mac.includes(path.join('/b/bin', 'yt-dlp')));
  assert.ok(mac.includes(path.join('/opt/homebrew/bin', 'yt-dlp')));
  const lin = ytDlpCandidates({ HOME: '/home/u', PATH: '/usr/bin' }, 'linux');
  assert.ok(lin.includes(path.join('/home/u', '.config', 'obs-studio', 'plugins', 'obs-mpv', 'bin', 'yt-dlp')));
  assert.equal(findYtDlp({ HOME: '/home/u', PATH: '' }, (p) => p === path.join('/usr/local/bin', 'yt-dlp'), 'linux'), path.join('/usr/local/bin', 'yt-dlp'));
});

test('parseProbe: playlist lists every song with url, title, artist and length', () => {
  const r = parseProbe({ _type: 'playlist', title: 'Hits', uploader: 'Me', entries: [
    { id: 'aaa', url: 'https://www.youtube.com/watch?v=aaa', title: 'Daft Punk - Get Lucky (Official Video)', duration: 248, channel: 'DaftPunkVEVO' },
    { id: 'bbb', ie_key: 'Youtube', title: 'Midnight City', duration: 243.6, channel: 'M83 - Topic' },
    { id: 'ccc', url: 'https://www.youtube.com/watch?v=ccc', title: '[Private video]', duration: null },
    { id: 'ddd', url: 'https://www.youtube.com/watch?v=ddd', title: 'Some Song', channel: 'Band' },
  ] });
  assert.deepEqual(r.items, [
    { url: 'https://www.youtube.com/watch?v=aaa', title: 'Get Lucky', artist: 'Daft Punk', duration: 248000 },
    { url: 'https://www.youtube.com/watch?v=bbb', title: 'Midnight City', artist: 'M83', duration: 243600 },
    { url: 'https://www.youtube.com/watch?v=ddd', title: 'Some Song', artist: 'Band', duration: null },
  ]);
});

test('songInfo prefers track/artist tags; entryUrl falls back to the id', () => {
  assert.deepEqual(songInfo({ track: 'Get Lucky', artist: 'Daft Punk', title: 'whatever' }), { title: 'Get Lucky', artist: 'Daft Punk' });
  assert.equal(entryUrl({ id: 'xyz' }), 'https://www.youtube.com/watch?v=xyz');
});
