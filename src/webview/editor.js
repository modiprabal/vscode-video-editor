import { exportVideoInWebview } from "./webExporter.js";

const vscode = acquireVsCodeApi();

const dom = {
  appRoot: document.getElementById("appRoot"),
  editToolbar: document.getElementById("editToolbar"),
  presetList: document.getElementById("presetList"),
  cropSubTools: document.getElementById("cropSubTools"),
  btnSwapRatio: document.getElementById("btnSwapRatio"),
  btnMaxFit: document.getElementById("btnMaxFit"),
  btnGrid: document.getElementById("btnGrid"),
  btnResetAll: document.getElementById("btnResetAll"),
  btnExitEditTop: document.getElementById("btnExitEditTop"),
  codecBadge: document.getElementById("codecBadge"),
  engineBadge: document.getElementById("engineBadge"),
  stage: document.getElementById("stage"),
  viewport: document.getElementById("viewport"),
  videoEl: document.getElementById("videoEl"),
  audioEl: document.getElementById("audioEl"),
  cropCanvas: document.getElementById("cropCanvas"),
  playPulse: document.getElementById("playPulse"),
  playPulseIcon: document.getElementById("playPulseIcon"),
  previewToast: document.getElementById("previewToast"),
  busyOverlay: document.getElementById("busyOverlay"),
  busyTitle: document.getElementById("busyTitle"),
  busyProgress: document.getElementById("busyProgress"),
  contextMenu: document.getElementById("contextMenu"),
  ctxToggleEditLabel: document.getElementById("ctxToggleEditLabel"),
  btnPlay: document.getElementById("btnPlay"),
  iconPlay: document.getElementById("iconPlay"),
  iconPause: document.getElementById("iconPause"),
  playLabel: document.getElementById("playLabel"),
  btnPrevFrame: document.getElementById("btnPrevFrame"),
  btnNextFrame: document.getElementById("btnNextFrame"),
  btnSetIn: document.getElementById("btnSetIn"),
  btnSetOut: document.getElementById("btnSetOut"),
  btnLoopTrim: document.getElementById("btnLoopTrim"),
  btnResetTrim: document.getElementById("btnResetTrim"),
  timeCurrent: document.getElementById("timeCurrent"),
  timeDuration: document.getElementById("timeDuration"),
  trimDurationBadge: document.getElementById("trimDurationBadge"),
  speedSelect: document.getElementById("speedSelect"),
  btnMutePreview: document.getElementById("btnMutePreview"),
  iconVolOn: document.getElementById("iconVolOn"),
  iconVolOff: document.getElementById("iconVolOff"),
  volumeRange: document.getElementById("volumeRange"),
  btnPreviewCopyFrame: document.getElementById("btnPreviewCopyFrame"),
  btnOpenEdit: document.getElementById("btnOpenEdit"),
  btnCloseEditBottom: document.getElementById("btnCloseEditBottom"),
  timelineTooltip: document.getElementById("timelineTooltip"),
  timelineWrap: document.getElementById("timelineWrap"),
  waveformCanvas: document.getElementById("waveformCanvas"),
  scrubberFill: document.getElementById("scrubberFill"),
  hoverLine: document.getElementById("hoverLine"),
  trimShadeLeft: document.getElementById("trimShadeLeft"),
  trimShadeRight: document.getElementById("trimShadeRight"),
  trimWindow: document.getElementById("trimWindow"),
  handleIn: document.getElementById("handleIn"),
  handleOut: document.getElementById("handleOut"),
  playhead: document.getElementById("playhead"),
  metaFile: document.getElementById("metaFile"),
  metaSource: document.getElementById("metaSource"),
  metaCrop: document.getElementById("metaCrop"),
  metaTrim: document.getElementById("metaTrim"),
  statusMessage: document.getElementById("statusMessage"),
  exportPreset: document.getElementById("exportPreset"),
  muteExportCheck: document.getElementById("muteExportCheck"),
  outputName: document.getElementById("outputName"),
  btnCopyFrame: document.getElementById("btnCopyFrame"),
  btnSaveNew: document.getElementById("btnSaveNew"),
  btnOverwrite: document.getElementById("btnOverwrite"),
};

const EXT_FOR_PRESET = {
  mp4: ".mp4",
  github: ".mp4",
  webm: ".webm",
  gif: ".gif",
  png: ".png",
};

const state = {
  editMode: false,
  fileName: "",
  stem: "video",
  ext: ".mp4",
  fileSizeBytes: 0,
  videoUrl: "",
  audioUrl: null,
  hasExternalAudio: false,
  ffmpegAvailable: false,
  audioEngineUsed: "wasm",
  requestedPreviewTranscode: false,
  sourceWidth: 0,
  sourceHeight: 0,
  duration: 0,
  trimStart: 0,
  trimEnd: 0,
  loopTrim: true,
  isPlaying: false,
  playbackRate: 1,
  volume: 1,
  previewMuted: false,
  waveform: [],
  presets: [],
  activePresetId: "off",
  lockedRatio: null,
  showGrid: true,
  crop: null,
  userEditedFileName: false,
  isBusy: false,
  lastHardAudioSyncMs: 0,
  toastTimer: null,
  pulseTimer: null,
  config: {
    cropPresets: [],
    githubTargetSizeMB: 9.5,
    gifFps: 12,
    gifMaxWidth: 640,
  },
};

function formatTime(sec) {
  const s = Math.max(0, Number(sec) || 0);
  const mins = Math.floor(s / 60);
  const rem = s - mins * 60;
  const whole = Math.floor(rem);
  const hundredths = Math.floor((rem - whole) * 100 + 1e-6);
  return `${String(mins).padStart(2, "0")}:${String(whole).padStart(2, "0")}.${String(hundredths).padStart(2, "0")}`;
}

function formatBytes(bytes) {
  if (!bytes || bytes <= 0) return "0 B";
  const mb = bytes / (1024 * 1024);
  if (mb >= 1) return `${mb.toFixed(2)} MB`;
  return `${(bytes / 1024).toFixed(1)} KB`;
}

function flashPlayPulse(isNowPlaying) {
  dom.playPulseIcon.innerHTML = isNowPlaying
    ? '<path d="M8 5.5v13l11-6.5-11-6.5z"/>'
    : '<path d="M7 5.5h3.5v13H7v-13zm6.5 0H17v13h-3.5v-13z"/>';
  dom.playPulse.classList.add("is-visible");
  if (state.pulseTimer) clearTimeout(state.pulseTimer);
  state.pulseTimer = setTimeout(() => {
    dom.playPulse.classList.remove("is-visible");
  }, 340);
}

function setPlayButtonUi(playing) {
  state.isPlaying = playing;
  dom.iconPlay.classList.toggle("is-hidden", playing);
  dom.iconPause.classList.toggle("is-hidden", !playing);
  dom.playLabel.textContent = playing ? "Pause" : "Play";
}

