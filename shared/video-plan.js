// Video block planner ("Video Instance"). Shared by server (playout) and
// browser (timeline drawing, modal preview). Pure and deterministic: the same
// clip, occurrence and media list always give the same plan, so what the card
// shows is what plays.
//
// clip.kind  = 'video'
// clip.video = {
//   folder:      folder whose videos are the programme (TV Shows, Movies…)
//   order:       'sequential' | 'random'
//   startIndex:  first video for sequential (0-based)
//   commercials: 'none' | 'within_only' | 'after_only' | 'both'
//   adsFolder:   folder the commercials are picked from (randomly)
//   breaks:      commercial breaks inside each video (within_only / both)
//   splitAt:     optional custom split points (ms into each video, ascending),
//                one per break; empty = breaks evenly spaced through the video
//   breakLength: ms per break when commercials = 'both' (the rest goes after)
//   bumperOut:   video played at the start of every commercial break ("we'll be right back")
//   bumperIn:    video played at the end of every break inside the video,
//                right before the programme resumes ("and now back to…")
// }
// Bumpers take their time out of the break they belong to. The after-video
// commercials get bumperOut only (nothing resumes after them). A bumper that
// does not fit in its break is left out.
//
// Sequential: each occurrence of the card plays ONE video from the folder:
//   occurrence 0 plays video #startIndex, the next occurrence (tomorrow, next
//   week… per the repeat rule) the next one, and so on, wrapping around.
// Random: each occurrence plays as many random videos as fit in the card,
//   each with its own commercial breaks of `breakLength` (see fillRandom).
// The rules below are for sequential (and for random when not even one video
// fits in the card).
// The card's own length is the time frame. Inside it:
//   none        → the video plays; if it is shorter, the layer goes idle after
//                 it; if longer, it is cut at the card's end.
//   after_only  → the video, then commercials fill the rest of the card.
//   within_only → the leftover time is shared by `breaks` evenly spaced breaks
//                 inside the video; it resumes where it left off after each.
//   both        → breaks of `breakLength` inside the video, and whatever time
//                 is left plays as commercials after it.
// A video longer than the card is cut at the end (after reserving the breaks
// when commercials play inside it).
import { folderFiles, seededRandom, isUnder, normalizePath, episodeFiles, episodeLabel } from './media-order.js';

// Show folders play in episode order (S01E01, S01E02 … Season 2 …), looking
// through season sub-folders. Memoized per folderFiles result.
const showFiles = (allFiles, folder) => episodeFiles(allFiles, folder, ['video']);
export { episodeLabel };
import { programInfo, renderTemplate, fmtClock } from './program-text.js';

export const COMMERCIAL_MODES = ['none', 'within_only', 'after_only', 'both'];
export const DEFAULT_BREAK_MS = 2 * 60_000;
export const DEFAULT_VIDEO_BLOCK_MS = 30 * 60_000;
const MAX_ADS_PER_GAP = 400;
const MIN_GAP_MS = 500;       // ad gaps shorter than this are not worth a file switch

export function normalizeVideo(v = {}) {
  const commercials = COMMERCIAL_MODES.includes(v.commercials) ? v.commercials : 'none';
  return {
    folder: v.folder || '',
    order: v.order === 'random' ? 'random' : 'sequential',
    startIndex: Math.max(0, Math.floor(v.startIndex || 0)),
    commercials,
    adsFolder: v.adsFolder || '',
    breaks: Math.max(0, Math.min(20, Math.floor(v.breaks ?? 2))),
    splitAt: normalizeSplits(v.splitAt),
    breakLength: Math.max(5000, Math.round(v.breakLength || DEFAULT_BREAK_MS)),
    bumperOut: v.bumperOut || '',
    bumperIn: v.bumperIn || '',
    overlay: normalizeOverlay(v.overlay),
  };
}

// Custom split points: positive whole ms, ascending, no duplicates, at most 20.
export function normalizeSplits(list) {
  if (!Array.isArray(list)) return [];
  const pts = list.map(Number).filter((n) => Number.isFinite(n) && n > 0).map(Math.round);
  return [...new Set(pts)].sort((a, b) => a - b).slice(0, 20);
}

