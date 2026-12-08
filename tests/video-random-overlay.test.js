import test from 'node:test';
import assert from 'node:assert/strict';
import { planVideo, overlayAt } from '../shared/video-plan.js';
import { overlayTargets } from '../server/scheduler.js';

const MIN = 60_000;
const f = (rel, mins, root = 'C:\\TV') => ({ path: `${root}\\${rel}`, name: rel.split('\\').pop(), type: 'video', duration: mins * MIN });
const shows = [
  f('Movies\\Alpha (1999).mkv', 20), f('Movies\\Beta (2001).mkv', 25), f('Movies\\Gamma.mkv', 15),
  f('Movies\\Delta.mkv', 30), f('Movies\\Epsilon.mkv', 10), f('Movies\\Zeta.mkv', 12),
];
const ads = [f('Ads\\Cola.mp4', 0.5), f('Ads\\Cars.mp4', 1), f('Ads\\Soap.mp4', 0.25)];
const bumpers = [f('Bumpers\\Out.mp4', 0.1), f('Bumpers\\Back.mp4', 0.1)];
const files = [...shows, ...ads, ...bumpers];
const clip = (video, duration = 120 * MIN, id = 'rnd') => ({
  id, kind: 'video', start: 0, duration,
  video: { folder: 'C:\\TV\\Movies', adsFolder: 'C:\\TV\\Ads', order: 'random', breakLength: 2 * MIN, ...video },
});
const programs = (p) => [...new Set(p.segments.filter((s) => s.role === 'program').map((s) => s.name))];
const contiguous = (p, T) => {
  let t = 0;
  for (const s of p.segments) { assert.ok(Math.abs(s.start - t) < 1, `gap at ${t}`); t = s.end; }
  assert.ok(Math.abs(T - t) < 1, `ends at ${t}, card ${T}`);
};

test('random fills the card with as many videos as fit, breaks at the set length', () => {
  for (const commercials of ['after_only', 'both', 'within_only']) {
    const p = planVideo(clip({ commercials, breaks: 1 }), 0, files);
    const vids = programs(p);
    assert.ok(vids.length >= 3, `${commercials}: ${vids.length} videos`);
    assert.equal(new Set(vids).size, vids.length);
    contiguous(p, 120 * MIN);
    const breaks = [];
    let cur = null;
    for (const s of p.segments) {
      if (s.role === 'program') { if (cur) breaks.push(cur); cur = null; } else { cur = cur || { start: s.start, end: s.end }; cur.end = s.end; }
    }
    // every break except the last one is exactly the set length (within_only stretches them evenly)
    const inner = cur ? breaks : breaks.slice(0, -1);
    if (commercials !== 'within_only') for (const b of inner) assert.ok(Math.abs(b.end - b.start - 2 * MIN) < 1, `${commercials} break ${b.end - b.start}`);
  }
});

test('random: a new line-up each time the card appears; none mode idles after the videos', () => {
  const c = clip({ commercials: 'none' }, 60 * MIN, 'r2');
  const a = programs(planVideo(c, 0, files)), b = programs(planVideo(c, 1, files));
  assert.notDeepEqual(a, b);
  const p = planVideo(c, 0, files);
  assert.ok(p.segments.every((s) => s.role === 'program'));
  assert.ok(p.segments.at(-1).end <= 60 * MIN);
});

test('random after_only: the back bumper between videos, and as the return ident at the end', () => {
  const p = planVideo(clip({ commercials: 'after_only', bumperOut: 'C:\\TV\\Bumpers\\Out.mp4', bumperIn: 'C:\\TV\\Bumpers\\Back.mp4' }), 0, files);
  const roles = p.segments.map((s) => (s.role === 'bumper' ? s.name : s.role));
  assert.equal(roles.at(-1), 'Back.mp4');
  assert.equal(roles.at(-2), 'ad');
  assert.ok(roles.includes('Back.mp4'));
  assert.equal(roles[roles.indexOf('Back.mp4') + 1], 'program');
});

