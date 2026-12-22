import { GIFEncoder, quantize, applyPalette } from "gifenc";
import { Muxer as Mp4Muxer, ArrayBufferTarget as Mp4BufferTarget } from "mp4-muxer";
import { Muxer as WebmMuxer, ArrayBufferTarget as WebmBufferTarget } from "webm-muxer";

function clampEven(n, min = 2) {
  const r = Math.max(min, Math.round(n));
  return r % 2 === 0 ? r : r - 1;
}

function uint8ToBase64(bytes) {
  const chunkSize = 0x8000;
  const parts = [];
  for (let i = 0; i < bytes.length; i += chunkSize) {
    parts.push(String.fromCharCode.apply(null, bytes.subarray(i, i + chunkSize)));
  }
  return btoa(parts.join(""));
}

function seekElementTo(video, targetTimeSec) {
  return new Promise((resolve, reject) => {
    const clamped = Math.max(0, Math.min(video.duration || targetTimeSec, targetTimeSec));
    if (Math.abs(video.currentTime - clamped) < 0.002 && video.readyState >= 2) {
      resolve();
      return;
    }
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        cleanup();
        resolve();
      }
    }, 2500);

    const onSeeked = () => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve();
    };
    const onError = () => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error("Failed while seeking video frame."));
    };
    const cleanup = () => {
      clearTimeout(timer);
      video.removeEventListener("seeked", onSeeked);
      video.removeEventListener("error", onError);
    };

    video.addEventListener("seeked", onSeeked, { once: true });
    video.addEventListener("error", onError, { once: true });
    video.currentTime = clamped;
  });
}

function computeTargetCrop(job, video) {
  const srcW = video.videoWidth || job.sourceWidth || 1280;
  const srcH = video.videoHeight || job.sourceHeight || 720;
  if (job.crop && job.crop.width > 4 && job.crop.height > 4) {
    const x = Math.max(0, Math.min(srcW - 2, Math.round(job.crop.x)));
    const y = Math.max(0, Math.min(srcH - 2, Math.round(job.crop.y)));
    const w = Math.max(2, Math.min(srcW - x, Math.round(job.crop.width)));
    const h = Math.max(2, Math.min(srcH - y, Math.round(job.crop.height)));
    return { x, y, width: w, height: h };
  }
  return { x: 0, y: 0, width: srcW, height: srcH };
}

export async function exportGifInWebview({ videoUrl, job, config, onProgress }) {
  const helperVideo = document.createElement("video");
  helperVideo.muted = true;
  helperVideo.playsInline = true;
  helperVideo.preload = "auto";
  helperVideo.src = videoUrl;

  await new Promise((resolve, reject) => {
    helperVideo.addEventListener("loadeddata", resolve, { once: true });
    helperVideo.addEventListener("error", () => reject(new Error("Could not decode video for GIF export.")), {
      once: true,
    });
  });

  const rect = computeTargetCrop(job, helperVideo);
  const maxW = Number(config.gifMaxWidth) || 640;
  let outW = rect.width;
  let outH = rect.height;
  if (maxW > 0 && outW > maxW) {
    const scale = maxW / outW;
    outW = Math.max(2, Math.round(outW * scale));
    outH = Math.max(2, Math.round(outH * scale));
  }

  const fps = Math.max(4, Math.min(25, Number(config.gifFps) || 12));
  const start = Math.max(0, Number(job.trimStart) || 0);
  const end = job.trimEnd > start ? Number(job.trimEnd) : helperVideo.duration;
  const duration = Math.max(0.1, end - start);
  const totalFrames = Math.max(1, Math.min(600, Math.ceil(duration * fps)));
  const delayMs = Math.round(1000 / fps);

  const canvas = document.createElement("canvas");
  canvas.width = outW;
  canvas.height = outH;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });

  const gif = GIFEncoder();

  for (let i = 0; i < totalFrames; i++) {
    const t = Math.min(end, start + i / fps);
    await seekElementTo(helperVideo, t);
    ctx.drawImage(helperVideo, rect.x, rect.y, rect.width, rect.height, 0, 0, outW, outH);
    const { data } = ctx.getImageData(0, 0, outW, outH);
    const palette = quantize(data, 256);
    const index = applyPalette(data, palette);
    gif.writeFrame(index, outW, outH, { palette, delay: delayMs });

    if (typeof onProgress === "function") {
      onProgress(Math.round(((i + 1) / totalFrames) * 100));
    }
  }

  gif.finish();
  helperVideo.src = "";
  return uint8ToBase64(gif.bytes());
}