function setStatus(message, isError = false) {
  const text = message || "";
  dom.statusMessage.textContent = text;
  dom.statusMessage.classList.toggle("is-error", Boolean(isError));

  if (state.toastTimer) {
    clearTimeout(state.toastTimer);
    state.toastTimer = null;
  }

  if (!state.editMode && text) {
    dom.previewToast.textContent = text;
    dom.previewToast.classList.toggle("is-error", Boolean(isError));
    dom.previewToast.classList.remove("is-hidden");
    if (!isError) {
      state.toastTimer = setTimeout(() => {
        dom.previewToast.classList.add("is-hidden");
      }, 3200);
    }
  } else {
    dom.previewToast.classList.add("is-hidden");
  }
}

function setEditMode(enabled) {
  state.editMode = Boolean(enabled);
  dom.appRoot.classList.toggle("is-preview-mode", !state.editMode);
  dom.appRoot.classList.toggle("is-edit-mode", state.editMode);

  for (const el of document.querySelectorAll(".edit-only")) {
    el.classList.toggle("is-hidden", !state.editMode);
  }
  for (const el of document.querySelectorAll(".preview-only")) {
    el.classList.toggle("is-hidden", state.editMode);
  }

  if (state.editMode) {
    dom.previewToast.classList.add("is-hidden");
  }

  dom.timelineWrap.classList.toggle("is-preview-scrubber", !state.editMode);
  dom.timelineWrap.setAttribute(
    "aria-label",
    state.editMode
      ? "Video trim timeline with audio waveform"
      : "Video playback timeline"
  );

  dom.ctxToggleEditLabel.textContent = state.editMode ? "Close Edit" : "Edit Video";

  const cropActive = state.editMode && state.activePresetId !== "off";
  dom.cropCanvas.classList.toggle("is-interactive", cropActive);
  dom.cropSubTools.classList.toggle("is-hidden", !cropActive);

  requestAnimationFrame(() => {
    updateTimelineUi();
    drawCropOverlay();
  });
}

function setBusy(busy, title = "", percent = null) {
  state.isBusy = busy;
  dom.busyOverlay.classList.toggle("is-hidden", !busy);
  if (title) dom.busyTitle.textContent = title;
  if (percent === null || percent === undefined) {
    dom.busyProgress.removeAttribute("value");
  } else {
    dom.busyProgress.value = Math.max(0, Math.min(100, percent));
  }
  dom.btnSaveNew.disabled = busy;
  dom.btnCopyFrame.disabled = busy;
  dom.btnPreviewCopyFrame.disabled = busy;
  updateOverwriteButtonState();
}

function syncVolumeSliderCss() {
  const pct = `${dom.volumeRange.value}%`;
  dom.volumeRange.style.setProperty("--progress", pct);
}

function syncAudioSettings() {
  const vol = state.volume;
  const muted = state.previewMuted;

  if (state.hasExternalAudio) {
    dom.videoEl.muted = true;
    dom.audioEl.volume = vol;
    dom.audioEl.muted = muted;
    dom.audioEl.playbackRate = state.playbackRate;
  } else {
    dom.videoEl.volume = vol;
    dom.videoEl.muted = muted;
  }
  dom.videoEl.playbackRate = state.playbackRate;
  const isSilent = muted || vol === 0;
  dom.iconVolOn.classList.toggle("is-hidden", isSilent);
  dom.iconVolOff.classList.toggle("is-hidden", !isSilent);
  dom.btnMutePreview.setAttribute("aria-pressed", String(muted));
}

function syncExternalAudioTime(force = false) {
  if (!state.hasExternalAudio || !dom.audioEl.src) return;
  const target = dom.videoEl.currentTime || 0;
  const audioTime = dom.audioEl.currentTime || 0;
  const drift = target - audioTime;
  const absDrift = Math.abs(drift);
  const now = performance.now();

  if (force) {
    try {
      dom.audioEl.currentTime = target;
      dom.audioEl.playbackRate = state.playbackRate;
      state.lastHardAudioSyncMs = now;
    } catch {
      // Audio element may still be loading metadata
    }
    return;
  }

  // Only perform a hard seek on large drift (> 350ms) with a 750ms cooldown to prevent buffer-flush crackling
  if (absDrift > 0.35 && now - state.lastHardAudioSyncMs > 750) {
    try {
      dom.audioEl.currentTime = target;
      dom.audioEl.playbackRate = state.playbackRate;
      state.lastHardAudioSyncMs = now;
    } catch {
      // Ignore while buffering
    }
    return;
  }

  // Gently nudge playbackRate (+/- 3%) for minor drift (80ms - 350ms) so audio stays smooth with zero pops
  if (absDrift > 0.08) {
    const nudge = Math.max(-0.03, Math.min(0.03, drift * 0.25));
    const adjustedRate = Math.max(0.25, Math.min(4, state.playbackRate * (1 + nudge)));
    if (Math.abs(dom.audioEl.playbackRate - adjustedRate) > 0.002) {
      dom.audioEl.playbackRate = adjustedRate;
    }
  } else if (Math.abs(dom.audioEl.playbackRate - state.playbackRate) > 0.002) {
    dom.audioEl.playbackRate = state.playbackRate;
  }
}

async function playMedia(withPulse = false) {
  if (!state.videoUrl || state.isBusy) return;
  if (state.duration > 0) {
    const t = dom.videoEl.currentTime;
    const useTrimLoop = state.editMode && state.loopTrim;
    if (useTrimLoop && (t < state.trimStart - 0.02 || t >= state.trimEnd - 0.03)) {
      dom.videoEl.currentTime = state.trimStart;
    } else if (!useTrimLoop && t >= state.duration - 0.03) {
      dom.videoEl.currentTime = 0;
    }
  }
  syncAudioSettings();
  syncExternalAudioTime(true);
  try {
    await dom.videoEl.play();
    if (state.hasExternalAudio && dom.audioEl.src) {
      await dom.audioEl.play().catch(() => {});
    }
    setPlayButtonUi(true);
    if (withPulse) flashPlayPulse(true);
  } catch (err) {
    setStatus(`Playback error: ${err.message || err}`, true);
  }
}

function pauseMedia(withPulse = false) {
  dom.videoEl.pause();
  if (state.hasExternalAudio) {
    dom.audioEl.pause();
  }
  setPlayButtonUi(false);
  if (withPulse) flashPlayPulse(false);
}

function togglePlay(withPulse = false) {
  if (dom.videoEl.paused) {
    playMedia(withPulse);
  } else {
    pauseMedia(withPulse);
  }
}

function seekTo(timeSec) {
  if (!state.duration) return;
  const clamped = Math.max(0, Math.min(state.duration, timeSec));
  dom.videoEl.currentTime = clamped;
  syncExternalAudioTime(true);
  updateTimelineUi();
}

function stepFrames(deltaFrames) {
  pauseMedia(false);
  const frameStep = 1 / 30;
  seekTo((dom.videoEl.currentTime || 0) + deltaFrames * frameStep);
}

/* ---------- Timeline & Waveform ---------- */

