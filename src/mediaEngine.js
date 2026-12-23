const fs = require("fs");
const path = require("path");
const os = require("os");
const crypto = require("crypto");
const { spawn, execFile } = require("child_process");
const { AACDecoder } = require("@wasm-audio-decoders/aac");
const { inspectIsoBmffFile, readAudioSampleBatches } = require("./mp4Demuxer");
const {
  buildWavHeader,
  floatChannelsToPcm16Buffer,
  computeWaveformFromWavFile,
} = require("./wavUtils");

const CHROMIUM_SAFE_AUDIO_CODECS = new Set([
  "opus",
  "Opus",
  "vorbis",
  "mp3",
  ".mp3",
  "mp4a.69",
  "mp4a.6B",
  "flac",
  "fLaC",
  "pcm_s16le",
  "pcm_f32le",
]);

function execFilePromise(cmd, args, timeoutMs = 15000) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout: timeoutMs, maxBuffer: 8 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) {
        err.stderr = stderr;
        err.stdout = stdout;
        reject(err);
      } else {
        resolve({ stdout, stderr });
      }
    });
  });
}

let cachedAutoFfmpeg = undefined;

async function detectFfmpeg(customPath = "") {
  const trimmed = (customPath || "").trim();
  if (trimmed) {
    try {
      await execFilePromise(trimmed, ["-version"], 4000);
      return trimmed;
    } catch {
      // Fall through to auto-detection if custom path is invalid
    }
  }

  if (cachedAutoFfmpeg !== undefined) {
    return cachedAutoFfmpeg;
  }

  const candidates = ["ffmpeg"];
  if (process.platform === "darwin") {
    candidates.push(
      "/opt/homebrew/bin/ffmpeg",
      "/usr/local/bin/ffmpeg",
      "/opt/local/bin/ffmpeg"
    );
  } else if (process.platform === "linux") {
    candidates.push("/usr/bin/ffmpeg", "/usr/local/bin/ffmpeg", "/snap/bin/ffmpeg");
  } else if (process.platform === "win32") {
    const localApp = process.env.LOCALAPPDATA || "";
    const userProf = process.env.USERPROFILE || "";
    if (localApp) {
      candidates.push(path.join(localApp, "Microsoft", "WinGet", "Links", "ffmpeg.exe"));
    }
    if (userProf) {
      candidates.push(path.join(userProf, "scoop", "shims", "ffmpeg.exe"));
    }
    candidates.push("C:\\ProgramData\\chocolatey\\bin\\ffmpeg.exe", "C:\\ffmpeg\\bin\\ffmpeg.exe");
  }

  for (const bin of candidates) {
    try {
      await execFilePromise(bin, ["-version"], 4000);
      cachedAutoFfmpeg = bin;
      return bin;
    } catch {
      // Try next candidate
    }
  }

  cachedAutoFfmpeg = null;
  return null;
}

function resetFfmpegCache() {
  cachedAutoFfmpeg = undefined;
}

const NON_CHROMIUM_VIDEO_CODECS = new Set([
  "hevc",
  "hvc1",
  "hev1",
  "h265",
  "prores",
  "apch",
  "apcn",
  "apcs",
  "apco",
  "ap4h",
  "mpeg4",
  "mp4v",
  "mpeg2video",
  "mjpeg",
  "wmv3",
  "vc1",
]);