async function pickSupportedVideoCodec(isMp4, width, height, bitrate) {
  if (typeof VideoEncoder === "undefined") {
    throw new Error("WebCodecs VideoEncoder is unavailable in this environment. Please install FFmpeg.");
  }

  const candidates = isMp4
    ? [
        { webCodec: "avc1.640028", muxCodec: "avc" },
        { webCodec: "avc1.42001f", muxCodec: "avc" },
        { webCodec: "vp09.00.10.08", muxCodec: "vp9" },
        { webCodec: "av01.0.04M.08", muxCodec: "av1" },
      ]
    : [
        { webCodec: "vp09.00.10.08", muxCodec: "V_VP9" },
        { webCodec: "vp8", muxCodec: "V_VP8" },
      ];

  for (const c of candidates) {
    try {
      const cfg = {
        codec: c.webCodec,
        width,
        height,
        bitrate,
        framerate: 30,
      };
      if (c.muxCodec === "avc") {
        cfg.avc = { format: "avc" };
      }
      const res = await VideoEncoder.isConfigSupported(cfg);
      if (res && res.supported) {
        return { ...c, encoderConfig: res.config || cfg };
      }
    } catch {
      // Try next codec candidate
    }
  }
  throw new Error("No supported hardware/software WebCodecs video encoder found. Install FFmpeg for full export support.");
}

async function decodeTrimmedAudioBuffer(audioSourceUrl, startSec, clipDurationSec) {
  if (!audioSourceUrl) return null;
  try {
    const resp = await fetch(audioSourceUrl);
    if (!resp.ok) return null;
    const arr = await resp.arrayBuffer();
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return null;
    const ctx = new AudioCtx();
    try {
      const fullBuf = await ctx.decodeAudioData(arr);
      const sr = fullBuf.sampleRate;
      const startSample = Math.max(0, Math.floor(startSec * sr));
      const endSample = Math.min(fullBuf.length, Math.floor((startSec + clipDurationSec) * sr));
      const frameCount = Math.max(0, endSample - startSample);
      if (frameCount <= 0) return null;

      const channels = Math.min(2, fullBuf.numberOfChannels);
      const planar = new Float32Array(frameCount * channels);
      for (let ch = 0; ch < channels; ch++) {
        const src = fullBuf.getChannelData(ch).subarray(startSample, endSample);
        planar.set(src, ch * frameCount);
      }
      return {
        planar,
        frameCount,
        sampleRate: sr,
        numberOfChannels: channels,
      };
    } finally {
      await ctx.close().catch(() => {});
    }
  } catch {
    return null;
  }
}

