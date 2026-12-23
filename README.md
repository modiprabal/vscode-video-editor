<p align="center">
  <img src="media/icon.png" alt="Quick Video Editor icon" width="96" height="96" />
</p>

<h1 align="center">Quick Video Player &amp; Editor</h1>

<p align="center">
  Play MP4, MOV, MKV, and WebM videos (including AAC, VP9, and HEVC) inside VS Code with a clean player by default and opt-in visual trimming, cropping, Universal H.264 conversion, GIF export, and &lt;10 MB GitHub compression.
</p>

<p align="center">
  <a href="https://marketplace.visualstudio.com/items?itemName=modiprabal.quick-video-editor">
    <img src="https://img.shields.io/visual-studio-marketplace/v/modiprabal.quick-video-editor?label=VS%20Code%20Marketplace&color=0ea5e9" alt="VS Code Marketplace Version" />
  </a>
  <a href="https://marketplace.visualstudio.com/items?itemName=modiprabal.quick-video-editor">
    <img src="https://img.shields.io/visual-studio-marketplace/i/modiprabal.quick-video-editor?color=38bdf8" alt="VS Code Marketplace Installs" />
  </a>
  <a href="LICENSE">
    <img src="https://img.shields.io/badge/license-MIT-green" alt="MIT License" />
  </a>
  <img src="https://img.shields.io/badge/bundle-%3C400%20KB-brightgreen" alt="Lightweight Bundle" />
</p>

---

VS Code's built-in video preview runs on Chromium without proprietary AAC audio codecs, showing:

> `This video's audio uses the AAC codec, which can't be played in the video preview.`

**Quick Video Player & Editor** fixes AAC, VP9, and HEVC video playback automatically out of the box **and** gives developers the visual editing tools they actually need when working with screen recordings, PR demos, Playwright/Cypress test videos, and README assets - all 100% offline inside VS Code, Cursor, Windsurf, and Antigravity.

## Why Quick Video Player & Editor?

- **Fixes AAC audio with zero setup**: Ships with an ultra-lightweight (`< 400 KB` total bundle, MIT-licensed) WebAssembly AAC decoder so MP4/MOV audio plays immediately even if you do not have FFmpeg installed.
- **Hybrid FFmpeg + WebAssembly engine**: Automatically uses your system `ffmpeg` when available for instant native speed on large files, and falls back seamlessly to built-in WebAssembly + WebCodecs when `ffmpeg` is not installed.
- **Visual timeline trimmer with live audio waveform**: Spot dead air or silence at the start and end of screen recordings on a 220-bar audio waveform and drag the `[` / `]` handles to trim with live A-B loop playback.
- **Interactive video cropping**: Crop out browser chrome, desktop bars, or frame vertical/square clips using `16:9`, `9:16`, `1:1`, `4:3`, `4:5`, or `Free` presets with rule-of-thirds grid, `Swap W/H`, and `Max Fit`.
- **Developer-focused one-click exports**:
  - **MP4 (Trim & Crop)**: Clean, fast-start H.264/MP4 output.
  - **GitHub PR Ready (`< 10 MB` MP4)**: Automatically computes target bitrate and resolution scaling so your demo clip fits under GitHub's 10 MB PR/Issue upload limit.
  - **Animated GIF**: Palette-optimized GIF export for READMEs and documentation.
  - **WebM (VP9)**: Web-ready VP9/Opus video export.
  - **Strip Audio toggle**: Mute mic or background noise on exported clips in one click.
  - **Copy / Save Frame (PNG)**: Press `Cmd/Ctrl + C` (or right-click -> **Copy Current Frame**) to copy the current cropped video frame straight to your clipboard as a crisp PNG.

## Installation

### VS Code Marketplace

1. Open **Extensions** (`Cmd+Shift+X` / `Ctrl+Shift+X`).
2. Search for **Quick Video Editor** (`modiprabal.quick-video-editor`).
3. Click **Install**.

Or run from Quick Open (`Cmd+P` / `Ctrl+P`):

```text
ext install modiprabal.quick-video-editor
```

### Install from VSIX (VS Code / Cursor / Antigravity / VSCodium)

Package locally with `npm run package` (or download a `.vsix` release), then open **Extensions -> `...` -> Install from VSIX...**, or run:

```bash
code --install-extension quick-video-editor-0.1.0.vsix
```

## Quick Start

1. **Clean Video Preview by default**: Click any `.mp4`, `.mov`, `.m4v`, `.webm`, `.mkv`, or `.avi` file in the Explorer. It opens in a distraction-free **Preview Mode** with working AAC audio, timeline scrubber, speed/volume controls, and one-click **Copy Frame**.
2. **Click `✎ Edit` when you want to edit**: Click **Edit** (or press `E`) to reveal the visual editing workspace:
   - **Trim**: Drag the amber **In** and **Out** handles along the 220-bar audio waveform (or press `[` / `]`).
   - **Crop**: Pick an aspect ratio preset (`16:9`, `9:16`, `1:1`, `4:3`, `4:5`, or `Free`) in the top bar and drag the crop box or handles.
   - **Export**: Save as **MP4**, **GitHub PR Ready (`<10 MB`)**, **WebM**, **Animated GIF**, or **Current Frame (PNG)**, with an optional **Strip Audio** checkbox.
3. **Exit editing anytime**: Click **Done Editing** / **Close Edit** (or press `Esc`) to return to the clean video preview.

## Keyboard Shortcuts

| Action | Shortcut |
| :--- | :--- |
| Play / Pause | `Space` (or click video) |
| Toggle Edit Mode | `E` (`Esc` to exit Edit Mode) |
| Seek `-2s` / `+2s` (Preview Mode) | `Left / Right Arrow` |
| Mute / Unmute preview audio | `M` |
| Step backward / forward 1 frame | `,` / `.` |
| Set Trim Start (`In`) / End (`Out`) (Edit Mode) | `[` or `I` / `]` or `O` |
| Nudge focused Trim handle (Edit Mode) | `Left / Right Arrow` (`Shift` for `0.5s`) |
| Toggle Loop Trim (Edit Mode) | `L` |
| Toggle Rule-of-Thirds Crop Grid (Edit Mode) | `G` |
| Reset Trim & Crop (Edit Mode) | `R` |
| Copy current frame PNG to clipboard | `Cmd/Ctrl + C` |
| Export & Save as New (Edit Mode) | `Cmd/Ctrl + S` |

## Configuration

All settings live under `quickVideoEditor.*` in VS Code Settings:

| Setting | Type | Default | Description |
| :--- | :--- | :---: | :--- |
| `quickVideoEditor.ffmpegPath` | `string` | `""` | Optional custom path to `ffmpeg`. Empty auto-detects system `ffmpeg` and falls back to built-in WebAssembly + WebCodecs. |
| `quickVideoEditor.cropPresets` | `array` | 5 presets | Aspect ratio presets shown in the crop toolbar (`16:9`, `9:16`, `1:1`, `4:3`, `4:5`). |
| `quickVideoEditor.githubTargetSizeMB` | `number` | `9.5` | Target maximum file size (MB) for the `GitHub PR Ready (<10 MB)` preset. |
| `quickVideoEditor.gifFps` | `number` | `12` | Default frame rate (FPS) for Animated GIF exports. |
| `quickVideoEditor.gifMaxWidth` | `number` | `640` | Maximum width in pixels for Animated GIF exports (`0` keeps full cropped width). |
| `quickVideoEditor.confirmOverwrite` | `boolean` | `true` | Show a confirmation dialog before overwriting an existing video file. |

## License

MIT