function parseFfmpegProbeStderr(stderr) {
  const text = String(stderr || "");
  let durationSec = 0;
  const durMatch = text.match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/);
  if (durMatch) {
    durationSec =
      parseInt(durMatch[1], 10) * 3600 +
      parseInt(durMatch[2], 10) * 60 +
      parseFloat(durMatch[3]);
  }

  let video = null;
  const vidLineMatch = text.match(/Stream\s+#\d+:\d+.*?:\s*Video:\s*([^\n]+)/);
  if (vidLineMatch) {
    const line = vidLineMatch[1];
    const codecMatch = line.match(/^([a-zA-Z0-9_.-]+)/);
    const dimMatch = line.match(/,\s*(\d{2,5})x(\d{2,5})/);
    const pixFmtMatch = line.match(/,\s*(yuv[a-z0-9]+|rgb[a-z0-9]+|gbr[a-z0-9]+|gray[0-9a-z]*)/i);
    video = {
      codec: codecMatch ? codecMatch[1].toLowerCase() : "unknown",
      width: dimMatch ? parseInt(dimMatch[1], 10) : 0,
      height: dimMatch ? parseInt(dimMatch[2], 10) : 0,
      pixelFormat: pixFmtMatch ? pixFmtMatch[1].toLowerCase() : "",
    };
  }

  let audio = null;
  const audMatch = text.match(/Stream\s+#\d+:\d+.*?:\s*Audio:\s*([a-zA-Z0-9_.-]+)(?:[^\n]*?,\s*(\d+)\s*Hz)?(?:,\s*([a-zA-Z0-9_.()]+))?/);
  if (audMatch) {
    const chStr = (audMatch[3] || "").toLowerCase();
    const channelCount = chStr.includes("mono") || chStr === "1 channels" ? 1 : 2;
    audio = {
      codec: audMatch[1].toLowerCase(),
      sampleRate: audMatch[2] ? parseInt(audMatch[2], 10) : 44100,
      channelCount,
    };
  }

  return { durationSec, video, audio };
}

async function probeWithFfmpeg(ffmpegBin, filePath) {
  try {
    await execFilePromise(ffmpegBin, ["-hide_banner", "-i", filePath], 8000);
    return null;
  } catch (err) {
    if (err && err.stderr) {
      return parseFfmpegProbeStderr(err.stderr);
    }
    return null;
  }
}

function formatCodecLabel(video, audio) {
  const mapCodec = (c) => {
    if (!c) return "";
    const low = c.toLowerCase();
    if (low === "avc1" || low === "h264") return "H.264";
    if (low === "hvc1" || low === "hev1" || low === "hevc" || low === "h265") return "HEVC";
    if (low === "vp09" || low === "vp9") return "VP9";
    if (low === "vp08" || low === "vp8") return "VP8";
    if (low === "av01" || low === "av1") return "AV1";
    if (low === "mp4a" || low === "aac") return "AAC";
    if (low === "opus") return "Opus";
    if (low === "vorbis") return "Vorbis";
    if (low === ".mp3" || low === "mp3") return "MP3";
    return c.toUpperCase();
  };
  const parts = [];
  if (video && video.codec) parts.push(mapCodec(video.codec));
  if (audio && audio.codec) {
    const rate = audio.sampleRate ? ` ${Math.round(audio.sampleRate / 100) / 10}kHz` : "";
    parts.push(`${mapCodec(audio.codec)}${rate}`);
  } else {
    parts.push("No Audio");
  }
  return parts.join(" + ");
}

async function decodeAacWithWasmToWav(filePath, audioTrack, wavOutPath, onProgress) {
  const decoder = new AACDecoder({
    audioSpecificConfig: audioTrack.audioSpecificConfig,
  });
  await decoder.ready;

  const fh = await fs.promises.open(wavOutPath, "w");
  let totalDataBytes = 0;
  let actualSampleRate = audioTrack.sampleRate || 44100;
  let actualChannels = Math.min(2, Math.max(1, audioTrack.channelCount || 2));
  let headerInitialized = false;

  try {
    // Reserve 44-byte WAV header at byte 0
    await fh.write(Buffer.alloc(44), 0, 44, 0);

    const totalSamples = audioTrack.samples.length;
    let processedSamples = 0;

    for await (const frameBatch of readAudioSampleBatches(filePath, audioTrack.samples, 512)) {
      const decoded = await decoder.decodeFrames(frameBatch);
      if (decoded && decoded.samplesDecoded > 0 && decoded.channelData && decoded.channelData.length > 0) {
        if (!headerInitialized) {
          if (decoded.sampleRate > 0) actualSampleRate = decoded.sampleRate;
          actualChannels = Math.min(2, Math.max(1, decoded.channelData.length));
          headerInitialized = true;
        }
        const pcmBuf = floatChannelsToPcm16Buffer(decoded.channelData, decoded.samplesDecoded);
        await fh.write(pcmBuf, 0, pcmBuf.length, 44 + totalDataBytes);
        totalDataBytes += pcmBuf.length;
      }
      processedSamples += frameBatch.length;
      if (typeof onProgress === "function" && totalSamples > 0) {
        onProgress(Math.min(99, Math.round((processedSamples / totalSamples) * 100)));
      }
    }

    const finalHeader = buildWavHeader(totalDataBytes, actualSampleRate, actualChannels);
    await fh.write(finalHeader, 0, 44, 0);
  } finally {
    try {
      decoder.free();
    } catch {
      // Ignore cleanup errors
    }
    await fh.close();
  }

  return { totalDataBytes, sampleRate: actualSampleRate, channels: actualChannels };
}

async function extractWavWithFfmpeg(ffmpegBin, videoPath, wavOutPath) {
  await execFilePromise(
    ffmpegBin,
    [
      "-y",
      "-v",
      "error",
      "-i",
      videoPath,
      "-vn",
      "-af",
      "aresample=async=1:first_pts=0",
      "-ac",
      "2",
      "-ar",
      "48000",
      "-c:a",
      "pcm_s16le",
      wavOutPath,
    ],
    120000
  );
}

async function ensureCacheDir() {
  const dir = path.join(os.tmpdir(), "quick-video-editor-cache");
  await fs.promises.mkdir(dir, { recursive: true });
  return dir;
}

/**
 * Probes the video file, determines whether external decoded audio is needed (e.g. AAC in VS Code!),
 * extracts/decodes cached WAV audio using either system FFmpeg or built-in WASM AAC decoder,
 * and computes a 220-bar normalized audio waveform for the visual trim timeline.
 */
async function prepareMediaSession(filePath, options = {}) {
  const cacheDir = await ensureCacheDir();
  const stat = await fs.promises.stat(filePath);
  const hash = crypto
    .createHash("sha1")
    .update(`${filePath}:${stat.size}:${stat.mtimeMs}`)
    .digest("hex")
    .slice(0, 16);

  const ffmpegBin = await detectFfmpeg(options.customFfmpegPath || "");
  const ext = path.extname(filePath).toLowerCase();
  const isIsoContainer = ext === ".mp4" || ext === ".mov" || ext === ".m4v";

  let isoInfo = null;
  if (isIsoContainer) {
    try {
      isoInfo = await inspectIsoBmffFile(filePath);
    } catch {
      isoInfo = null;
    }
  }

  let ffProbe = null;
  if (ffmpegBin) {
    ffProbe = await probeWithFfmpeg(ffmpegBin, filePath);
  }

  const durationSec = (ffProbe && ffProbe.durationSec) || (isoInfo && isoInfo.durationSec) || 0;
  const videoInfo = (ffProbe && ffProbe.video && ffProbe.video.width ? ffProbe.video : null) ||
    (isoInfo && isoInfo.video) ||
    (ffProbe && ffProbe.video) ||
    null;
  const audioInfo = (isoInfo && isoInfo.audio) || (ffProbe && ffProbe.audio) || null;

  const audioCodec = audioInfo ? String(audioInfo.codec || "").toLowerCase() : "";
  const hasAudio = Boolean(audioInfo && audioCodec);
  const isAac = audioCodec === "mp4a" || audioCodec === "aac";
  const needsExternalAudio =
    hasAudio && (!CHROMIUM_SAFE_AUDIO_CODECS.has(audioCodec) || isAac || ext === ".mkv" || ext === ".avi");

  const wavPath = path.join(cacheDir, `${hash}_audio.wav`);
  let externalAudioPath = null;
  let audioEngineUsed = ffmpegBin ? "ffmpeg" : "wasm";
  let waveform = [];
  let audioWarning = null;

  if (hasAudio) {
    let wavReady = false;
    try {
      const wStat = await fs.promises.stat(wavPath);
      if (wStat.size > 64) {
        wavReady = true;
      }
    } catch {
      wavReady = false;
    }

    if (!wavReady) {
      if (ffmpegBin) {
        try {
          await extractWavWithFfmpeg(ffmpegBin, filePath, wavPath);
          wavReady = true;
          audioEngineUsed = "ffmpeg";
        } catch (err) {
          audioWarning = `FFmpeg audio decode failed: ${err.message}`;
        }
      }

      if (!wavReady && isoInfo && isoInfo.audio && isAac && isoInfo.audio.samples.length > 0) {
        try {
          const res = await decodeAacWithWasmToWav(
            filePath,
            isoInfo.audio,
            wavPath,
            options.onAudioProgress
          );
          if (res.totalDataBytes > 0) {
            wavReady = true;
            audioEngineUsed = "wasm";
            audioWarning = null;
          }
        } catch (err) {
          audioWarning = `WASM AAC decode failed: ${err.message}`;
        }
      }
    }

    if (wavReady) {
      if (needsExternalAudio) {
        externalAudioPath = wavPath;
      }
      try {
        waveform = await computeWaveformFromWavFile(wavPath, 220);
      } catch {
        waveform = [];
      }
    }
  }

  // Pre-transcode containers or codecs Chromium/QuickTime often fail on or render as black:
  // (.mkv/.avi, HEVC/ProRes/MPEG4, VP9 inside MP4/MOV, or 10-bit/4:4:4 pixel formats)
  const videoCodec = videoInfo ? String(videoInfo.codec || "").toLowerCase() : "";
  const pixelFormat = videoInfo ? String(videoInfo.pixelFormat || "").toLowerCase() : "";
  const isVp9InIso = (videoCodec === "vp9" || videoCodec === "vp09") && isIsoContainer;
  const isHighBitDepthOr444 =
    Boolean(pixelFormat) &&
    (pixelFormat.includes("10le") ||
      pixelFormat.includes("12le") ||
      pixelFormat.includes("444") ||
      pixelFormat.includes("422"));
  const needsPreviewTranscode =
    ext === ".mkv" ||
    ext === ".avi" ||
    NON_CHROMIUM_VIDEO_CODECS.has(videoCodec) ||
    isVp9InIso ||
    isHighBitDepthOr444;

  let previewVideoPath = null;
  if (needsPreviewTranscode && ffmpegBin) {
    const previewRes = await ensurePlayablePreview(filePath, hash, cacheDir, ffmpegBin);
    if (previewRes) {
      previewVideoPath = previewRes.path;
      // If preview is video-only H.264 MP4, keep our synced 48kHz WAV external audio track;
      // if it fell back to WebM with embedded Opus audio, let <video> play the embedded audio.
      if (previewRes.hasEmbeddedAudio) {
        externalAudioPath = null;
      } else if (hasAudio && fs.existsSync(wavPath)) {
        externalAudioPath = wavPath;
      }
    }
  }

  return {
    cacheDir,
    hash,
    ffmpegAvailable: Boolean(ffmpegBin),
    ffmpegBin,
    audioEngineUsed,
    durationSec,
    videoInfo,
    audioInfo: audioInfo
      ? {
          codec: audioInfo.codec,
          sampleRate: audioInfo.sampleRate,
          channelCount: audioInfo.channelCount,
        }
      : null,
    codecSummary: formatCodecLabel(videoInfo, audioInfo),
    hasAudio,
    isAac,
    externalAudioPath,
    previewVideoPath,
    waveform,
    audioWarning,
  };
}

async function ensurePlayablePreview(filePath, hash, cacheDir, ffmpegBin) {
  // Primary: ultrafast/veryfast H.264 MP4 (video-only, paired with our synced 48kHz WAV audio).
  // H.264 MP4 is hardware-decoded by VS Code's Electron webview and encodes ~5-10x faster than VP8.
  const outMp4 = path.join(cacheDir, `${hash}_preview_h264.mp4`);
  try {
    const st = await fs.promises.stat(outMp4);
    if (st.size > 256) return { path: outMp4, hasEmbeddedAudio: false };
  } catch {
    // Not cached yet
  }

  try {
    await execFilePromise(
      ffmpegBin,
      [
        "-y",
        "-v",
        "error",
        "-i",
        filePath,
        "-an",
        "-vf",
        "scale='min(1920,iw)':-2,format=yuv420p",
        "-c:v",
        "libx264",
        "-preset",
        "veryfast",
        "-crf",
        "23",
        "-movflags",
        "+faststart",
        outMp4,
      ],
      180000
    );
    return { path: outMp4, hasEmbeddedAudio: false };
  } catch {
    // Fall back to VP8 WebM if libx264 is unavailable in this ffmpeg build
  }

  const outWebm = path.join(cacheDir, `${hash}_preview.webm`);
  try {
    const st = await fs.promises.stat(outWebm);
    if (st.size > 256) return { path: outWebm, hasEmbeddedAudio: true };
  } catch {
    // Not cached yet
  }
  try {
    await execFilePromise(
      ffmpegBin,
      [
        "-y",
        "-v",
        "error",
        "-i",
        filePath,
        "-vf",
        "scale='min(1920,iw)':-2,format=yuv420p",
        "-c:v",
        "libvpx",
        "-b:v",
        "2500k",
        "-deadline",
        "realtime",
        "-cpu-used",
        "5",
        "-c:a",
        "libopus",
        "-b:a",
        "128k",
        outWebm,
      ],
      180000
    );
    return { path: outWebm, hasEmbeddedAudio: true };
  } catch {
    return null;
  }
}

async function ensurePlayablePreviewWebm(filePath, hash, cacheDir, ffmpegBin) {
  const res = await ensurePlayablePreview(filePath, hash, cacheDir, ffmpegBin);
  return res ? res.path : null;
}

function clampEven(val, min = 2) {
  const n = Math.max(min, Math.round(val));
  return n % 2 === 0 ? n : n - 1;
}

function runFfmpegWithProgress(ffmpegBin, args, totalDurationSec, onProgress) {
  return new Promise((resolve, reject) => {
    const fullArgs = ["-y", "-hide_banner", "-nostats", "-progress", "pipe:1", ...args];
    const child = spawn(ffmpegBin, fullArgs, { stdio: ["ignore", "pipe", "pipe"] });
    let stderrText = "";
    let stdoutBuf = "";

    child.stdout.on("data", (chunk) => {
      stdoutBuf += chunk.toString("utf8");
      const lines = stdoutBuf.split(/\r?\n/);
      stdoutBuf = lines.pop() || "";
      for (const line of lines) {
        const m = line.match(/^out_time_us=(\d+)/);
        if (m && totalDurationSec > 0 && typeof onProgress === "function") {
          const sec = parseInt(m[1], 10) / 1e6;
          const pct = Math.max(0, Math.min(99, Math.round((sec / totalDurationSec) * 100)));
          onProgress(pct);
        }
      }
    });

    child.stderr.on("data", (chunk) => {
      stderrText += chunk.toString("utf8");
    });

    child.on("error", (err) => reject(err));
    child.on("close", (code) => {
      if (code === 0) {
        if (typeof onProgress === "function") onProgress(100);
        resolve();
      } else {
        const tail = stderrText.trim().split(/\r?\n/).slice(-4).join(" | ");
        reject(new Error(tail || `FFmpeg exited with code ${code}`));
      }
    });
  });
}

/**
 * Runs native FFmpeg export for Trim, Crop, Strip Audio, GitHub <10MB Compression, WebM, or Palette GIF.
 */
async function exportWithFfmpeg(params, onProgress) {
  const {
    ffmpegBin,
    inputPath,
    outputPath,
    preset, // "mp4" | "github" | "webm" | "gif"
    trimStart = 0,
    trimEnd = 0,
    sourceDuration = 0,
    crop = null, // { x, y, width, height } in source pixels, or null
    sourceWidth = 0,
    sourceHeight = 0,
    muteAudio = false,
    githubTargetMB = 9.5,
    gifFps = 12,
    gifMaxWidth = 640,
  } = params;

  const start = Math.max(0, Number(trimStart) || 0);
  const end = trimEnd > start ? Number(trimEnd) : sourceDuration;
  const clipDuration = Math.max(0.1, end > start ? end - start : sourceDuration || 5);

  const args = [];
  if (start > 0.005) {
    args.push("-ss", start.toFixed(3));
  }
  args.push("-i", inputPath);
  if (end > start && (sourceDuration <= 0 || end < sourceDuration - 0.02)) {
    args.push("-t", clipDuration.toFixed(3));
  }

  // Build video filter chain
  const vf = [];
  let outW = sourceWidth || 1280;
  let outH = sourceHeight || 720;

  if (crop && crop.width > 4 && crop.height > 4) {
    const cx = Math.max(0, Math.round(crop.x));
    const cy = Math.max(0, Math.round(crop.y));
    const maxW = sourceWidth > 0 ? sourceWidth - cx : Math.round(crop.width);
    const maxH = sourceHeight > 0 ? sourceHeight - cy : Math.round(crop.height);
    outW = clampEven(Math.min(Math.round(crop.width), maxW));
    outH = clampEven(Math.min(Math.round(crop.height), maxH));
    vf.push(`crop=${outW}:${outH}:${cx}:${cy}`);
  }

  if (preset === "gif") {
    const fps = Math.max(4, Math.min(30, Math.round(gifFps || 12)));
    vf.push(`fps=${fps}`);
    if (gifMaxWidth > 0 && outW > gifMaxWidth) {
      vf.push(`scale=${Math.round(gifMaxWidth)}:-1:flags=lanczos`);
    }
    const filterChain = `${vf.join(",")},split[s0][s1];[s0]palettegen=stats_mode=diff[p];[s1][p]paletteuse=dither=bayer:bayer_scale=5`;
    args.push("-vf", filterChain, "-loop", "0", outputPath);
    await runFfmpegWithProgress(ffmpegBin, args, clipDuration, onProgress);
    return;
  }

  if (preset === "github") {
    const targetBytes = Math.max(1, Number(githubTargetMB) || 9.5) * 1024 * 1024 * 0.91;
    const totalBitsPerSec = (targetBytes * 8) / clipDuration;
    const audioBps = muteAudio ? 0 : 96000;
    const videoBps = Math.max(140000, Math.floor(totalBitsPerSec - audioBps));

    // Automatically downscale resolution if bitrate budget is tight so video stays crisp instead of blocky
    if (videoBps < 600000 && outW > 960) {
      vf.push("scale=960:-2");
    } else if (videoBps < 1400000 && outW > 1280) {
      vf.push("scale=1280:-2");
    } else {
      vf.push("scale='trunc(iw/2)*2':'trunc(ih/2)*2'");
    }

    args.push(
      "-vf",
      vf.join(","),
      "-c:v",
      "libx264",
      "-preset",
      "fast",
      "-pix_fmt",
      "yuv420p",
      "-b:v",
      `${videoBps}`,
      "-maxrate",
      `${Math.floor(videoBps * 1.15)}`,
      "-bufsize",
      `${Math.floor(videoBps * 2)}`,
      "-movflags",
      "+faststart"
    );
    if (muteAudio) {
      args.push("-an");
    } else {
      args.push("-c:a", "aac", "-b:a", "96k");
    }
    args.push(outputPath);
    await runFfmpegWithProgress(ffmpegBin, args, clipDuration, onProgress);
    return;
  }

  if (preset === "webm") {
    vf.push("scale='trunc(iw/2)*2':'trunc(ih/2)*2'");
    args.push(
      "-vf",
      vf.join(","),
      "-c:v",
      "libvpx-vp9",
      "-crf",
      "30",
      "-b:v",
      "0",
      "-row-mt",
      "1",
      "-deadline",
      "good",
      "-cpu-used",
      "3"
    );
    if (muteAudio) {
      args.push("-an");
    } else {
      args.push("-c:a", "libopus", "-b:a", "128k");
    }
    args.push(outputPath);
    await runFfmpegWithProgress(ffmpegBin, args, clipDuration, onProgress);
    return;
  }

  // Default: "mp4" (Clean H.264 + AAC, universally playable on macOS, Windows, iOS, Android, GitHub, Web)
  vf.push("scale='trunc(iw/2)*2':'trunc(ih/2)*2'");
  args.push(
    "-vf",
    vf.join(","),
    "-c:v",
    "libx264",
    "-preset",
    "veryfast",
    "-crf",
    "20",
    "-pix_fmt",
    "yuv420p",
    "-movflags",
    "+faststart"
  );
  if (muteAudio) {
    args.push("-an");
  } else {
    args.push("-c:a", "aac", "-b:a", "160k");
  }
  args.push(outputPath);
  await runFfmpegWithProgress(ffmpegBin, args, clipDuration, onProgress);
}

module.exports = {
  detectFfmpeg,
  resetFfmpegCache,
  ensureCacheDir,
  prepareMediaSession,
  ensurePlayablePreview,
  ensurePlayablePreviewWebm,
  exportWithFfmpeg,
};
