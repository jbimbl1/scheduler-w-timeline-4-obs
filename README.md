# Scheduler w/ Timeline for OBS
<p align="center"><img width="2560" height="627" alt="scheduler w timeline github banner" src="https://github.com/user-attachments/assets/3f74b1c5-758e-4fb2-9e36-072cb3dd4d1d" /></p>


A browser-based playout scheduler for OBS Studio. A 24-hour timeline keeps
sliding to the left; whatever crosses the **Now** pin is played out in OBS over
the OBS WebSocket (v5) protocol.

Runs on **Windows, macOS and Linux**.

> This is an independent, free and open-source tool that works with
> [OBS Studio](https://obsproject.com). It is not affiliated with, sponsored
> or endorsed by the OBS Project. OBS and OBS Studio are trademarks of the
> OBS Project.

## Install (no setup needed)

1. Go to the **Releases** page of this repository and download the zip for
   your system:

   | System | File |
   | --- | --- |
   | Windows 10/11 | `scheduler-w-timeline-for-obs-windows-x64.zip` |
   | macOS, Apple Silicon (M1–M4) | `scheduler-w-timeline-for-obs-macos-arm64.zip` |
   | macOS, Intel | `scheduler-w-timeline-for-obs-macos-x64.zip` |
   | Linux (x64) | `scheduler-w-timeline-for-obs-linux-x64.zip` |
   | Linux (ARM64, e.g. Raspberry Pi 5) | `scheduler-w-timeline-for-obs-linux-arm64.zip` |

2. Unzip it anywhere (your settings and schedule are saved in a `data`
   folder next to it, so pick a place you keep).
3. Start it:
   - **Windows**: double-click `Start Scheduler.bat`. If SmartScreen warns,
     click *More info → Run anyway*.
   - **macOS**: right-click `Start Scheduler.command` → **Open** → **Open**
     (needed once, because the app is not signed by Apple). If macOS still
     refuses, run this once in Terminal from the unzipped folder:
     `xattr -dr com.apple.quarantine .`
   - **Linux**: run `./start.sh` in a terminal.
4. Your browser opens <http://localhost:3000>. Keep the launcher window open
   while the scheduler runs; close it (or press `Ctrl+C`) to stop.

The download includes its own Node.js runtime and `ffprobe`, so nothing else
has to be installed apart from OBS.

Requirements: OBS Studio 28+ with **Tools → WebSocket Server Settings →
Enable WebSocket server** turned on. MPV instances also need the obs-mpv
plugin and `yt-dlp` (found in the plugin folder, on `PATH`, in Homebrew's
folder, or wherever `YTDLP_PATH` points). Text instances use the *Text (GDI+)*
source on Windows and *Text (FreeType 2)* on macOS / Linux; both work.

## Run from source

Needs Node.js 18 or newer.

```bash
git clone <this repository's URL>
cd scheduler-w-timeline-for-obs
npm install
npm start
```

Or just run the launcher (`Start Scheduler.bat`, `Start Scheduler.command`,
`./start.sh`): it installs dependencies on first run.

Environment variables: `PORT=…` to use another port (default 3000),
`NO_BROWSER=1` to not open a browser tab (headless / service use),
`YTDLP_PATH=…` to point at a specific yt-dlp.

## Publishing a new version (maintainers)

Pushing a tag builds the zips for every platform on GitHub Actions and
attaches them to a GitHub Release:

```bash
git tag v1.0.0
git push origin v1.0.0
```

Every push to `main` also runs the tests on Windows, macOS and Linux.

## First run

The setup screen asks for:

1. OBS WebSocket server IP, port and password (press **Test connection**).
2. The OBS scene to drive. Its sources become the timeline layers.
3. One or more media folders (videos, images, audio; subfolders included).

Everything is saved under `data/` next to the server (`config.json`,
`schedule.json`, `templates.json`).

## Main screen

- **Top left**: On Air / Off Air indicator ("Air status unknown" while OBS is
  not connected), 24-hour clock, date (the full date is in the tooltip) and
  the OBS connection.
- **Go Live / Go Offline**: starts or stops the OBS stream and mirrors OBS
  state. Go Offline asks first.
- **Sync**: re-reads the scene's sources from OBS and rebuilds the layers
  in the same top-to-bottom order OBS shows. Clips stay attached to layers
  by source name; cards whose source is gone are removed, and a message says
  how many.
- **Settings** (sliders icon): same form as setup.
- **Sidebar** (panel icon): shows or hides the sidebar with the **Media** and
  **Templates** tabs. In a window narrower than 900 px it starts closed and
  opens over the timeline.
- Below these are the timeline tools and the save state. Edits are saved on
  their own; if that fails it says **Not saved. Retry**, keeps the edits and
  tries again, also after the connection to the server comes back.
- A line under the top bar appears while the scheduler server or OBS cannot
  be reached.

### Sidebar

- **Media** is a folder tree: folders first, then files, both A→Z. Every row
  has an **fx** button. Drag a file onto a layer to place it directly, or
  double-click / fx to open the instance modal first. Folders can be dropped
  or opened too: they become **sequence** or **random** instances (see below).
- **Templates** are listed A→Z with **fx** (place with schedule), **✎**
  (edit in the template editor) and **×** (delete). Drag a template onto a
  layer to place it directly.
- **Video Instance**: click, or drag onto a Media Source or VLC Source layer
  (not mpv). It plays videos from a folder (TV Shows, Movies…) inside the
  card's time:
  - **Order**: *Sequential* plays one video per occurrence: #1 on the first
    occurrence, #2 on the next one (tomorrow, next week… per the repeat rule),
    and so on, wrapping around. *Random* fills the card with as many random
    videos as fit, a new random line-up every time the card appears (its first
    video never repeats the previous occurrence's first). Each video gets its
    commercials at the set **Length of each break**: *Within only* = the
    breaks inside every video; *After only* = one break after every video;
    *Both* = the breaks inside and one after. Time left over once no other
    video fits stretches the breaks inside (Within only) or goes to the last
    break (After only / Both); with *None* the layer is empty for the rest.
  - **Episode order**: sub-folders are included (e.g. `Season 1`, `Season 2`),
    and videos play by their episode numbers rather than by file name:
    `S01E02`, `s1e2`, `S01 E02`, `1x02`, or a number / `Episode 3` / `E03`
    inside a `Season N` / `Series N` folder. Specials (season 0 or a
    `Specials` folder) play after the regular seasons, and files without
    episode numbers (extras, movies) play last in name order. *Start at
    episode* lists the videos in this order.
  - **Commercials** (picked at random from a commercials folder):
    *None* = just the video (cut if longer than the card); *Within only* =
    the video is cut by **Breaks within each video** evenly spaced breaks that
    share the leftover time, and resumes where it left off; *After only* =
    commercials fill the time after the video; *Both* = breaks of a set
    length inside, the rest after. (Those are for Sequential; Random is
    described above.)
  - **Bumpers**: a video played at the start of every break (before
    commercials) and one played at the end of each break inside the video
    (coming back). The after-video block gets only the first. They take their
    time from the break.
  - **On-screen graphics** (optional): pick OBS sources in the scene for a
    **bug** (default source `image_bug`, with a png you pick to put into it) and the **programme title / subtitle** (text sources, always in capitals, e.g.
    `program_title`, `program_subtitle`), shown only while the programme
    plays, never over commercials or bumpers. The title and subtitle
    templates start empty (the fields show an example as placeholder text);
    a template left empty keeps its text source hidden, and the timeline
    card then shows the file name. The titles show for the first N
    seconds of every programme part (0 = all the time); the bug stays up.
    An **ads label** text source (e.g. `ads_label`) shows only during
    commercials. All three texts are templates:
    `{title}` `{show}` `{episode}` (S01E02) `{season}` `{ep}`
    `{episode_title}` `{year}` `{name}` `{folder}` `{part}`, and for the ads
    label also `{ad_name}` `{ad_number}` `{ad_count}` `{remaining}` (time left
    in the break, counting down). Separators next to empty values are
    dropped, so `{episode} · {episode_title} · {year}` reads
    `S01E02 · The Dundies` for a show and `1999` for a movie. These sources
    are driven by the instance while it plays, not by their own layers.
    The title and subtitle are set in **Tw Cen MT Std SemiBold** at size
    **250** (title) and **155** (subtitle) by default; change the font or size
    in the modal, or clear the font to keep whatever is set in OBS.
  - On the timeline the card shows exactly what is sent to `program_title`
    (the title template, in capitals) instead of file names: inside each
    programme part, cut with "…" to fit (zoom in to read it in full), and in
    the card's label above the parts.
  - Video and commercial lengths come from the scanned media; the card is
    striped where commercials (amber) and bumpers (teal) fall, and the modal
    previews what the first occurrence will play.
- **Browser Instance**: click to configure a browser-source instance, or drag
  it onto the Browser Source layer.
- **Text Instance**: click or drag onto a Text source layer. The modal holds
  the text, font, size, bold/italic, colour and alignment, applied to the OBS
  text source (GDI+ or FreeType 2) when the card goes live.
- **Countdown Instance**: click or drag onto a Text source layer. Type the
  time to count down from as `HH:MM:SS`, `MM:SS` or `SS` (e.g. `1:30:00`,
  `05:00`, `45`); it is shown in the same shape unless "Display as" picks
  another. The card's End follows the countdown length. While the card is live
  the server rewrites the text source every second, reaching `00:00` when time
  is up and holding there if the card is longer. Same font options as Text.
- **Show Source**: a visibility-only card for any source (camera, capture,
  group, anything). Drag it onto a layer, or double-click an empty spot on a
  layer. The source is shown while the pin is inside the card and hidden
  otherwise; nothing else about it is changed.
- **MPV Instance**: click or drag onto an **mpv Media** layer (the obs-mpv
  plugin's source. Find it at https://github.com/jbimbl1/mpv-source-obs-plugin).
  Holds a URL — a YouTube video or playlist, a stream, or a
  file path — plus optional title/artist, quality cap, loop and shuffle.
  **Fetch info** asks yt-dlp for the title, artist and length, so the card
  gets the real duration. Titles like `Artist - Song (Official Video)` are
  split into artist and title and cleaned with the music-caption patterns
  (an auto-generated `… - Topic` channel gives the artist). Playback uses
  mpv's own YouTube handling, so no YouTube UI, end screens or ads appear.
  - **Playlist mode**: Fetch info on a playlist URL lists every song as a
    pill (title, artist, length). Drag the grip or use ↑ ↓ to reorder, × to
    remove, and edit a title or artist if needed. Songs whose length the
    playlist listing lacks are looked up one by one. **Add instance** puts
    one card per song on the mpv layer, back to back (marked `♫ 3/12`). On
    the timeline, drag a song card onto another spot inside its run to move
    it there (the run repacks), × removes one and the rest close up, and
    trimming a card's end moves the songs after it. Dragging a card outside
    its run takes it out of the playlist. Untick playlist mode to play the
    playlist URL as one card instead.
  - **Load time allowance** (default 5 s): mpv has to resolve a YouTube
    URL and buffer it before the first frame, so the video runs that much
    behind its card. Each card is made the video's length plus this
    allowance so the end is not cut off, and if mpv is still playing when
    the card ends, the server lets it finish for up to the same allowance
    (log `⏳ … letting X finish`); the next card then starts from its
    beginning instead of seeking forward.

Card lengths: video and audio cards take the real length of the file. The
server reads it with a bundled `ffprobe` (from ffmpeg, installed through
`@ffprobe-installer/ffprobe`, no system install needed) when the folders are
scanned, caches it in `data/durations.json`, and falls back to a container
parser for anything ffprobe rejects. A dropped card appears immediately; if
its length is not known yet it starts at the default and stretches as soon as
the server has read it. If a length cannot be read at all, a toast says so. Every other card (image, browser, text, show, folder slot) starts at the
default length of 5 minutes and can be trimmed or edited.

### The instance modal

Opened by double-click / fx on a sidebar item, by double-click on a timeline
card, or from the card's right-click menu. The positive button says **Add
instance** (or **Apply** when editing). Sections:

- **Instance**: name, layer (OBS source), and for folders the playback mode.
- **Schedule**: start and end date/time, seek (h:mm:ss into the media).
- **Repeat**: none / daily / weekly (pick weekdays) / monthly / yearly, ending
  never, on a date, or after N occurrences. Each occurrence shows on the
  timeline with a ↻ mark.
- **Source settings**: the OBS options for the layer's source type (Media
  Source: loop, speed, restart on activate, hardware decode…; Image Source;
  VLC Source; mpv Media (obs-mpv plugin); Image Slide Show; Browser Source: URL, size, FPS, CSS…).
- **Audio**: volume (dB), mute, monitoring.
- **Video filters** (video/image): Color Correction, Crop/Pad, Sharpen.
- **Audio filters** (video/audio): Gain, Compressor, Limiter, Noise Suppression.
- **Transform**: override position, scale, rotation and crop for this instance.

Template instances only get Schedule, Seek and Repeat; filters are per item.

### Sequence and random

Open a folder with fx (or drop it on a layer):

- **Sequence** plays the next file every time the instance occurs: episode 1
  on the first occurrence, episode 2 on the next, and so on, wrapping around.
  Files play in episode order, sub-folders included, using the same rules as
  the Video Instance: episode numbers (`S01E02`, `1x02`, or `E03` / `03 -`
  inside a `Season N` folder) decide the order, specials come after the
  regular seasons, and files without numbers follow in natural name order
  (`Clip 2` before `Clip 10`). *Start at episode* lists the files in this
  order. A repeat rule is required so there are at least two
  occurrences. The card shows which episode each occurrence will play.
- **Random** picks a random file from the folder for each occurrence (the
  pick is fixed per occurrence so the card and the playout agree).

### Music captions (now / next)

Settings has a **Music captions** section for music-video layers. For every
video on a selected layer the scheduler plays a caption sequence twice: shortly
after the video starts (default 5 s) and again before it ends (default 30 s
before). Each sequence shows the NOW bug (image + the song's title and artist),
holds it (8 s), hides it, waits (3 s), then shows the NEXT bug for whatever the
timeline plays next on that layer.

- OBS side: create two text sources (default names `music_title` and
  `music_subtitle`) and one image source (`now_next`). Set font, size, colour
  and each source's **Show / Hide Transition** in OBS; the scheduler only
  writes the text and the image file, so those stay as you set them.
- The bug images (`now.png`, `next.png`) live in a folder you configure.
- Title and artist come from the file's tags when it has them, otherwise from
  the file name (`Artist - Title`). The title is run through a list of regular
  expressions that remove things like `(Official Music Video)`, `[HD]`, `4K`
  or `| Channel`; the list is editable and the form previews the result.
  The title gets a configurable indent (default four spaces) so it lines up
  with the bug.
- Videos too short for both sequences get only the first; a clip that is not
  music (image, browser, text) shows no captions.

### Timeline

- The pin marks the present. Past clips are dimmed; the clip under the pin
  gets a white outline; a green dot in the layer header shows the layer is
  playing.
- Each layer header has an **auto-hide switch**. On (blue, the default): the
  source is hidden in OBS whenever nothing is scheduled on that layer and
  shown while a card is under the pin. Off (grey): the app only
  shows the source when a card plays and otherwise leaves it exactly as it
  is in OBS, so a camera, logo or looping background stays up between
  cards. The setting is saved with the schedule and survives **Sync**.
- Default zoom shows 24 hours. `+` / `-` / `24h` buttons, `Ctrl`+wheel to
  zoom around the cursor, wheel (or drag the ruler / Hand tool) to pan,
  **Now** to jump back.
- Tools: **Selection** (`V`) move, trim edges, shift-click / marquee select,
  alt-click to pick one card out of a template group; **Razor** (`C`) split;
  **Hand** (`H`) pan; **Snap** (`S`).
- **Razor split**: the left part keeps its seek, the right part seeks to the
  split point (shown with ⇥ and "seek …"), so commercials can be inserted
  into a movie without restarting it. Cards with nothing to seek in (image,
  text, browser, Show Source, Video Instance) are just cut in two.
- When the layers do not all fit, scroll them with the wheel over the layer
  names, `Alt`+wheel, the scrollbar or `PageUp` / `PageDown`.
- Short cards never shrink below 8 px, so a 13-second sting is still visible
  and grabbable at the 24-hour zoom; hover a card that does not show all of
  its text for a tooltip with its name, times and length, or zoom in to see
  it full size.
- Each card has an **×** badge to remove it (on a narrow card it shows while
  the card is hovered or selected). Double-click opens the instance
  modal. Right-click: Edit, Split at Now, Duplicate, Save selection as
  template, Delete.
- Shortcuts: `Enter` edit, `Delete`, `Ctrl+Z` / `Ctrl+Y`, `Ctrl+D` duplicate,
  `Ctrl+A`, `Ctrl+K` split at Now, `0` reset zoom, `N` go to Now, `Esc`.

### Templates

Two ways to create one:

1. Select cards on the timeline and press **From selection** (or right-click
   → Save selection as template). The template editor opens pre-filled.
2. Press **+ Create template**. A separate page with an empty, static
   timeline opens (times are offsets from the template start). Drag media
   onto the layers, name it, **Save template**.

A template keeps everything its cards carry: media or folder mode, text
with font, size and colour, browser URL and options, OBS source settings,
audio, filters and transform. Only the placement (layer, start, repeat) is
decided when the template is placed; edit a card inside the editor
(double-click) to change its settings before saving.

Placing a template expands it into a group of cards (clicking one selects
the whole group). With the fx / double-click route you set start, end, seek
into the template and a repeat rule first.

### Playout

The server (not the browser) runs the playout, so it keeps going if the tab is
closed. Every 100 ms it checks which occurrence is under the pin on each layer:

- Instance starts → the layer's source gets the file (or the browser URL),
  the per-instance source settings, volume/mute/monitoring, the filters
  (created as `tl_*` filters on the source) and transform; the scene item is
  enabled and media is restarted, then seeked to the instance's seek plus
  any lateness if the server started mid-clip.
- OBS needs a moment to open a file, so a video runs a few hundred ms
  behind its card. A media card that ends where its file ends is therefore
  let play to its natural end (OBS reports the media as finished) before the
  layer moves on, for at most 2 seconds; the server logs `⏳ … letting X
  finish`. A card trimmed shorter than its file switches exactly at its end.
  The following clip plays from its own seek point when it starts within a
  few seconds of schedule; only when the server joins a clip more than 3 s
  late (restart, schedule edit) does it seek forward to catch up.
- Instance ends with nothing after it → the scene item is disabled and the
  `tl_*` filters are removed. Layers with nothing scheduled are kept
  disabled, so the app owns the visibility of every source in the scene. A
  layer whose auto-hide switch is off is never hidden by the app; only its
  `tl_*` filters are removed when its card ends.
- Seeking waits until OBS reports the media as playing, then seeks once.
  OBS lands on the nearest keyframe before the target, so a seek can start
  a few seconds early depending on how the file was encoded (the server log
  reports how far). Re-encoding with a short keyframe interval tightens it.
- If OBS fails to start the stream (bad server/key, no RTMP server listening)
  the Go Live button returns to idle and a toast explains why.
- Overlapping cards on one layer: the most recently started wins.
- Finished non-repeating cards older than 24 hours are pruned automatically.

## Layout

```
server/index.js        HTTP + WebSocket API, config, schedule, templates
server/obs.js          OBS WebSocket bridge (settings, filters, transform, seek)
server/scheduler.js    Playout engine
server/media.js        Media folder scanner
shared/occurrences.js  Repeat rules → occurrences (server + browser)
shared/media-order.js  Natural ordering, sequence / random picking
public/js/timeline.js  Canvas timeline (zoom, tools, snapping, groups, static mode)
public/js/modal.js     Instance modal
public/js/sidebar.js   Media tree / Templates sidebar
public/js/template-editor.js  Template editor page
public/js/app.js       Wiring, clock, Go Live, shortcuts
public/js/setup.js     Setup / Settings form
public/js/dialog.js    Confirm dialog
public/js/type-icons.js  Glyph per instance type (sidebar tiles, cards)
```

`npm test` runs the unit tests (occurrences, ordering, playout diff).

## License

MIT, see [LICENSE](LICENSE). The release downloads also bundle Node.js (MIT)
and ffprobe from FFmpeg (GPL-3.0), which keep their own licenses; see
[THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md) for details and where to get
the ffprobe source code.