test('overlay: bug + titles over the programme, ads label with countdown over commercials', () => {
  const overlay = { enabled: true, titleTemplate: '{title}', subtitleTemplate: 'part {part}', titleHoldSec: 10, adsLabelTemplate: '{title} returns in {remaining} ({ad_number}/{ad_count})' };
  const c = clip({ commercials: 'after_only', overlay, bumperOut: 'C:\\TV\\Bumpers\\Out.mp4' }, 120 * MIN, 'ov');
  const p = planVideo(c, 0, files);
  const prog = p.segments[0];
  const at0 = overlayAt(c, p, 1000);
  assert.equal(at0.image_bug.visible, true);
  assert.equal(at0.program_title.visible, true);
  assert.equal(at0.program_title.text, prog.name.replace(/ \(\d{4}\)\.mkv$|\.mkv$/, '').toUpperCase());
  assert.equal(at0.program_subtitle.text, 'PART 1');
  assert.equal(at0.ads_label.visible, false);
  const later = overlayAt(c, p, 60_000);
  assert.equal(later.program_title.visible, false);   // titles only for the first 10 s
  assert.equal(later.image_bug.visible, true);
  const bumper = p.segments.find((s) => s.role === 'bumper');
  const atB = overlayAt(c, p, bumper.start + 10);
  assert.ok(Object.values(atB).every((x) => !x.visible));
  const ad = p.segments.find((s) => s.role === 'ad');
  const atA = overlayAt(c, p, ad.start + 10);
  assert.equal(atA.ads_label.visible, true);
  assert.match(atA.ads_label.text, /returns in \d+:\d\d \(1\/\d+\)$/);
  assert.equal(atA.image_bug.visible, false);
  assert.equal(overlayAt({ ...c, video: { ...c.video, overlay: { enabled: false } } }, p, 1000), null);
});

test('overlayTargets: only for playing video instances with the overlay on', () => {
  const layers = [{ id: 'L1', sourceName: 'Media' }];
  const c = { ...clip({ commercials: 'none', overlay: { enabled: true, titleSource: 'my_title', titleTemplate: 'Now: {title}' } }), layerId: 'L1' };
  const t = overlayTargets(layers, [c], 1000, files);
  assert.equal(t.my_title.visible, true);
  assert.match(t.my_title.text, /^NOW: [A-Z]+$/);
  assert.deepEqual(overlayTargets(layers, [c], -5000, files), {});
});

test('Scheduler drives the overlay sources and leaves their own layers alone', async () => {
  const { Scheduler } = await import('../server/scheduler.js');
  const calls = [];
  const obs = {
    connected: true,
    isMediaKind: (k) => /ffmpeg|vlc/.test(k || ''),
    setItemEnabled: async (scene, id, on) => calls.push(['vis', id, on]),
    setText: async (name, text) => calls.push(['text', name, text]),
    loadMedia: async () => {}, applyAudio: async () => {}, applyFilters: async () => {}, applyTransform: async () => {},
    stopMedia: async () => {}, clearFilters: async () => {}, mediaStatus: async () => null, seekWhenPlaying: async () => true,
  };
  const layers = [
    { id: 'L1', sourceName: 'Media', sceneItemId: 1, inputKind: 'ffmpeg_source' },
    { id: 'L2', sourceName: 'program_title', sceneItemId: 2, inputKind: 'text_gdiplus_v3' },
    { id: 'L3', sourceName: 'ads_label', sceneItemId: 3, inputKind: 'text_gdiplus_v3' },
  ];
  const c = { ...clip({ commercials: 'after_only', overlay: { enabled: true, titleTemplate: '{title}', bugSource: '', subtitleSource: '' } }, 120 * MIN, 'sch'), layerId: 'L1', start: 0 };
  const log = { info() {}, warn() {}, error() {} };
  const s = new Scheduler({ obs, getSchedule: () => ({ layers, clips: [c] }), getScene: () => 'S', getMedia: () => files, log });
  await s.tick(1000);
  assert.ok(calls.some(([t, n]) => t === 'text' && n === 'program_title'));
  assert.ok(calls.some(([t, id, on]) => t === 'vis' && id === 2 && on === true));
  assert.ok(calls.some(([t, id, on]) => t === 'vis' && id === 3 && on === false));
  assert.equal(calls.filter(([t, id]) => t === 'vis' && id === 2).length, 1); // not also hidden by its own empty layer
  calls.length = 0;
  await s.tick(1100);
  assert.equal(calls.length, 0); // nothing changed, nothing sent
  // after the card: overlay hidden, layers handed back
  await s.tick(200 * MIN);
  assert.ok(calls.some(([t, id, on]) => t === 'vis' && id === 2 && on === false));
});