function drawWaveform() {
  if (!state.editMode) return;
  const canvas = dom.waveformCanvas;
  const rect = dom.timelineWrap.getBoundingClientRect();
  const dpr = window.devicePixelRatio || 1;
  const w = Math.max(1, Math.floor(rect.width));
  const h = Math.max(1, Math.floor(rect.height));
  if (canvas.width !== Math.floor(w * dpr) || canvas.height !== Math.floor(h * dpr)) {
    canvas.width = Math.floor(w * dpr);
    canvas.height = Math.floor(h * dpr);
  }
  const ctx = canvas.getContext("2d");
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);

  // Subtle center axis line
  ctx.fillStyle = "rgba(255, 255, 255, 0.06)";
  ctx.fillRect(0, Math.floor(h / 2), w, 1);

  const peaks = state.waveform;
  if (!peaks || peaks.length === 0) {
    return;
  }

  const activeGrad = ctx.createLinearGradient(0, 4, 0, h - 4);
  activeGrad.addColorStop(0, "rgba(56, 189, 248, 0.92)");
  activeGrad.addColorStop(0.5, "rgba(52, 211, 153, 0.95)");
  activeGrad.addColorStop(1, "rgba(56, 189, 248, 0.92)");

  const barCount = peaks.length;
  const step = w / barCount;
  const barW = Math.max(1.4, step * 0.62);
  const radius = Math.min(2, barW * 0.5);
  const inFrac = state.duration > 0 ? state.trimStart / state.duration : 0;
  const outFrac = state.duration > 0 ? state.trimEnd / state.duration : 1;

  for (let i = 0; i < barCount; i++) {
    const frac = (i + 0.5) / barCount;
    const amp = Math.max(0.06, peaks[i]);
    const barH = Math.max(3, amp * (h - 10));
    const x = i * step + (step - barW) * 0.5;
    const y = (h - barH) * 0.5;

    ctx.fillStyle = frac >= inFrac && frac <= outFrac ? activeGrad : "rgba(156, 163, 175, 0.25)";
    ctx.beginPath();
    if (typeof ctx.roundRect === "function") {
      ctx.roundRect(x, y, barW, barH, radius);
    } else {
      ctx.rect(x, y, barW, barH);
    }
    ctx.fill();
  }
}

function updateTimelineUi() {
  const dur = state.duration || 0;
  const cur = dom.videoEl.currentTime || 0;
  dom.timeCurrent.textContent = formatTime(cur);
  dom.timeDuration.textContent = formatTime(dur);

  const inPct = dur > 0 ? Math.max(0, Math.min(100, (state.trimStart / dur) * 100)) : 0;
  const outPct = dur > 0 ? Math.max(0, Math.min(100, (state.trimEnd / dur) * 100)) : 100;
  const playPct = dur > 0 ? Math.max(0, Math.min(100, (cur / dur) * 100)) : 0;

  dom.scrubberFill.style.width = `${playPct}%`;
  dom.playhead.style.left = `${playPct}%`;

  if (state.editMode) {
    dom.trimShadeLeft.style.width = `${inPct}%`;
    dom.trimShadeRight.style.width = `${Math.max(0, 100 - outPct)}%`;
    dom.trimWindow.style.left = `${inPct}%`;
    dom.trimWindow.style.right = `${Math.max(0, 100 - outPct)}%`;
    dom.handleIn.style.left = `${inPct}%`;
    dom.handleOut.style.left = `${outPct}%`;

    const clipLen = Math.max(0, state.trimEnd - state.trimStart);
    dom.trimDurationBadge.textContent = `Clip: ${clipLen.toFixed(2)}s`;
    drawWaveform();
    updateMetricsAndSuggestedName();
  }
}

function setTrimStart(val) {
  if (!state.duration) return;
  const maxIn = Math.max(0, state.trimEnd - 0.1);
  state.trimStart = Math.max(0, Math.min(maxIn, val));
  if (dom.videoEl.currentTime < state.trimStart) {
    seekTo(state.trimStart);
  } else {
    updateTimelineUi();
  }
}

function setTrimEnd(val) {
  if (!state.duration) return;
  const minOut = Math.min(state.duration, state.trimStart + 0.1);
  state.trimEnd = Math.min(state.duration, Math.max(minOut, val));
  if (dom.videoEl.currentTime > state.trimEnd) {
    seekTo(state.trimEnd);
  } else {
    updateTimelineUi();
  }
}

/* ---------- Crop Overlay ---------- */

function getRenderedVideoBox() {
  const vpRect = dom.viewport.getBoundingClientRect();
  const vidRect = dom.videoEl.getBoundingClientRect();
  return {
    left: vidRect.left - vpRect.left,
    top: vidRect.top - vpRect.top,
    width: vidRect.width,
    height: vidRect.height,
  };
}

function renderPresetsToolbar() {
  dom.presetList.innerHTML = "";
  const items = [
    { id: "off", label: "Off" },
    { id: "free", label: "Free" },
    ...(state.config.cropPresets || []),
  ];
  state.presets = items;

  for (const p of items) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `preset-btn${state.activePresetId === p.id ? " is-active" : ""}`;
    // Keep preset pills concise (e.g. "16:9" instead of "16:9 Landscape") so top bar stays super clean
    btn.textContent = p.label.split(" ")[0];
    btn.setAttribute("aria-label", `Crop preset ${p.label}`);
    btn.setAttribute("aria-pressed", String(state.activePresetId === p.id));
    btn.addEventListener("click", () => selectCropPreset(p.id));
    dom.presetList.appendChild(btn);
  }

  const cropActive = state.editMode && state.activePresetId !== "off";
  dom.cropCanvas.classList.toggle("is-interactive", cropActive);
  dom.cropSubTools.classList.toggle("is-hidden", !cropActive);
  dom.btnSwapRatio.disabled = !cropActive || !state.lockedRatio;
  dom.btnMaxFit.disabled = !cropActive;
}

function fitCropToRatio(ratio) {
  const sw = state.sourceWidth || 1280;
  const sh = state.sourceHeight || 720;
  if (!ratio || ratio <= 0) {
    const w = Math.round(sw * 0.85);
    const h = Math.round(sh * 0.85);
    return {
      x: Math.round((sw - w) / 2),
      y: Math.round((sh - h) / 2),
      width: w,
      height: h,
    };
  }
  let w = sw;
  let h = Math.round(w / ratio);
  if (h > sh) {
    h = sh;
    w = Math.round(h * ratio);
  }
  return {
    x: Math.round((sw - w) / 2),
    y: Math.round((sh - h) / 2),
    width: Math.max(16, w),
    height: Math.max(16, h),
  };
}

function selectCropPreset(presetId) {
  state.activePresetId = presetId;
  if (presetId === "off") {
    state.crop = null;
    state.lockedRatio = null;
  } else if (presetId === "free") {
    state.lockedRatio = null;
    if (!state.crop) {
      state.crop = fitCropToRatio(null);
    }
  } else {
    const found = (state.config.cropPresets || []).find((p) => p.id === presetId);
    if (found && found.width > 0 && found.height > 0) {
      state.lockedRatio = found.width / found.height;
      state.crop = fitCropToRatio(state.lockedRatio);
    }
  }
  renderPresetsToolbar();
  drawCropOverlay();
  updateMetricsAndSuggestedName();
}

