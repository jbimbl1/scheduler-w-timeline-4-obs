// Programme titles for the Video Instance's on-screen text (program_title,
// program_subtitle, ads_label). Shared by the server (playout) and the
// browser (modal preview), so the preview shows exactly what goes on air.
//
// Templates use {placeholders}:
//   {title}          show name for episodes, cleaned file name for movies
//   {show}           show name (from the file name, else its folder)
//   {episode}        S01E02 (empty for files without episode numbers)
//   {season} {ep}    season / episode numbers
//   {episode_title}  the part of the name after the episode number
//   {year}           a year in the name, e.g. 1999
//   {name}           the file name without extension
//   {folder}         the instance's chosen folder name
//   {part}           programme part (1, 2 … after each break)
// Ads label extras (the {title} etc. are the programme around the break):
//   {ad_name}        the commercial's cleaned file name
//   {ad_number} {ad_count}  commercial n of N in this break
//   {remaining}      time left in this break, m:ss (counts down)
// Separators left dangling by empty values ("S01E02 · " for a movie) are
// removed, so one template works for shows and movies.
import { normalizePath, SXE, NXN, SEASON_DIR, SPECIALS_DIR, EP_ONLY, LEADING_NUM, episodeInfo } from './media-order.js';

const SEP = /[\\/]+/;
const JUNK = /[[(]?\b(2160p|1080p|720p|480p|4k|uhd|hdr10?|dv|x26[45]|h\.?26[45]|hevc|avc|xvid|divx|web[ .-]?(dl|rip)|webrip|bluray|blu-ray|bdrip|brrip|dvdrip|hdtv|hdrip|aac(2\.0)?|ac3|eac3|ddp?5\.1|dts(-hd)?|atmos|10bit|8bit|proper|repack|extended|unrated|remux|amzn|nf|hulu|dsnp)\b[\])]?/gi;
const YEAR = /[[(]?\b((?:19|20)\d\d)\b[\])]?/;

function tidy(s) {
  let out = String(s || '');
  // dotted / underscored release names → spaces
  if (!/ /.test(out) || /[._]\S+[._]/.test(out)) out = out.replace(/[._]+/g, ' ');
  out = out.replace(/\[[^\]]*\]/g, ' ').replace(JUNK, ' ');
  out = out.replace(/\s*-\s*[A-Za-z0-9]+$/, (m) => (/^\s*-\s*(?=[A-Z0-9]*[A-Z])[A-Z0-9]{2,}$/.test(m) && !/\s-\s/.test(m) ? '' : m)); // trailing release group "-GRP" (not " - Title", not "-06")
  return trimSeps(out.replace(/\(\s*\)/g, ' ').replace(/\s+/g, ' '));
}
const trimSeps = (s) => String(s || '').replace(/^[\s\-–—·|:,]+|[\s\-–—·|:,]+$/g, '').trim();

const lastPart = (p) => normalizePath(p).split(SEP).filter(Boolean).pop() || '';

// What is known about a programme file, relative to the instance's folder.
export function programInfo(file, folder = '') {
  const path = normalizePath(file?.path || '');
  const base = normalizePath(folder);
  const rel = base && path.toLowerCase().startsWith(base.toLowerCase()) ? path.slice(base.length + 1) : (file?.name || lastPart(path));
  const parts = rel.split(SEP).filter(Boolean);
  const name = (parts.pop() || '').replace(/\.[^.]+$/, '');
  const ep = episodeInfo(rel);
  let show = '', episodeTitle = '', year = '';
  // the last year in the name that is not at its very start ("Blade Runner 2049 (2017)" → 2017)
  let yearAt = -1;
  for (const ym of name.matchAll(new RegExp(YEAR.source, 'g'))) if (ym.index > 0) { year = ym[1]; yearAt = ym.index; }

  const m = name.match(SXE) || name.match(NXN);
  if (m) {
    show = tidy(name.slice(0, m.index).replace(YEAR, ' '));
    // skip a second episode number of a multi-episode file (S01E01E02, S01E01-E02)
    episodeTitle = tidy(name.slice(m.index + m[0].length).replace(/^[-\s]*e\d{1,4}(?![0-9])/i, '').replace(YEAR, ' '));
  } else if (ep) {
    const lm = name.match(EP_ONLY) || name.match(LEADING_NUM);
    episodeTitle = tidy(lm ? name.slice((lm.index || 0) + lm[0].length) : name);
  }
  // show from the folders: nearest one that is not a season / specials folder
  if (!show) {
    for (let i = parts.length - 1; i >= 0 && !show; i--) {
      const d = parts[i];
      if (SEASON_DIR.test(d) || SPECIALS_DIR.test(d) || SXE.test(d)) continue;
      show = tidy(d.replace(YEAR, ' '));
    }
  }
  if (!show && ep) show = tidy(lastPart(base));
  const movieTitle = tidy(yearAt > 0 ? name.slice(0, yearAt) : name) || name;
  return {
    name,
    title: ep ? (show || movieTitle) : movieTitle,
    show: show || movieTitle,
    episode: ep ? `S${String(ep.season).padStart(2, '0')}E${String(ep.episode).padStart(2, '0')}` : '',
    season: ep ? String(ep.season) : '',
    ep: ep ? String(ep.episode) : '',
    episode_title: ep ? episodeTitle : '',
    year,
    folder: lastPart(base),
  };
}

export const fmtClock = (ms) => {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

// Fills a template; unknown placeholders are left as typed.
export function renderTemplate(template, vars = {}) {
  let out = String(template || '').replace(/\{([a-z_]+)\}/gi, (all, k) => (Object.hasOwn(vars, k.toLowerCase()) ? String(vars[k.toLowerCase()] ?? '') : all));
  // drop separators around empty values: "S01E02 ·  · x", " · x", "x - "
  out = out.replace(/\s*([·|•\-–—:,])\s*(?=[·|•\-–—:,]\s)/g, '');
  out = out.replace(/\(\s*\)|\[\s*\]/g, '');
  return trimSeps(out.replace(/\s{2,}/g, ' '));
}
