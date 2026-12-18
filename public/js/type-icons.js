// One glyph per instance type, shared by the sidebar tiles (inline SVG) and
// the timeline cards (canvas Path2D), so a tile and its card look alike.
// Every value is a single path drawn on a 24 x 24 viewBox, stroked, not filled.
export const TYPE_ICONS = {
  // television set
  tv: 'M4 7h16a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V8a1 1 0 0 1 1-1zM8 3l4 4 4-4',
  // globe
  browser: 'M12 3a9 9 0 1 0 0 18a9 9 0 1 0 0-18zM3 12h18M12 3c2.5 2.6 3.8 5.6 3.8 9s-1.3 6.4-3.8 9c-2.5-2.6-3.8-5.6-3.8-9s1.3-6.4 3.8-9z',
  // capital T
  text: 'M5 7V5h14v2M12 5v14M9 19h6',
  // stopwatch
  countdown: 'M12 6a7.5 7.5 0 1 0 0 15a7.5 7.5 0 1 0 0-15zM12 10v3.5l2.5 1.5M9.5 3h5',
  // eye
  show: 'M2.5 12S6 5.5 12 5.5S21.5 12 21.5 12S18 18.5 12 18.5S2.5 12 2.5 12zM12 9a3 3 0 1 0 0 6a3 3 0 1 0 0-6z',
  // play button in a circle
  mpv: 'M12 3a9 9 0 1 0 0 18a9 9 0 1 0 0-18zM10 8.5v7l6-3.5z',
};

// Same stroke style as `.tool svg`, set as attributes so it works anywhere.
// Decorative: the label next to it carries the meaning.
export function typeIconSvg(key) {
  const d = TYPE_ICONS[key];
  if (!d) return '';
  return `<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="${d}"/></svg>`;
}