function drawCropOverlay() {
  const canvas = dom.cropCanvas;
  const vpRect = dom.viewport.getBoundingClientRect();
  const dpr = window.devicePixelRatio || 1;
  const cw = Math.max(1, Math.floor(vpRect.width));
  const ch = Math.max(1, Math.floor(vpRect.height));
  if (canvas.width !== Math.floor(cw * dpr) || canvas.height !== Math.floor(ch * dpr)) {
    canvas.width = Math.floor(cw * dpr);
    canvas.height = Math.floor(ch * dpr);
  }
  const ctx = canvas.getContext("2d");
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, cw, ch);

  if (
    !state.editMode ||
    !state.crop ||
    state.activePresetId === "off" ||
    !state.sourceWidth ||
    !state.sourceHeight
  ) {
    return;
  }

  const vbox = getRenderedVideoBox();
  if (vbox.width < 4 || vbox.height < 4) return;

  const scaleX = vbox.width / state.sourceWidth;
  const scaleY = vbox.height / state.sourceHeight;
  const rx = vbox.left + state.crop.x * scaleX;
  const ry = vbox.top + state.crop.y * scaleY;
  const rw = state.crop.width * scaleX;
  const rh = state.crop.height * scaleY;

  // Dim outside crop region
  ctx.save();
  ctx.fillStyle = "rgba(6, 8, 12, 0.62)";
  ctx.beginPath();
  ctx.rect(vbox.left, vbox.top, vbox.width, vbox.height);
  ctx.rect(rx, ry, rw, rh);
  ctx.fill("evenodd");
  ctx.restore();

  // Rule of thirds grid
  if (state.showGrid) {
    ctx.strokeStyle = "rgba(255, 255, 255, 0.25)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let i = 1; i <= 2; i++) {
      const gx = rx + (rw * i) / 3;
      const gy = ry + (rh * i) / 3;
      ctx.moveTo(gx, ry);
      ctx.lineTo(gx, ry + rh);
      ctx.moveTo(rx, gy);
      ctx.lineTo(rx + rw, gy);
    }
    ctx.stroke();
  }

  // Main crop frame outline
  ctx.strokeStyle = "rgba(56, 189, 248, 0.9)";
  ctx.lineWidth = 1.5;
  ctx.strokeRect(rx, ry, rw, rh);

  // Crisp QuickTime/macOS-style corner L-brackets + edge pill handles
  const arm = Math.min(16, rw * 0.25, rh * 0.25);
  ctx.strokeStyle = "#ffffff";
  ctx.lineWidth = 3;
  ctx.lineCap = "round";
  ctx.beginPath();
  // Top-left
  ctx.moveTo(rx, ry + arm);
  ctx.lineTo(rx, ry);
  ctx.lineTo(rx + arm, ry);
  // Top-right
  ctx.moveTo(rx + rw - arm, ry);
  ctx.lineTo(rx + rw, ry);
  ctx.lineTo(rx + rw, ry + arm);
  // Bottom-right
  ctx.moveTo(rx + rw, ry + rh - arm);
  ctx.lineTo(rx + rw, ry + rh);
  ctx.lineTo(rx + rw - arm, ry + rh);
  // Bottom-left
  ctx.moveTo(rx + arm, ry + rh);
  ctx.lineTo(rx, ry + rh);
  ctx.lineTo(rx, ry + rh - arm);
  // Mid-edges
  if (rw > 60) {
    ctx.moveTo(rx + rw / 2 - 8, ry);
    ctx.lineTo(rx + rw / 2 + 8, ry);
    ctx.moveTo(rx + rw / 2 - 8, ry + rh);
    ctx.lineTo(rx + rw / 2 + 8, ry + rh);
  }
  if (rh > 60) {
    ctx.moveTo(rx, ry + rh / 2 - 8);
    ctx.lineTo(rx, ry + rh / 2 + 8);
    ctx.moveTo(rx + rw, ry + rh / 2 - 8);
    ctx.lineTo(rx + rw, ry + rh / 2 + 8);
  }
  ctx.stroke();

  // Floating resolution pill
  const label = `${Math.round(state.crop.width)} × ${Math.round(state.crop.height)}`;
  ctx.font = "600 11px -apple-system, BlinkMacSystemFont, sans-serif";
  const tw = ctx.measureText(label).width + 14;
  const bx = Math.max(vbox.left + 4, Math.min(vbox.left + vbox.width - tw - 4, rx + 6));
  const by = ry > vbox.top + 28 ? ry - 24 : ry + 8;
  ctx.fillStyle = "rgba(15, 23, 42, 0.9)";
  ctx.beginPath();
  if (typeof ctx.roundRect === "function") {
    ctx.roundRect(bx, by, tw, 19, 4);
  } else {
    ctx.rect(bx, by, tw, 19);
  }
  ctx.fill();
  ctx.fillStyle = "#f8fafc";
  ctx.fillText(label, bx + 7, by + 13.5);
}

function getCropHandlePoints(rx, ry, rw, rh) {
  return [
    { id: "nw", x: rx, y: ry, cursor: "nwse-resize" },
    { id: "n", x: rx + rw / 2, y: ry, cursor: "ns-resize" },
    { id: "ne", x: rx + rw, y: ry, cursor: "nesw-resize" },
    { id: "e", x: rx + rw, y: ry + rh / 2, cursor: "ew-resize" },
    { id: "se", x: rx + rw, y: ry + rh, cursor: "nwse-resize" },
    { id: "s", x: rx + rw / 2, y: ry + rh, cursor: "ns-resize" },
    { id: "sw", x: rx, y: ry + rh, cursor: "nesw-resize" },
    { id: "w", x: rx, y: ry + rh / 2, cursor: "ew-resize" },
  ];
}

function hitTestCrop(px, py) {
  if (!state.editMode || !state.crop || state.activePresetId === "off") return null;
  const vbox = getRenderedVideoBox();
  const scaleX = vbox.width / state.sourceWidth;
  const scaleY = vbox.height / state.sourceHeight;
  const rx = vbox.left + state.crop.x * scaleX;
  const ry = vbox.top + state.crop.y * scaleY;
  const rw = state.crop.width * scaleX;
  const rh = state.crop.height * scaleY;

  for (const h of getCropHandlePoints(rx, ry, rw, rh)) {
    if (Math.abs(px - h.x) <= 10 && Math.abs(py - h.y) <= 10) {
      return { mode: h.id, cursor: h.cursor };
    }
  }
  if (px >= rx && px <= rx + rw && py >= ry && py <= ry + rh) {
    return { mode: "move", cursor: "move" };
  }
  return null;
}

/* ---------- Metrics & Filename Suggestion ---------- */

function updateOverwriteButtonState() {
  const preset = dom.exportPreset.value;
  const targetExt = EXT_FOR_PRESET[preset] || ".mp4";
  const canOverwrite = !state.isBusy && targetExt === state.ext;
  dom.btnOverwrite.disabled = !canOverwrite;
}

