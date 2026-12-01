# Third-party software

Scheduler w/ Timeline for OBS is licensed under the MIT License (see
`LICENSE`). The release downloads also contain the third-party software
below, each under its own license. That software is not covered by this
project's MIT License.

## ffprobe (FFmpeg) — GPL-3.0

The release zips contain a prebuilt `ffprobe` executable, part of the FFmpeg
project (<https://ffmpeg.org>), copyright the FFmpeg developers. The builds
are distributed through the npm package `@ffprobe-installer/ffprobe` and are
licensed under the **GNU General Public License, version 3** (see
`licenses/GPL-3.0.txt` in the release zip, or
<https://www.gnu.org/licenses/gpl-3.0.txt>).

ffprobe is a separate program: this application runs it as an independent
process to read media durations and is not linked with it. The exact build in
each zip is recorded in `licenses/ffprobe-version.txt`.

Source code for ffprobe / FFmpeg:

- FFmpeg source releases: <https://ffmpeg.org/download.html#get-sources>
  and the FFmpeg git repository: <https://git.ffmpeg.org/ffmpeg.git>
  (mirror: <https://github.com/FFmpeg/FFmpeg>). The version line in
  `licenses/ffprobe-version.txt` names the release or git commit used.
- Builders of the binaries, who also publish their build sources and scripts:
  - Windows: <https://www.gyan.dev/ffmpeg/builds/>
  - macOS: <https://evermeet.cx/ffmpeg/>
  - Linux: <https://johnvansickle.com/ffmpeg/>
- npm packages: <https://github.com/SavageCore/node-ffprobe-installer>

On request the project maintainer will also provide a copy of the
corresponding source code for the ffprobe build included in any release, for
at least three years after that release; open an issue on this project's
GitHub repository to ask.

## Node.js — MIT

The release zips contain the Node.js runtime (`runtime/node` or
`runtime/node.exe`), copyright Node.js contributors, licensed under the MIT
License. Node.js itself includes third-party components under their own
licenses; the full text is in `licenses/Node.js-LICENSE.txt` in the release
zip and at <https://github.com/nodejs/node/blob/main/LICENSE>.

## npm packages

The release zips contain these npm packages and their dependencies in
`node_modules/`. Each package's license text is in its own folder there.

| Package | License |
| --- | --- |
| express | MIT |
| ws | MIT |
| obs-websocket-js | MIT |
| music-metadata | MIT |
| @ffprobe-installer/ffprobe | LGPL-2.1 (installer package; the binary itself is GPL-3.0, see above) |

Their dependencies are licensed under MIT, ISC, BSD-3-Clause or
MIT/CC0-1.0. A full list with versions is in `licenses/npm-packages.txt` in
the release zip.

## Trademarks

OBS and OBS Studio are trademarks of the OBS Project. This project is an
independent tool that works with OBS Studio; it is not affiliated with,
sponsored or endorsed by the OBS Project.