// Where the breaks go inside a video that plays `playLen` ms: the custom
// split points when there is one per break, otherwise evenly spaced. A custom
// point past the end puts that break at the video's end.
export function splitPoints(v, playLen) {
  const n = v.breaks;
  if (n > 0 && v.splitAt?.length === n) return v.splitAt.map((p) => Math.min(p, playLen));
  const points = [];
  for (let i = 1; i <= n; i++) points.push(Math.round((playLen * i) / (n + 1)));
  return points;
}

// On-screen graphics while a video instance plays. Source names are OBS
// sources in the scene. The bug and the two programme text sources show only
// while the programme plays (not during commercials or bumpers); the ads label
// (a text source) shows only during commercials. The texts are templates, see
// shared/program-text.js for the {placeholders}.
export const DEFAULT_OVERLAY = {
  enabled: false,
  bugSource: 'image_bug',
  bugFile: '',              // image (png…) put into the bug source; '' = keep the image set in OBS
  titleSource: 'program_title',
  subtitleSource: 'program_subtitle',
  // empty by default (the modal shows the example as placeholder text);
  // an empty template leaves its text source hidden
  titleTemplate: '',
  subtitleTemplate: '',
  titleHoldSec: 10,         // seconds the titles show at each programme start / return from break; 0 = all the time
  adsLabelSource: 'ads_label',
  adsLabelTemplate: '{title} will be right back · {remaining}',
  // font of the two programme text sources ('' = leave the font set in OBS)
  titleFont: 'Tw Cen MT Std SemiBold',
  titleSize: 250,
  subtitleFont: 'Tw Cen MT Std SemiBold',
  subtitleSize: 155,
};

// OBS text font object for a font name like "Tw Cen MT Std SemiBold".
// Windows lists extra weights (SemiBold, Light…) as their own font family, so
// the whole name is the face; the trailing weight word is only shown as the
// style in OBS's properties.
const STYLE_WORDS = /\b(thin|extralight|ultralight|light|book|regular|normal|medium|semibold|demibold|bold|extrabold|ultrabold|black|heavy)(\s+(italic|oblique))?$/i;
export function obsFont(name, size) {
  const face = String(name || '').trim();
  if (!face) return null;
  const m = face.match(STYLE_WORDS);
  const style = m ? m[0].replace(/\b\w/g, (c) => c.toUpperCase()).replace(/bold/i, (b) => (/semi|demi|extra|ultra/i.test(m[0]) ? 'Bold' : b)) : 'Regular';
  const sz = Math.max(1, Math.round(Number(size) || 0)) || 72;
  // plain Bold / Italic / Regular are not families of their own: base face + flags
  if (m && /^(bold|regular|normal)$/i.test(m[1])) {
    const bold = /^bold$/i.test(m[1]), italic = !!m[3];
    return { face: face.slice(0, m.index).trim() || face, size: sz, style: bold && italic ? 'Bold Italic' : bold ? 'Bold' : italic ? 'Italic' : 'Regular', flags: (bold ? 1 : 0) | (italic ? 2 : 0) };
  }
  return { face, size: sz, style, flags: 0 };
}
export function normalizeOverlay(o = {}) {
  const d = DEFAULT_OVERLAY;
  const src = o && typeof o === 'object' ? o : {};
  const name = (k) => (typeof src[k] === 'string' ? src[k].trim() : d[k]);
  const tpl = (k) => (typeof src[k] === 'string' ? src[k] : d[k]);
  const hold = Number(src.titleHoldSec);
  return {
    enabled: src.enabled === true,
    bugSource: name('bugSource'),
    bugFile: typeof src.bugFile === 'string' ? src.bugFile.trim().replace(/^"|"$/g, '') : d.bugFile,
    titleSource: name('titleSource'),
    subtitleSource: name('subtitleSource'),
    titleTemplate: tpl('titleTemplate'),
    subtitleTemplate: tpl('subtitleTemplate'),
    titleHoldSec: src.titleHoldSec != null && src.titleHoldSec !== '' && Number.isFinite(hold) && hold >= 0 ? hold : d.titleHoldSec,
    adsLabelSource: name('adsLabelSource'),
    adsLabelTemplate: tpl('adsLabelTemplate'),
    titleFont: typeof src.titleFont === 'string' ? src.titleFont.trim() : d.titleFont,
    titleSize: Number(src.titleSize) > 0 ? Math.round(Number(src.titleSize)) : d.titleSize,
    subtitleFont: typeof src.subtitleFont === 'string' ? src.subtitleFont.trim() : d.subtitleFont,
    subtitleSize: Number(src.subtitleSize) > 0 ? Math.round(Number(src.subtitleSize)) : d.subtitleSize,
  };
}