function buildSuggestedFilename() {
  const preset = dom.exportPreset.value;
  const ext = EXT_FOR_PRESET[preset] || ".mp4";
  if (preset === "png") {
    const t = Math.floor(dom.videoEl.currentTime || 0);
    return `${state.stem}_frame_${t}s.png`;
  }

  const suffixes = [];
  if (preset === "github") {
    suffixes.push("github");
  } else {
    const isTrimmed =
      state.duration > 0 &&
      (state.trimStart > 0.05 || state.trimEnd < state.duration - 0.05);
    if (isTrimmed) suffixes.push("trimmed");
    if (state.crop && state.activePresetId !== "off") {
      const found = (state.config.cropPresets || []).find((p) => p.id === state.activePresetId);
      suffixes.push(found && found.suffix ? found.suffix : "cropped");
    }
  }
  if (dom.muteExportCheck.checked && preset !== "gif") {
    suffixes.push("muted");
  }
  if (suffixes.length === 0) {
    suffixes.push(preset === "gif" ? "clip" : "edited");
  }
  return `${state.stem}_${suffixes.join("_")}${ext}`;
}

function updateMetricsAndSuggestedName() {
  dom.metaFile.textContent = state.fileName
    ? `${state.fileName} (${formatBytes(state.fileSizeBytes)})`
    : "-";
  dom.metaSource.textContent =
    state.sourceWidth && state.sourceHeight
      ? `${state.sourceWidth} × ${state.sourceHeight}`
      : "-";

  if (state.crop && state.activePresetId !== "off") {
    dom.metaCrop.textContent = `${Math.round(state.crop.width)} × ${Math.round(state.crop.height)}`;
  } else {
    dom.metaCrop.textContent = "Full Frame";
  }

  const clipLen = Math.max(0, state.trimEnd - state.trimStart);
  dom.metaTrim.textContent = `${state.trimStart.toFixed(2)}s - ${state.trimEnd.toFixed(2)}s (${clipLen.toFixed(2)}s)`;

  if (!state.userEditedFileName) {
    dom.outputName.value = buildSuggestedFilename();
  }
  updateOverwriteButtonState();
}

/* ---------- Frame Capture & Export ---------- */

function captureCurrentFramePng() {
  if (!state.sourceWidth || !state.sourceHeight) {
    throw new Error("Video frame is not ready yet.");
  }
  const useCrop = state.editMode && state.crop && state.activePresetId !== "off";
  const rect = useCrop
    ? {
        x: Math.round(state.crop.x),
        y: Math.round(state.crop.y),
        width: Math.round(state.crop.width),
        height: Math.round(state.crop.height),
      }
    : {
        x: 0,
        y: 0,
        width: state.sourceWidth,
        height: state.sourceHeight,
      };

  const canvas = document.createElement("canvas");
  canvas.width = rect.width;
  canvas.height = rect.height;
  const ctx = canvas.getContext("2d");
  ctx.drawImage(
    dom.videoEl,
    rect.x,
    rect.y,
    rect.width,
    rect.height,
    0,
    0,
    rect.width,
    rect.height
  );
  const dataUrl = canvas.toDataURL("image/png");
  const base64 = dataUrl.split(",")[1] || "";
  return { base64, width: rect.width, height: rect.height };
}

function handleCopyFrame() {
  try {
    const { base64, width, height } = captureCurrentFramePng();
    setStatus("Copying frame to clipboard...");
    vscode.postMessage({
      type: "copyFrame",
      base64,
      width,
      height,
    });
  } catch (err) {
    setStatus(err.message || String(err), true);
  }
}

async function runExport(mode) {
  if (state.isBusy || !state.videoUrl) return;
  pauseMedia(false);

  const preset = dom.exportPreset.value;
  const fileName = dom.outputName.value.trim() || buildSuggestedFilename();

  if (preset === "png") {
    try {
      const { base64 } = captureCurrentFramePng();
      setBusy(true, "Saving PNG frame...", 100);
      vscode.postMessage({
        type: "saveBytes",
        mode: "new",
        formatKey: "png",
        fileName,
        base64,
        label: "frame PNG",
      });
    } catch (err) {
      setBusy(false);
      setStatus(err.message || String(err), true);
    }
    return;
  }

  const job = {
    mode,
    preset,
    fileName,
    trimStart: state.trimStart,
    trimEnd: state.trimEnd,
    sourceDuration: state.duration,
    crop: state.crop && state.activePresetId !== "off" ? state.crop : null,
    sourceWidth: state.sourceWidth,
    sourceHeight: state.sourceHeight,
    muteAudio: Boolean(dom.muteExportCheck.checked),
  };

  if (state.ffmpegAvailable) {
    setBusy(true, "Exporting with FFmpeg...", 0);
    vscode.postMessage({
      type: "exportFfmpeg",
      job,
    });
  } else {
    await runWebFallbackExport(job);
  }
}

async function runWebFallbackExport(job) {
  try {
    const label = job.preset === "gif" ? "animated GIF" : "edited video";
    setBusy(true, `Encoding ${label} with built-in WebCodecs...`, 2);
    const base64 = await exportVideoInWebview({
      videoUrl: state.videoUrl,
      audioUrl: state.audioUrl,
      job,
      config: state.config,
      onProgress: (pct) => {
        setBusy(true, `Encoding ${label} (${pct}%)...`, pct);
      },
    });
    setBusy(true, `Saving ${label}...`, 100);
    vscode.postMessage({
      type: "saveBytes",
      mode: job.mode,
      formatKey: job.preset,
      fileName: job.fileName,
      base64,
      label,
    });
  } catch (err) {
    setBusy(false);
    setStatus(`Export failed: ${err.message || String(err)}`, true);
  }
}

/* ---------- Event Listeners ---------- */

function tickLoop() {
  if (!dom.videoEl.paused) {
    const cur = dom.videoEl.currentTime || 0;
    const useTrimLoop = state.editMode && state.loopTrim;
    if (useTrimLoop && state.trimEnd > state.trimStart && cur >= state.trimEnd) {
      dom.videoEl.currentTime = state.trimStart;
      syncExternalAudioTime(true);
    } else {
      syncExternalAudioTime(false);
    }
    updateTimelineUi();
  }
  requestAnimationFrame(tickLoop);
}
requestAnimationFrame(tickLoop);

dom.videoEl.addEventListener("loadedmetadata", () => {
  // Some codecs (e.g. VP9 in MP4, HEVC, 10-bit streams) load audio/metadata with 0x0 video frames instead of throwing an error
  if (
    (dom.videoEl.videoWidth === 0 || dom.videoEl.videoHeight === 0) &&
    !state.requestedPreviewTranscode &&
    state.videoUrl
  ) {
    state.requestedPreviewTranscode = true;
    vscode.postMessage({ type: "requestPreviewTranscode" });
    return;
  }
  state.sourceWidth = dom.videoEl.videoWidth || state.sourceWidth || 1280;
  state.sourceHeight = dom.videoEl.videoHeight || state.sourceHeight || 720;
  const vidDur = Number.isFinite(dom.videoEl.duration) ? dom.videoEl.duration : 0;
  if (vidDur > 0) {
    state.duration = vidDur;
  }
  state.trimStart = 0;
  state.trimEnd = state.duration;
  setBusy(false);
  updateTimelineUi();
  drawCropOverlay();
});

dom.videoEl.addEventListener("timeupdate", () => {
  if (dom.videoEl.paused) {
    updateTimelineUi();
  }
});