export async function exportVideoInWebview({ videoUrl, audioUrl, job, config, onProgress }) {
  if (job.preset === "gif") {
    return exportGifInWebview({ videoUrl, job, config, onProgress });
  }

  const isMp4 = job.preset === "mp4" || job.preset === "github";
  const helperVideo = document.createElement("video");
  helperVideo.muted = true;
  helperVideo.playsInline = true;
  helperVideo.preload = "auto";
  helperVideo.src = videoUrl;

  await new Promise((resolve, reject) => {
    helperVideo.addEventListener("loadeddata", resolve, { once: true });
    helperVideo.addEventListener("error", () => reject(new Error("Could not load video for WebCodecs export.")), {
      once: true,
    });
  });

  const rect = computeTargetCrop(job, helperVideo);
  const start = Math.max(0, Number(job.trimStart) || 0);
  const end = job.trimEnd > start ? Number(job.trimEnd) : helperVideo.duration;
  const clipDuration = Math.max(0.1, end - start);

  const fps = 30;
  let outW = clampEven(rect.width);
  let outH = clampEven(rect.height);

  let videoBitrate = 4_000_000;
  const audioBitrate = 128_000;

  if (job.preset === "github") {
    const targetBytes = Math.max(1, Number(config.githubTargetSizeMB) || 9.5) * 1024 * 1024 * 0.9;
    const totalBps = (targetBytes * 8) / clipDuration;
    videoBitrate = Math.max(150_000, Math.floor(totalBps - (job.muteAudio ? 0 : audioBitrate)));
    if (videoBitrate < 650_000 && outW > 960) {
      const s = 960 / outW;
      outW = clampEven(outW * s);
      outH = clampEven(outH * s);
    } else if (videoBitrate < 1_400_000 && outW > 1280) {
      const s = 1280 / outW;
      outW = clampEven(outW * s);
      outH = clampEven(outH * s);
    }
  }

  const chosenVideo = await pickSupportedVideoCodec(isMp4, outW, outH, videoBitrate);

  // Check if Opus AudioEncoder + decoded audio track are available
  let slicedAudio = null;
  let canEncodeOpus = false;
  if (!job.muteAudio && typeof AudioEncoder !== "undefined" && typeof AudioData !== "undefined") {
    slicedAudio = await decodeTrimmedAudioBuffer(audioUrl || videoUrl, start, clipDuration);
    if (slicedAudio) {
      try {
        const sup = await AudioEncoder.isConfigSupported({
          codec: "opus",
          sampleRate: slicedAudio.sampleRate,
          numberOfChannels: slicedAudio.numberOfChannels,
          bitrate: audioBitrate,
        });
        canEncodeOpus = Boolean(sup && sup.supported);
      } catch {
        canEncodeOpus = false;
      }
    }
  }

  const target = isMp4 ? new Mp4BufferTarget() : new WebmBufferTarget();
  const muxer = isMp4
    ? new Mp4Muxer({
        target,
        video: {
          codec: chosenVideo.muxCodec,
          width: outW,
          height: outH,
          frameRate: fps,
        },
        audio:
          canEncodeOpus && slicedAudio
            ? {
                codec: "opus",
                numberOfChannels: slicedAudio.numberOfChannels,
                sampleRate: slicedAudio.sampleRate,
              }
            : undefined,
        fastStart: "in-memory",
      })
    : new WebmMuxer({
        target,
        video: {
          codec: chosenVideo.muxCodec,
          width: outW,
          height: outH,
          frameRate: fps,
        },
        audio:
          canEncodeOpus && slicedAudio
            ? {
                codec: "A_OPUS",
                numberOfChannels: slicedAudio.numberOfChannels,
                sampleRate: slicedAudio.sampleRate,
              }
            : undefined,
      });

  let encodeError = null;
  const videoEncoder = new VideoEncoder({
    output: (chunk, meta) => muxer.addVideoChunk(chunk, meta),
    error: (err) => {
      encodeError = err;
    },
  });
  videoEncoder.configure(chosenVideo.encoderConfig);

  if (canEncodeOpus && slicedAudio) {
    const audioEncoder = new AudioEncoder({
      output: (chunk, meta) => muxer.addAudioChunk(chunk, meta),
      error: () => {},
    });
    audioEncoder.configure({
      codec: "opus",
      sampleRate: slicedAudio.sampleRate,
      numberOfChannels: slicedAudio.numberOfChannels,
      bitrate: audioBitrate,
    });

    const chunkFrames = 960 * 4;
    const chCount = slicedAudio.numberOfChannels;
    const totalFrames = slicedAudio.frameCount;
    for (let offset = 0; offset < totalFrames; offset += chunkFrames) {
      const len = Math.min(chunkFrames, totalFrames - offset);
      const subPlanar = new Float32Array(len * chCount);
      for (let ch = 0; ch < chCount; ch++) {
        const chStart = ch * totalFrames + offset;
        subPlanar.set(slicedAudio.planar.subarray(chStart, chStart + len), ch * len);
      }
      const ad = new AudioData({
        format: "f32-planar",
        sampleRate: slicedAudio.sampleRate,
        numberOfFrames: len,
        numberOfChannels: chCount,
        timestamp: Math.round((offset / slicedAudio.sampleRate) * 1_000_000),
        data: subPlanar,
      });
      audioEncoder.encode(ad);
      ad.close();
    }
    await audioEncoder.flush();
    audioEncoder.close();
  }

  const canvas = document.createElement("canvas");
  canvas.width = outW;
  canvas.height = outH;
  const ctx = canvas.getContext("2d");

  const totalVideoFrames = Math.max(1, Math.ceil(clipDuration * fps));
  const frameDurationUs = Math.round(1_000_000 / fps);

  for (let i = 0; i < totalVideoFrames; i++) {
    if (encodeError) throw encodeError;
    const t = Math.min(end, start + i / fps);
    await seekElementTo(helperVideo, t);
    ctx.drawImage(helperVideo, rect.x, rect.y, rect.width, rect.height, 0, 0, outW, outH);

    const vf = new VideoFrame(canvas, {
      timestamp: i * frameDurationUs,
      duration: frameDurationUs,
    });
    videoEncoder.encode(vf, { keyFrame: i % 60 === 0 });
    vf.close();

    if (videoEncoder.encodeQueueSize > 10) {
      await videoEncoder.flush();
    }

    if (typeof onProgress === "function") {
      onProgress(Math.round(((i + 1) / totalVideoFrames) * 100));
    }
  }

  await videoEncoder.flush();
  videoEncoder.close();
  if (encodeError) throw encodeError;

  muxer.finalize();
  helperVideo.src = "";
  return uint8ToBase64(new Uint8Array(target.buffer));
}