test('overlay fonts: Tw Cen MT Std SemiBold, 250 title / 155 subtitle by default; sent with the text', async () => {
  const c = clip({ commercials: 'none', overlay: { enabled: true, titleTemplate: '{title}', subtitleTemplate: 'part {part}' } }, 60 * MIN, 'fonts');
  const p = planVideo(c, 0, files);
  const st = overlayAt(c, p, 1000);
  assert.deepEqual(st.program_title.font, { face: 'Tw Cen MT Std SemiBold', size: 250, style: 'SemiBold', flags: 0 });
  assert.equal(st.program_subtitle.font.size, 155);
  assert.equal(st.program_subtitle.font.face, 'Tw Cen MT Std SemiBold');
  const keep = overlayAt({ ...c, video: { ...c.video, overlay: { enabled: true, titleTemplate: '{title}', titleFont: '' } } }, p, 1000);
  assert.equal(keep.program_title.font, undefined);   // empty font = leave OBS's font alone

  const { Scheduler } = await import('../server/scheduler.js');
  const texts = [];
  const obs = {
    connected: true, isMediaKind: () => true, setItemEnabled: async () => {},
    setText: async (name, text, font) => texts.push({ name, text, font }),
    loadMedia: async () => {}, applyAudio: async () => {}, applyFilters: async () => {}, applyTransform: async () => {},
    stopMedia: async () => {}, clearFilters: async () => {}, mediaStatus: async () => null, seekWhenPlaying: async () => true,
  };
  const layers = [
    { id: 'L1', sourceName: 'Media', sceneItemId: 1, inputKind: 'ffmpeg_source' },
    { id: 'L2', sourceName: 'program_title', sceneItemId: 2, inputKind: 'text_gdiplus_v3' },
  ];
  const log = { info() {}, warn() {}, error() {} };
  const s = new Scheduler({ obs, getSchedule: () => ({ layers, clips: [{ ...c, layerId: 'L1' }] }), getScene: () => 'S', getMedia: () => files, log });
  await s.tick(1000);
  assert.equal(texts.find((t) => t.name === 'program_title').font.size, 250);
});

test('programTitle is exactly the program_title text (the card shows it)', async () => {
  const { programTitle } = await import('../shared/video-plan.js');
  const c = clip({ commercials: 'none', overlay: { enabled: true, titleTemplate: '{title} ({year})' } }, 60 * MIN, 'pt');
  const p = planVideo(c, 0, files);
  const seg = p.segments[0];
  assert.equal(programTitle(c, seg), overlayAt(c, p, 1000).program_title.text);
  assert.equal(programTitle(c, seg), programTitle(c, seg).toUpperCase());
  assert.ok(!/\.mkv/i.test(programTitle(c, seg)));
});

test('bug: default source image_bug; the chosen png is put into it while the programme plays', async () => {
  const c = clip({ commercials: 'none', overlay: { enabled: true, bugFile: 'C:\Bugs\logo.png' } }, 60 * MIN, 'bug');
  const p = planVideo(c, 0, files);
  assert.deepEqual(overlayAt(c, p, 1000).image_bug, { visible: true, file: 'C:\Bugs\logo.png' });
  const { Scheduler } = await import('../server/scheduler.js');
  const sent = [];
  const obs = {
    connected: true, isMediaKind: () => true, setItemEnabled: async () => {}, setText: async () => {},
    setImageFile: async (name, file) => sent.push([name, file]),
    loadMedia: async () => {}, applyAudio: async () => {}, applyFilters: async () => {}, applyTransform: async () => {},
    stopMedia: async () => {}, clearFilters: async () => {}, mediaStatus: async () => null, seekWhenPlaying: async () => true,
  };
  const layers = [
    { id: 'L1', sourceName: 'Media', sceneItemId: 1, inputKind: 'ffmpeg_source' },
    { id: 'L2', sourceName: 'image_bug', sceneItemId: 2, inputKind: 'image_source' },
  ];
  const s = new Scheduler({ obs, getSchedule: () => ({ layers, clips: [{ ...c, layerId: 'L1' }] }), getScene: () => 'S', getMedia: () => files, log: { info() {}, warn() {}, error() {} } });
  await s.tick(1000);
  await s.tick(2000);
  assert.deepEqual(sent, [['image_bug', 'C:\Bugs\logo.png']]); // sent once, not every tick
});

test('title / subtitle templates are empty by default: those sources stay hidden', () => {
  const c = clip({ commercials: 'none', overlay: { enabled: true } }, 60 * MIN, 'empty');
  const p = planVideo(c, 0, files);
  const st = overlayAt(c, p, 1000);
  assert.equal(st.image_bug.visible, true);
  assert.equal(st.program_title.visible, false);
  assert.equal(st.program_subtitle.visible, false);
});