const playable = (f) => f.type === 'video' && Number.isFinite(f.duration) && f.duration > 0;

// The programme and commercial file lists for a clip (commercials are never
// played as programme, even when the ads folder sits inside the show folder).
export function videoSources(clipOrVideo, allFiles) {
  const v = normalizeVideo(clipOrVideo?.video ?? clipOrVideo);
  const norm = (x) => normalizePath(x).replace(/[\\/]+/g, '/').toLowerCase();
  const same = (a, b) => norm(a) === norm(b);
  const isBumper = (f) => (v.bumperOut && same(f.path, v.bumperOut)) || (v.bumperIn && same(f.path, v.bumperIn));
  const findFile = (path) => (path ? allFiles.find((f) => same(f.path, path)) || null : null);
  const adsAll = v.adsFolder ? folderFiles(allFiles, v.adsFolder, ['video']).filter((f) => !isBumper(f)) : [];
  const ads = adsAll.filter(playable);
  const inAds = (f) => v.adsFolder && isUnder(f.path, v.adsFolder);
  const programsAll = v.folder ? showFiles(allFiles, v.folder).filter((f) => !inAds(f) && !isBumper(f)) : [];
  const programs = programsAll.filter(playable);
  const bOut = findFile(v.bumperOut), bIn = findFile(v.bumperIn);
  return {
    v, programs, ads,
    bumperOut: bOut && playable(bOut) ? bOut : null,
    bumperIn: bIn && playable(bIn) ? bIn : null,
    missingBumpers: [v.bumperOut && !bOut ? 'out' : null, v.bumperIn && !bIn ? 'in' : null].filter(Boolean),
    unknownPrograms: programsAll.length - programs.length, unknownAds: adsAll.length - ads.length,
  };
}

// Effective commercial mode: no commercials can be played without ads.
function effectiveMode(v, ads) {
  if (v.commercials === 'none' || !ads.length) return 'none';
  // no breaks inside the video: whatever is left plays after it
  if ((v.commercials === 'within_only' || v.commercials === 'both') && v.breaks === 0) return 'after_only';
  return v.commercials;
}

// Which programme file occurrence `index` plays.
// Random uses a shuffle bag: every video plays once, in a seeded shuffled
// order, before any repeats, and a new round never starts with the video the
// previous round ended on.
export function programIndex(clipId, v, n, index) {
  if (!n) return -1;
  if (v.order === 'sequential') return (v.startIndex + index) % n;
  if (n === 1) return 0;
  if (n === 2) return (Math.floor(seededRandom(`${clipId}:bag`) * 2) + index) % 2;
  const round = Math.floor(index / n);
  return bag(clipId, n, round)[index % n];
}

