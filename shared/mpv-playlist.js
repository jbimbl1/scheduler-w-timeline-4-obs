// MPV playlist mode: a fetched YouTube playlist becomes one card per song on
// the mpv layer, back to back. Cards of one playlist share a `playlistId` so
// the timeline can reorder them (drag one onto another spot inside the run)
// and close the gap when one is removed. Shared by the browser and tests.

// mpv needs time to resolve a YouTube URL through yt-dlp and open the stream
// before the first frame plays, so the video runs that much behind its card.
// Every MPV card gets this allowance on top of the video's own length so the
// end of the song is not cut off; the server also lets a still-playing mpv
// video run past its card by up to this much.
export const DEFAULT_LOAD_PAD_SEC = 5;
export const MAX_LOAD_PAD_SEC = 60;
// length used for a song whose length yt-dlp did not report
export const UNKNOWN_SONG_MS = 4 * 60 * 1000;

export function loadPadMs(mpv) {
  const n = Number(mpv?.loadPadSec);
  const sec = mpv?.loadPadSec == null || mpv?.loadPadSec === '' || !Number.isFinite(n) ? DEFAULT_LOAD_PAD_SEC : n;
  return Math.round(Math.max(0, Math.min(MAX_LOAD_PAD_SEC, sec)) * 1000);
}

// Card length for a video of `durationMs` (null = unknown → UNKNOWN_SONG_MS).
export function mpvCardLength(durationMs, mpv) {
  const d = Number(durationMs) > 0 ? Number(durationMs) : UNKNOWN_SONG_MS;
  return Math.round(d + loadPadMs(mpv));
}

// Whole length of a playlist run: every song plus its load allowance.
export function playlistLength(items, mpv) {
  return (items || []).reduce((sum, it) => sum + mpvCardLength(it.duration, mpv), 0);
}

export const songLabel = (it) => {
  const t = String(it?.title || '').trim(), a = String(it?.artist || '').trim();
  return a && t ? `${a} - ${t}` : t || a || String(it?.url || '');
};

// One MPV clip per playlist item, back to back from clip.start. The source
// settings, audio, filters, transform and repeat rule are copied to each.
export function expandMpvPlaylist(clip, makeId, playlistId = makeId('pl')) {
  const m = clip.mpv || {};
  const items = (m.items || []).filter((it) => it && it.url);
  let t = clip.start;
  return items.map((it) => {
    const duration = mpvCardLength(it.duration, m);
    const card = {
      ...structuredClone({ ...clip, mpv: undefined, settings: clip.settings || {} }),
      id: makeId(),
      start: Math.round(t),
      duration,
      offset: 0,
      name: songLabel(it),
      playlistId,
      mpv: {
        url: it.url,
        title: String(it.title || ''),
        artist: String(it.artist || ''),
        quality: m.quality || '1080',
        loop: false,
        shuffle: false,
        kind: 'video',
        entries: 1,
        duration: Number(it.duration) > 0 ? Number(it.duration) : null,
        loadPadSec: loadPadMs(m) / 1000,
        playlistTitle: m.playlistTitle || m.title || '',
      },
    };
    delete card.mpv.items;
    t += duration;
    return card;
  });
}

// The cards of one playlist on one layer, in play order.
export function playlistCards(clips, playlistId, layerId) {
  return clips.filter((c) => c.playlistId === playlistId && (layerId == null || c.layerId === layerId)).sort((a, b) => a.start - b.start);
}

// Lay the given cards back to back starting at `from` (mutates the cards).
export function packCards(cards, from) {
  let t = from;
  for (const c of cards) { c.start = Math.round(t); t += c.duration; }
  return cards;
}

// After cards were removed: shift the later cards of the same playlist
// (same layer) earlier so the run stays gap-free. Mutates `remaining`.
export function closePlaylistGaps(remaining, removed) {
  const gone = removed.filter((c) => c.playlistId).sort((a, b) => b.start - a.start);
  for (const r of gone) {
    for (const c of remaining) {
      if (c.playlistId === r.playlistId && c.layerId === r.layerId && c.start >= r.start) c.start -= r.duration;
    }
  }
  return remaining;
}

// Drag-to-reorder: `moved` (already given its dragged start) is put in the
// slot its centre falls into among the other cards of its playlist, and the
// run is repacked from where it started (`runStart`, before the drag).
// Returns true when it applied (the centre landed inside the run).
export function reorderPlaylistCard(clips, moved, runStart) {
  if (!moved?.playlistId) return false;
  const others = playlistCards(clips, moved.playlistId, moved.layerId).filter((c) => c.id !== moved.id);
  if (!others.length) return false;
  const runEnd = runStart + others.reduce((s, c) => s + c.duration, 0) + moved.duration;
  const centre = moved.start + moved.duration / 2;
  if (centre < runStart || centre > runEnd) return false;
  let i = others.findIndex((c) => centre < c.start + c.duration / 2);
  if (i < 0) i = others.length;
  const order = [...others.slice(0, i), moved, ...others.slice(i)];
  packCards(order, runStart);
  return true;
}