dom.videoEl.addEventListener("ended", () => {
  if (state.editMode && state.loopTrim && state.duration > 0) {
    dom.videoEl.currentTime = state.trimStart;
    playMedia(false);
  } else {
    pauseMedia(false);
  }
});

dom.videoEl.addEventListener("waiting", () => {
  if (state.hasExternalAudio && !dom.audioEl.paused) {
    dom.audioEl.pause();
  }
});

dom.videoEl.addEventListener("playing", () => {
  if (state.hasExternalAudio && dom.audioEl.src && dom.audioEl.paused) {
    syncExternalAudioTime(true);
    dom.audioEl.play().catch(() => {});
  }
});

dom.videoEl.addEventListener("error", () => {
  if (!state.requestedPreviewTranscode && state.videoUrl) {
    state.requestedPreviewTranscode = true;
    vscode.postMessage({ type: "requestPreviewTranscode" });
  } else {
    setBusy(false);
    const err = dom.videoEl.error;
    const detail = err ? ` (code ${err.code}${err.message ? `: ${err.message}` : ""})` : "";
    setStatus(`Unable to decode video stream in VS Code webview${detail}.`, true);
  }
});

dom.videoEl.addEventListener("click", () => {
  if (!state.editMode || state.activePresetId === "off") {
    togglePlay(true);
  }
});

// Edit / Close Edit buttons (both top-right header AND bottom-right transport bar!)
dom.btnOpenEdit.addEventListener("click", () => setEditMode(true));
dom.btnCloseEditBottom.addEventListener("click", () => setEditMode(false));
dom.btnExitEditTop.addEventListener("click", () => setEditMode(false));

dom.btnPlay.addEventListener("click", () => togglePlay(false));
dom.btnPrevFrame.addEventListener("click", () => stepFrames(-1));
dom.btnNextFrame.addEventListener("click", () => stepFrames(1));
dom.btnSetIn.addEventListener("click", () => setTrimStart(dom.videoEl.currentTime || 0));
dom.btnSetOut.addEventListener("click", () => setTrimEnd(dom.videoEl.currentTime || state.duration));

dom.btnLoopTrim.addEventListener("click", () => {
  state.loopTrim = !state.loopTrim;
  dom.btnLoopTrim.classList.toggle("is-active", state.loopTrim);
  dom.btnLoopTrim.setAttribute("aria-pressed", String(state.loopTrim));
});

dom.btnResetTrim.addEventListener("click", () => {
  state.trimStart = 0;
  state.trimEnd = state.duration;
  updateTimelineUi();
});

dom.speedSelect.addEventListener("change", () => {
  state.playbackRate = parseFloat(dom.speedSelect.value) || 1;
  syncAudioSettings();
});

dom.btnMutePreview.addEventListener("click", () => {
  state.previewMuted = !state.previewMuted;
  syncAudioSettings();
});

dom.volumeRange.addEventListener("input", () => {
  state.volume = Math.max(0, Math.min(1, Number(dom.volumeRange.value) / 100));
  if (state.volume > 0 && state.previewMuted) {
    state.previewMuted = false;
  }
  syncVolumeSliderCss();
  syncAudioSettings();
});

// Timeline hover timestamp tooltip + scrubbing & trim handles
let timelineDragMode = null;

function timelinePosToFrac(clientX) {
  const rect = dom.timelineWrap.getBoundingClientRect();
  return Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(1, rect.width)));
}

function showTimelineHover(clientX) {
  if (!state.duration) return;
  const rect = dom.timelineWrap.getBoundingClientRect();
  const frac = timelinePosToFrac(clientX);
  const px = Math.max(24, Math.min(rect.width - 24, frac * rect.width));
  dom.timelineTooltip.textContent = formatTime(frac * state.duration);
  dom.timelineTooltip.style.left = `${px}px`;
  dom.timelineTooltip.classList.remove("is-hidden");
  dom.hoverLine.style.left = `${frac * 100}%`;
  dom.hoverLine.classList.remove("is-hidden");
}

function hideTimelineHover() {
  if (timelineDragMode) return;
  dom.timelineTooltip.classList.add("is-hidden");
  dom.hoverLine.classList.add("is-hidden");
}

dom.timelineWrap.addEventListener("pointermove", (e) => {
  showTimelineHover(e.clientX);
});

dom.timelineWrap.addEventListener("pointerleave", () => {
  hideTimelineHover();
});

dom.handleIn.addEventListener("pointerdown", (e) => {
  if (!state.editMode) return;
  e.stopPropagation();
  timelineDragMode = "in";
  dom.handleIn.setPointerCapture(e.pointerId);
});

dom.handleOut.addEventListener("pointerdown", (e) => {
  if (!state.editMode) return;
  e.stopPropagation();
  timelineDragMode = "out";
  dom.handleOut.setPointerCapture(e.pointerId);
});

dom.timelineWrap.addEventListener("pointerdown", (e) => {
  if (state.editMode && (e.target === dom.handleIn || e.target === dom.handleOut)) return;
  timelineDragMode = "scrub";
  dom.timelineWrap.setPointerCapture(e.pointerId);
  seekTo(timelinePosToFrac(e.clientX) * (state.duration || 0));
});

window.addEventListener("pointermove", (e) => {
  if (!timelineDragMode) return;
  const t = timelinePosToFrac(e.clientX) * (state.duration || 0);
  showTimelineHover(e.clientX);
  if (timelineDragMode === "in") {
    setTrimStart(t);
    seekTo(state.trimStart);
  } else if (timelineDragMode === "out") {
    setTrimEnd(t);
    seekTo(state.trimEnd);
  } else if (timelineDragMode === "scrub") {
    seekTo(t);
  }
});

window.addEventListener("pointerup", () => {
  if (timelineDragMode) {
    timelineDragMode = null;
    hideTimelineHover();
  }
});

dom.handleIn.addEventListener("keydown", (e) => {
  const step = e.shiftKey ? 0.5 : 0.05;
  if (e.key === "ArrowLeft") {
    e.preventDefault();
    setTrimStart(state.trimStart - step);
  } else if (e.key === "ArrowRight") {
    e.preventDefault();
    setTrimStart(state.trimStart + step);
  }
});

dom.handleOut.addEventListener("keydown", (e) => {
  const step = e.shiftKey ? 0.5 : 0.05;
  if (e.key === "ArrowLeft") {
    e.preventDefault();
    setTrimEnd(state.trimEnd - step);
  } else if (e.key === "ArrowRight") {
    e.preventDefault();
    setTrimEnd(state.trimEnd + step);
  }
});

dom.btnSwapRatio.addEventListener("click", () => {
  if (!state.lockedRatio) return;
  state.lockedRatio = 1 / state.lockedRatio;
  state.crop = fitCropToRatio(state.lockedRatio);
  drawCropOverlay();
  updateMetricsAndSuggestedName();
});

dom.btnMaxFit.addEventListener("click", () => {
  if (state.activePresetId === "off") return;
  if (state.lockedRatio) {
    state.crop = fitCropToRatio(state.lockedRatio);
  } else {
    state.crop = { x: 0, y: 0, width: state.sourceWidth, height: state.sourceHeight };
  }
  drawCropOverlay();
  updateMetricsAndSuggestedName();
});