function shuffled(clipId, n, round) {
  const a = Array.from({ length: n }, (_, i) => i);
  for (let i = n - 1; i > 0; i--) {
    const j = Math.floor(seededRandom(`${clipId}:${round}:${i}`) * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}
const bagMemo = new Map();
function bag(clipId, n, round) {
  const key = `${clipId}|${n}|${round}`;
  let a = bagMemo.get(key);
  if (a) return a;
  a = shuffled(clipId, n, round);
  // n ≥ 3: swapping the first two never touches the last, so this only needs
  // the previous round's raw shuffle
  if (round > 0 && a[0] === shuffled(clipId, n, round - 1)[n - 1]) [a[0], a[1]] = [a[1], a[0]];
  if (bagMemo.size > 5000) bagMemo.clear();
  bagMemo.set(key, a);
  return a;
}

// Fill [start, start + len) with randomly picked commercials.
function fillAds(segments, ads, start, len, seed) {
  let t = start;
  const end = start + len;
  let last = -1;
  for (let k = 0; k < MAX_ADS_PER_GAP && end - t >= MIN_GAP_MS; k++) {
    const rem = end - t;
    let pool = ads.map((f, i) => i).filter((i) => ads[i].duration <= rem && (ads.length < 2 || i !== last));
    if (!pool.length) pool = ads.map((f, i) => i).filter((i) => ads.length < 2 || i !== last);
    const i = pool[Math.floor(seededRandom(`${seed}:${k}`) * pool.length)];
    const f = ads[i];
    const d = Math.min(f.duration, rem);
    segments.push(seg(f, t, t + d, 0, 'ad'));
    t += d; last = i;
  }
}

// A commercial break over [start, start + len): bumperOut, commercials,
// bumperIn (when given and they fit).
function fillBreak(segments, ads, start, len, seed, out, back) {
  let t = start;
  let end = start + len;
  const outLen = out?.duration || 0, backLen = back?.duration || 0;
  const useOut = out && outLen <= len;
  const useBack = back && outLen * (useOut ? 1 : 0) + backLen <= len;
  if (useOut) { segments.push(seg(out, t, t + outLen, 0, 'bumper')); t += outLen; }
  if (useBack) end -= backLen;
  if (end - t >= MIN_GAP_MS) fillAds(segments, ads, t, end - t, seed);
  else end = t;
  if (useBack) segments.push(seg(back, end, end + backLen, 0, 'bumper'));
}

const seg = (f, start, end, seek, role, part = null) => ({ start, end, seek, role, part, path: f.path, name: f.name, type: f.type || 'video', fileDuration: f.duration });

const planMemo = new WeakMap();

// Plan for occurrence `index` of a video clip. Segment times are relative to
// the occurrence start (0 … clip.duration).
// Returns { segments, programs, ads, mode, warnings }.
export function planVideo(clip, index, allFiles) {
  let byKey = planMemo.get(allFiles);
  if (!byKey) { byKey = new Map(); planMemo.set(allFiles, byKey); }
  const key = JSON.stringify([clip.id, clip.video || null, clip.duration, index]);
  const hit = byKey.get(key);
  if (hit) return hit;
  const plan = buildPlan(clip, index, allFiles);
  if (byKey.size > 2000) byKey.clear();
  byKey.set(key, plan);
  return plan;
}

function buildPlan(clip, index, allFiles) {
  const T = Math.max(0, clip.duration || 0);
  const { v, programs, ads, bumperOut, bumperIn, missingBumpers, unknownPrograms, unknownAds } = videoSources(clip, allFiles);
  const warnings = [];
  if (!v.folder) warnings.push('No video folder chosen.');
  else if (!programs.length) warnings.push(unknownPrograms ? 'The folder\'s video lengths are not known yet.' : 'No videos in the chosen folder.');
  if (v.commercials !== 'none' && !ads.length) warnings.push(unknownAds ? 'Commercial lengths are not known yet; playing without commercials.' : 'No commercials found; playing without commercials.');
  if (v.commercials !== 'none' && missingBumpers.length) warnings.push(`Bumper file not found (${missingBumpers.join(', ')}); it is skipped.`);
  const mode = effectiveMode(v, ads);
  const segments = [];
  const result = { segments, programs: [], adCount: 0, adTime: 0, breakCount: 0, mode, warnings };
  if (!programs.length || T <= 0) return result;

  const pi = programIndex(clip.id, v, programs.length, index);
  const chosen = [programs[pi]];
  result.programs = chosen;
  result.episode = pi + 1;
  result.total = programs.length;
  result.episodeLabel = episodeLabel(normalizePath(programs[pi].path).slice(normalizePath(v.folder).length + 1));
  const seed = `${clip.id}:${index}`;

  if (v.order === 'random') {
    const filled = fillRandom(clip, index, v, programs, pi, ads, mode, T, seed, bumperOut, bumperIn, segments, result);
    if (filled) return finish(result);
    // not even one video fits with its commercials: play the first one cut,
    // like the sequential instance does
  }

  if (mode === 'none') {
    let t = 0;
    for (const f of chosen) {
      const d = Math.min(f.duration, T - t);
      if (d <= 0) break;
      segments.push(seg(f, t, t + d, 0, 'program'));
      t += d;
    }
  } else if (mode === 'after_only') {
    let t = 0;
    for (const f of chosen) {
      const d = Math.min(f.duration, T - t);
      segments.push(seg(f, t, t + d, 0, 'program'));
      t += d;
    }
    if (T - t >= MIN_GAP_MS) fillBreak(segments, ads, t, T - t, `${seed}:after`, bumperOut, null);
  } else {
    // within_only / both
    const nBreaks = chosen.length * v.breaks;
    const progTotal = chosen.reduce((s, f) => s + f.duration, 0);
    let perBreak, after = 0, cut = 0;
    if (progTotal >= T) {
      // one video longer than the card: keep the breaks, cut the video's end
      perBreak = Math.min(v.breakLength, T / 2 / Math.max(1, nBreaks));
      cut = progTotal + perBreak * nBreaks - T;
    } else {
      const left = T - progTotal;
      if (mode === 'within_only') perBreak = left / nBreaks;
      else { perBreak = Math.min(v.breakLength, left / nBreaks); after = left - perBreak * nBreaks; }
    }
    let t = 0, b = 0;
    chosen.forEach((f, pi) => {
      const playLen = pi === chosen.length - 1 ? Math.max(0, f.duration - cut) : f.duration;
      // break points: the custom splits, or evenly through the part of the video that plays
      const points = splitPoints(v, playLen);
      let from = 0;
      let part = 1;
      for (const p of points) {
        const to = Math.min(p, playLen);
        if (to > from) { segments.push(seg(f, t, t + (to - from), from, 'program', part++)); t += to - from; from = to; }
        const bLen = Math.min(perBreak, T - t);
        if (bLen >= MIN_GAP_MS) { fillBreak(segments, ads, t, bLen, `${seed}:b${b}`, bumperOut, bumperIn); t += bLen; result.breakCount++; }
        b++;
      }
      if (playLen > from) { segments.push(seg(f, t, t + (playLen - from), from, 'program', part)); t += playLen - from; }
    });
    if (after >= MIN_GAP_MS) fillBreak(segments, ads, t, Math.min(after, T - t), `${seed}:after`, bumperOut, null);
  }
  return finish(result);
}

function finish(result) {
  result.bumperCount = 0;
  result.adCount = 0;
  result.adTime = 0;
  for (const s of result.segments) {
    if (s.role === 'ad') { result.adCount++; result.adTime += s.end - s.start; }
    if (s.role === 'bumper') result.bumperCount++;
  }
  return result;
}

// Random order: as many random videos as fit in the card, each with its
// commercials at the set break length:
//   within_only → `breaks` breaks inside every video
//   after_only  → one break after every video
//   both        → breaks inside every video and one after it
// Time left over once no further video fits is shared by the breaks inside
// the videos (within_only), or added to the last break after the videos
// (after_only / both). With no commercials the layer idles after the videos.
// The first video is the occurrence's shuffle-bag pick (never the same as the
// previous occurrence's first); the rest come in a random order seeded per
// occurrence, so every appearance of the card gets a new random line-up.
// Returns false when not even one video fits.
function fillRandom(clip, index, v, programs, firstIndex, ads, mode, T, seed, bumperOut, bumperIn, segments, result) {
  const within = mode === 'within_only' || mode === 'both';
  const afterEach = mode === 'after_only' || mode === 'both';
  const k = within ? v.breaks : 0;
  const B = mode === 'none' ? 0 : v.breakLength;
  const cost = (f) => f.duration + k * B + (afterEach ? B : 0);
  const order = [firstIndex, ...shuffled(`${clip.id}:occ${index}`, programs.length, 0).filter((i) => i !== firstIndex)];
  const chosen = [];
  let used = 0;
  for (const i of order) {
    if (chosen.length >= 500) break;
    const f = programs[i];
    if (used + cost(f) <= T) { chosen.push(f); used += cost(f); }
  }
  if (!chosen.length) return false;

  const left = T - used;
  const perWithin = k ? B + (mode === 'within_only' ? left / (k * chosen.length) : 0) : 0;
  let t = 0, b = 0;
  chosen.forEach((f, ci) => {
    const lastVideo = ci === chosen.length - 1;
    let from = 0, part = 1;
    const points = k ? splitPoints(v, f.duration) : [];
    for (let j = 1; j <= k; j++) {
      const to = points[j - 1];
      if (to > from) { segments.push(seg(f, t, t + (to - from), from, 'program', part++)); t += to - from; from = to; }
      fillBreak(segments, ads, t, perWithin, `${seed}:b${b++}`, bumperOut, bumperIn);
      t += perWithin; result.breakCount++;
    }
    if (f.duration > from) { segments.push(seg(f, t, t + (f.duration - from), from, 'program', k ? part : null)); t += f.duration - from; }
    if (afterEach) {
      // between videos the break ends with the "back" bumper; after the last one nothing resumes
      const len = lastVideo ? Math.max(0, T - t) : B;
      if (len >= MIN_GAP_MS) fillBreak(segments, ads, t, len, `${seed}:a${ci}`, bumperOut, lastVideo ? null : bumperIn);
      t += len;
    }
  });
  result.programs = chosen;
  result.total = programs.length;
  return true;
}

// The segment playing `rel` ms into the occurrence. Inside a tiny gap (left
// by rounding) the previous segment is kept, so the layer is not restarted.
export function segmentAt(plan, rel) {
  const segs = plan.segments;
  let found = -1;
  for (let i = 0; i < segs.length; i++) {
    if (segs[i].start <= rel) found = i; else break;
  }
  if (found < 0) return null;
  return { ...segs[found], index: found };
}

// Folders that contain at least one video, for the modal's pickers.
export function videoFolders(allFiles, roots = []) {
  const set = new Map();
  for (const f of allFiles) {
    if (f.type !== 'video' || !f.root) continue;
    const root = normalizePath(f.root);
    set.set(root.toLowerCase(), root);
    const parts = String(f.relative || '').split(/[\\/]/).slice(0, -1);
    const sep = /^[a-z]:|\\/i.test(root) ? '\\' : '/';   // keep the OS's own separator
    let p = root;
    for (const part of parts) { p = `${p}${sep}${part}`; set.set(p.toLowerCase(), p); }
  }
  for (const r of roots) { const n = normalizePath(r); if (!set.has(n.toLowerCase())) set.set(n.toLowerCase(), n); }
  return [...set.values()];
}

// ---- on-screen graphics -------------------------------------------------
// What the instance's overlay sources should show `rel` ms into the
// occurrence: { [sourceName]: { visible, text? } }, or null when the overlay
// is off. Programme: bug on, titles on for `titleHoldSec` at each programme
// start / return from break (0 = all the time). Commercials: ads label on.
// Bumpers, and the idle time after the plan ends: everything off.
export function overlayAt(clip, plan, rel) {
  const o = normalizeOverlay(clip?.video?.overlay);
  if (!o.enabled) return null;
  const out = {};
  const put = (name, visible, text, font = null, file = null) => {
    if (!name) return;
    const cur = out[name];
    if (cur?.visible && !visible) return;      // one source used twice: visible wins
    out[name] = text != null && visible ? { visible, text, ...(font ? { font } : {}) } : visible && file ? { visible, file } : { visible };
  };
  for (const n of [o.bugSource, o.titleSource, o.subtitleSource, o.adsLabelSource]) put(n, false);
  const s = segmentAt(plan, rel);
  if (!s || rel >= s.end) return out;
  const folder = normalizeVideo(clip.video).folder;
  if (s.role === 'program') {
    const vars = { ...programInfo(s, folder), part: String(s.part || 1) };
    const showTitles = !(o.titleHoldSec > 0) || rel - s.start < o.titleHoldSec * 1000;
    put(o.bugSource, true, null, null, o.bugFile || null);
    const titleText = programTitle(clip, s);
    const subtitleText = renderTemplate(o.subtitleTemplate, vars).toUpperCase();
    put(o.titleSource, showTitles && !!titleText, titleText, obsFont(o.titleFont, o.titleSize));
    put(o.subtitleSource, showTitles && !!subtitleText, subtitleText, obsFont(o.subtitleFont, o.subtitleSize));
  } else if (s.role === 'ad') {
    const segs = plan.segments;
    let a = s.index, z = s.index;
    while (a > 0 && segs[a - 1].role !== 'program') a--;
    while (z < segs.length - 1 && segs[z + 1].role !== 'program') z++;
    const adsInBreak = segs.slice(a, z + 1).filter((x) => x.role === 'ad');
    const prog = segs[a - 1]?.role === 'program' ? segs[a - 1] : segs.slice(z + 1).find((x) => x.role === 'program');
    const vars = {
      ...(prog ? programInfo(prog, folder) : {}),
      part: String(prog?.part || 1),
      ad_name: programInfo(s, '').title,
      ad_number: String(adsInBreak.findIndex((x) => x.start === s.start) + 1),
      ad_count: String(adsInBreak.length),
      remaining: fmtClock(segs[z].end - rel),
    };
    put(o.adsLabelSource, true, renderTemplate(o.adsLabelTemplate, vars));
  }
  return out;
}

// The programme title text sent to program_title for a programme segment
// (the title template, in capitals). The timeline card shows the same text.
export function programTitle(clip, seg) {
  const o = normalizeOverlay(clip?.video?.overlay);
  const vars = { ...programInfo(seg, normalizeVideo(clip?.video).folder), part: String(seg?.part || 1) };
  return renderTemplate(o.titleTemplate, vars).toUpperCase();
}
