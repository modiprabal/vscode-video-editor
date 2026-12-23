# Changelog

## 0.1.2 - 2026-12-23

- Added automatic fast H.264 preview transcoding (paired with synced 48kHz WAV audio) for VP9-in-MP4/MOV, HEVC, ProRes, MPEG-4, and 10-bit/4:4:4/4:2:2 video streams, plus a `videoWidth === 0` black-screen fallback and macOS symlinked tmpdir root support (#8, #9).
- Renamed display title to **Quick Video Player & Editor** (keeping extension ID `modiprabal.quick-video-editor` for seamless updates) and clarified the primary MP4 export option as `MP4 (Universal H.264 / QuickTime & VS Code)`.

## 0.1.1 - 2026-12-23

- Fixed audio crackling during playback of MP4/MOV videos with AAC audio by replacing aggressive 55ms hard seeks with smooth `playbackRate` drift nudges (`+/- 3%`), a 750ms hard-resync cooldown, buffering `waiting`/`playing` sync, and native 48kHz timestamp-aligned PCM extraction (#1, #2).
- Fixed video viewport shrinking when hovering over the preview timeline scrubber by replacing the hover height mutation with a GPU-composited `scaleY(1.25)` highlight (#3, #4).

## 0.1.0 - 2026-12-23

- Initial release of **Quick Video Editor** (`modiprabal.quick-video-editor`).
- Hybrid audio & media engine: automatic AAC audio decoding via built-in MIT WebAssembly decoder (zero external setup) with automatic native `ffmpeg` acceleration when installed.
- Visual 220-bar audio waveform timeline with draggable Trim In/Out handles, frame stepping, playback speed (`0.25x` to `2.0x`), and A-B trim looping.
- Interactive aspect-ratio video cropper (`16:9`, `9:16`, `1:1`, `4:3`, `4:5`, `Free`, `Swap W/H`, `Max Fit`, and rule-of-thirds grid).
- Developer export presets: High-Quality MP4, GitHub PR Ready (`< 10 MB` auto-bitrate MP4), WebM (VP9), Palette-Optimized Animated GIF, Strip Audio option, and one-click Copy/Save Frame PNG.