dom.btnGrid.addEventListener("click", () => {
  state.showGrid = !state.showGrid;
  dom.btnGrid.classList.toggle("is-active", state.showGrid);
  dom.btnGrid.setAttribute("aria-pressed", String(state.showGrid));
  drawCropOverlay();
});

function resetAllEdits() {
  state.trimStart = 0;
  state.trimEnd = state.duration;
  selectCropPreset("off");
  updateTimelineUi();
  setStatus("Reset trim and crop");
}

dom.btnResetAll.addEventListener("click", resetAllEdits);

let cropDrag = null;

dom.cropCanvas.addEventListener("pointermove", (e) => {
  if (!state.editMode) return;
  const vpRect = dom.viewport.getBoundingClientRect();
  const px = e.clientX - vpRect.left;
  const py = e.clientY - vpRect.top;

  if (!cropDrag) {
    const hit = hitTestCrop(px, py);
    dom.cropCanvas.style.cursor = hit ? hit.cursor : "crosshair";
    return;
  }

  const vbox = getRenderedVideoBox();
  if (vbox.width < 4 || vbox.height < 4) return;
  const dxSrc = ((px - cropDrag.startPx) / vbox.width) * state.sourceWidth;
  const dySrc = ((py - cropDrag.startPy) / vbox.height) * state.sourceHeight;
  const init = cropDrag.initialCrop;
  const sw = state.sourceWidth;
  const sh = state.sourceHeight;
  const minSize = 24;

  if (cropDrag.mode === "move") {
    const nx = Math.max(0, Math.min(sw - init.width, init.x + dxSrc));
    const ny = Math.max(0, Math.min(sh - init.height, init.y + dySrc));
    state.crop = { x: nx, y: ny, width: init.width, height: init.height };
  } else {
    let left = init.x;
    let top = init.y;
    let right = init.x + init.width;
    let bottom = init.y + init.height;
    const m = cropDrag.mode;

    if (m.includes("w")) left = Math.max(0, Math.min(right - minSize, left + dxSrc));
    if (m.includes("e")) right = Math.min(sw, Math.max(left + minSize, right + dxSrc));
    if (m.includes("n")) top = Math.max(0, Math.min(bottom - minSize, top + dySrc));
    if (m.includes("s")) bottom = Math.min(sh, Math.max(top + minSize, bottom + dySrc));

    let newW = right - left;
    let newH = bottom - top;

    if (state.lockedRatio) {
      if (m === "n" || m === "s") {
        newW = newH * state.lockedRatio;
      } else {
        newH = newW / state.lockedRatio;
      }
      if (left + newW > sw) {
        newW = sw - left;
        newH = newW / state.lockedRatio;
      }
      if (top + newH > sh) {
        newH = sh - top;
        newW = newH * state.lockedRatio;
      }
      if (m.includes("w")) left = right - newW;
      if (m.includes("n")) top = bottom - newH;
    }

    state.crop = {
      x: Math.max(0, left),
      y: Math.max(0, top),
      width: Math.max(minSize, Math.min(sw, newW)),
      height: Math.max(minSize, Math.min(sh, newH)),
    };
  }

  drawCropOverlay();
  updateMetricsAndSuggestedName();
});

dom.cropCanvas.addEventListener("pointerdown", (e) => {
  if (!state.editMode || e.button !== 0 || state.activePresetId === "off" || !state.crop) return;
  const vpRect = dom.viewport.getBoundingClientRect();
  const px = e.clientX - vpRect.left;
  const py = e.clientY - vpRect.top;
  const hit = hitTestCrop(px, py);
  if (hit) {
    cropDrag = {
      mode: hit.mode,
      startPx: px,
      startPy: py,
      initialCrop: { ...state.crop },
    };
    dom.cropCanvas.setPointerCapture(e.pointerId);
  } else if (!state.lockedRatio) {
    const vbox = getRenderedVideoBox();
    const sx = Math.max(0, Math.min(state.sourceWidth - 24, ((px - vbox.left) / vbox.width) * state.sourceWidth));
    const sy = Math.max(0, Math.min(state.sourceHeight - 24, ((py - vbox.top) / vbox.height) * state.sourceHeight));
    state.crop = { x: sx, y: sy, width: 24, height: 24 };
    cropDrag = {
      mode: "se",
      startPx: px,
      startPy: py,
      initialCrop: { ...state.crop },
    };
    dom.cropCanvas.setPointerCapture(e.pointerId);
  }
});

dom.cropCanvas.addEventListener("pointerup", () => {
  cropDrag = null;
});

dom.exportPreset.addEventListener("change", () => {
  state.userEditedFileName = false;
  const isFrameOrGif = dom.exportPreset.value === "png" || dom.exportPreset.value === "gif";
  dom.muteExportCheck.disabled = isFrameOrGif;
  updateMetricsAndSuggestedName();
});

dom.muteExportCheck.addEventListener("change", () => {
  updateMetricsAndSuggestedName();
});

dom.outputName.addEventListener("input", () => {
  state.userEditedFileName = true;
});

dom.btnPreviewCopyFrame.addEventListener("click", handleCopyFrame);
dom.btnCopyFrame.addEventListener("click", handleCopyFrame);
dom.btnSaveNew.addEventListener("click", () => runExport("new"));
dom.btnOverwrite.addEventListener("click", () => runExport("overwrite"));

function hideContextMenu() {
  dom.contextMenu.classList.add("is-hidden");
}

dom.stage.addEventListener("contextmenu", (e) => {
  e.preventDefault();
  dom.contextMenu.classList.remove("is-hidden");
  const menuW = 225;
  const menuH = state.editMode ? 215 : 120;
  const x = Math.min(window.innerWidth - menuW - 8, Math.max(8, e.clientX));
  const y = Math.min(window.innerHeight - menuH - 8, Math.max(8, e.clientY));
  dom.contextMenu.style.left = `${x}px`;
  dom.contextMenu.style.top = `${y}px`;
});

window.addEventListener("click", () => hideContextMenu());

dom.contextMenu.addEventListener("click", (e) => {
  const btn = e.target.closest("[data-action]");
  if (!btn) return;
  const action = btn.getAttribute("data-action");
  hideContextMenu();
  if (action === "toggleEdit") setEditMode(!state.editMode);
  else if (action === "copyFrame") handleCopyFrame();
  else if (action === "saveFrame") {
    try {
      const { base64 } = captureCurrentFramePng();
      const t = Math.floor(dom.videoEl.currentTime || 0);
      const fname = `${state.stem}_frame_${t}s.png`;
      setBusy(true, "Saving PNG frame...", 100);
      vscode.postMessage({
        type: "saveBytes",
        mode: "new",
        formatKey: "png",
        fileName: fname,
        base64,
        label: "frame PNG",
      });
    } catch (err) {
      setStatus(err.message || String(err), true);
    }
  } else if (action === "setIn") setTrimStart(dom.videoEl.currentTime || 0);
  else if (action === "setOut") setTrimEnd(dom.videoEl.currentTime || state.duration);
  else if (action === "resetAll") resetAllEdits();
});

window.addEventListener("keydown", (e) => {
  const activeTag = document.activeElement ? document.activeElement.tagName : "";
  const inTextInput = activeTag === "INPUT" && document.activeElement.type === "text";
  if (inTextInput) return;

  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "c") {
    e.preventDefault();
    handleCopyFrame();
    return;
  }
  if (state.editMode && (e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
    e.preventDefault();
    runExport("new");
    return;
  }

  if (e.key === " " && activeTag !== "BUTTON" && activeTag !== "SELECT") {
    e.preventDefault();
    togglePlay(true);
    return;
  }

  if (e.key.toLowerCase() === "e" && !e.metaKey && !e.ctrlKey && !e.altKey) {
    e.preventDefault();
    setEditMode(!state.editMode);
    return;
  }

  if (e.key.toLowerCase() === "m" && !e.metaKey && !e.ctrlKey && !e.altKey) {
    e.preventDefault();
    state.previewMuted = !state.previewMuted;
    syncAudioSettings();
    return;
  }

  if (!state.editMode) {
    if (e.key === "ArrowLeft" && activeTag !== "INPUT") {
      e.preventDefault();
      seekTo((dom.videoEl.currentTime || 0) - 2);
    } else if (e.key === "ArrowRight" && activeTag !== "INPUT") {
      e.preventDefault();
      seekTo((dom.videoEl.currentTime || 0) + 2);
    } else if (e.key === ",") {
      e.preventDefault();
      stepFrames(-1);
    } else if (e.key === ".") {
      e.preventDefault();
      stepFrames(1);
    } else if (e.key === "Escape") {
      hideContextMenu();
    }
    return;
  }

  if (e.key === "[" || e.key.toLowerCase() === "i") {
    e.preventDefault();
    setTrimStart(dom.videoEl.currentTime || 0);
  } else if (e.key === "]" || e.key.toLowerCase() === "o") {
    e.preventDefault();
    setTrimEnd(dom.videoEl.currentTime || state.duration);
  } else if (e.key === ",") {
    e.preventDefault();
    stepFrames(-1);
  } else if (e.key === ".") {
    e.preventDefault();
    stepFrames(1);
  } else if (e.key.toLowerCase() === "l") {
    e.preventDefault();
    dom.btnLoopTrim.click();
  } else if (e.key.toLowerCase() === "g") {
    e.preventDefault();
    dom.btnGrid.click();
  } else if (e.key.toLowerCase() === "r") {
    e.preventDefault();
    resetAllEdits();
  } else if (e.key === "Escape") {
    if (!dom.contextMenu.classList.contains("is-hidden")) {
      hideContextMenu();
    } else {
      setEditMode(false);
    }
  }
});

const resizeObs = new ResizeObserver(() => {
  drawWaveform();
  drawCropOverlay();
});
resizeObs.observe(dom.viewport);
resizeObs.observe(dom.timelineWrap);

/* ---------- Host Messages ---------- */

window.addEventListener("message", async (event) => {
  const msg = event.data;
  if (!msg || typeof msg !== "object") return;

  if (msg.type === "loading") {
    setBusy(true, msg.message || "Loading video...", null);
    return;
  }

  if (msg.type === "loadingProgress") {
    setBusy(true, msg.message || "Decoding audio...", msg.percent);
    return;
  }

  if (msg.type === "initError") {
    setBusy(false);
    setStatus(msg.message || "Failed to load video.", true);
    return;
  }

  if (msg.type === "init") {
    pauseMedia(false);
    state.fileName = msg.fileName;
    state.stem = msg.stem || "video";
    state.ext = msg.ext || ".mp4";
    state.fileSizeBytes = msg.fileSizeBytes || 0;
    state.videoUrl = msg.videoUrl;
    state.audioUrl = msg.audioUrl || null;
    state.hasExternalAudio = Boolean(msg.audioUrl);
    state.ffmpegAvailable = Boolean(msg.ffmpegAvailable);
    state.audioEngineUsed = msg.audioEngineUsed || "wasm";
    state.requestedPreviewTranscode = Boolean(msg.usingPreviewTranscode);
    state.duration = msg.durationSec || 0;
    state.trimStart = 0;
    state.trimEnd = state.duration;
    state.waveform = Array.isArray(msg.waveform) ? msg.waveform : [];
    state.userEditedFileName = false;
    if (msg.videoInfo) {
      state.sourceWidth = msg.videoInfo.width || state.sourceWidth;
      state.sourceHeight = msg.videoInfo.height || state.sourceHeight;
    }
    if (msg.config) {
      state.config = { ...state.config, ...msg.config };
    }

    dom.codecBadge.textContent = msg.codecSummary || "Video";
    if (msg.isAac && (state.hasExternalAudio || msg.usingPreviewTranscode)) {
      dom.engineBadge.textContent = state.ffmpegAvailable
        ? "AAC Audio (FFmpeg)"
        : "AAC Audio (WASM)";
      dom.engineBadge.className = "badge badge-success";
    } else {
      dom.engineBadge.textContent = state.ffmpegAvailable
        ? "FFmpeg"
        : "WebCodecs";
      dom.engineBadge.className = "badge badge-accent";
    }

    if (msg.audioWarning) {
      setStatus(msg.audioWarning, true);
    } else {
      setStatus("");
    }

    if (state.hasExternalAudio) {
      dom.audioEl.src = state.audioUrl;
      dom.audioEl.load();
    } else {
      dom.audioEl.pause();
      dom.audioEl.removeAttribute("src");
    }

    syncAudioSettings();
    selectCropPreset("off");
    setEditMode(Boolean(msg.initialEditMode));
    dom.videoEl.src = state.videoUrl;
    dom.videoEl.load();
    return;
  }

  if (msg.type === "previewTranscodeReady") {
    state.videoUrl = msg.videoUrl;
    if (!msg.keepExternalAudio) {
      state.hasExternalAudio = false;
      dom.audioEl.pause();
      dom.audioEl.removeAttribute("src");
    }
    syncAudioSettings();
    dom.videoEl.src = state.videoUrl;
    dom.videoEl.load();
    setStatus("Transcoded preview for compatibility");
    return;
  }

  if (msg.type === "previewTranscodeFailed") {
    setBusy(false);
    setStatus(msg.message || "Preview transcode failed.", true);
    return;
  }

  if (msg.type === "exportProgress") {
    setBusy(true, msg.message || "Exporting...", msg.percent);
    return;
  }

  if (msg.type === "fallbackToWebExport") {
    await runWebFallbackExport(msg.job);
    return;
  }

  if (msg.type === "exportResult") {
    setBusy(false);
    if (!msg.cancelled) {
      setStatus(msg.message || (msg.ok ? "Export complete" : "Export failed"), !msg.ok);
    } else {
      setStatus("");
    }
    return;
  }

  if (msg.type === "toast") {
    setStatus(msg.message || "", !msg.ok);
    return;
  }

  if (msg.type === "configUpdated" && msg.config) {
    state.config = { ...state.config, ...msg.config };
    renderPresetsToolbar();
    updateMetricsAndSuggestedName();
  }
});

syncVolumeSliderCss();
renderPresetsToolbar();
setEditMode(false);
vscode.postMessage({ type: "ready" });
