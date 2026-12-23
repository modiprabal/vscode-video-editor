import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { inspectIsoBmffFile } = require("../src/mp4Demuxer.js");
const {
  detectFfmpeg,
  resetFfmpegCache,
  prepareMediaSession,
  exportWithFfmpeg,
} = require("../src/mediaEngine.js");

function execFileAsync(cmd, args) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, (err, stdout, stderr) => {
      if (err) {
        err.stderr = stderr;
        reject(err);
      } else {
        resolve({ stdout, stderr });
      }
    });
  });
}

const tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "qve-verify-"));
console.log(`Running end-to-end verification in ${tmpDir}`);

try {
  const ffmpegBin = await detectFfmpeg();
  assert.ok(ffmpegBin, "Expected ffmpeg on test machine to synthesize an H.264 + AAC test MP4");

  // 1. Generate a 3-second 640x360 H.264 + 48kHz Stereo AAC MP4 test file
  const sampleMp4 = path.join(tmpDir, "sample_aac.mp4");
  await execFileAsync(ffmpegBin, [
    "-y",
    "-v",
    "error",
    "-f",
    "lavfi",
    "-i",
    "testsrc=duration=3:size=640x360:rate=30",
    "-f",
    "lavfi",
    "-i",
    "sine=frequency=440:sample_rate=48000:duration=3",
    "-c:v",
    "libx264",
    "-pix_fmt",
    "yuv420p",
    "-c:a",
    "aac",
    "-ac",
    "2",
    "-b:a",
    "128k",
    sampleMp4,
  ]);

  // 2. Verify pure-JS ISO-BMFF MP4 demuxer
  const isoInfo = await inspectIsoBmffFile(sampleMp4);
  assert.ok(isoInfo, "ISO-BMFF demuxer should parse sample_aac.mp4");
  assert.equal(isoInfo.video.width, 640);
  assert.equal(isoInfo.video.height, 360);
  assert.equal(isoInfo.audio.codec, "mp4a");
  assert.equal(isoInfo.audio.sampleRate, 48000);
  assert.ok(isoInfo.audio.samples.length > 50, "Expected extracted AAC audio sample table");
  assert.ok(isoInfo.audio.audioSpecificConfig instanceof Uint8Array, "Expected AudioSpecificConfig");
  console.log(
    `[PASS] Pure-JS MP4 demuxer parsed ${isoInfo.video.width}x${isoInfo.video.height} ${isoInfo.video.codec} + ${isoInfo.audio.codec} (${isoInfo.audio.samples.length} AAC frames)`
  );

  // 3. Verify Zero-Setup WASM AAC decoder path directly (simulating a user WITHOUT FFmpeg installed!)
  const wasmCopyMp4 = path.join(tmpDir, "wasm_only_test.mp4");
  await fs.promises.copyFile(sampleMp4, wasmCopyMp4);

  // Temporarily monkey-patch PATH + candidate lookup by testing decodeAac via prepareMediaSession with mocked missing ffmpeg:
  // Let's test WASM AAC decode directly via @wasm-audio-decoders/aac + readAudioSampleBatches + wavUtils!
  const { AACDecoder } = require("@wasm-audio-decoders/aac");
  const { readAudioSampleBatches } = require("../src/mp4Demuxer.js");
  const {
    buildWavHeader,
    floatChannelsToPcm16Buffer,
    computeWaveformFromWavFile,
  } = require("../src/wavUtils.js");

  const decoder = new AACDecoder({
    audioSpecificConfig: isoInfo.audio.audioSpecificConfig,
  });
  await decoder.ready;
  let totalDecodedSamples = 0;
  const pcmChunks = [];
  for await (const batch of readAudioSampleBatches(wasmCopyMp4, isoInfo.audio.samples, 256)) {
    const res = await decoder.decodeFrames(batch);
    assert.equal(res.errors.length, 0, "WASM AAC decoder should produce 0 errors");
    if (res.samplesDecoded > 0) {
      totalDecodedSamples += res.samplesDecoded;
      pcmChunks.push(floatChannelsToPcm16Buffer(res.channelData, res.samplesDecoded));
    }
  }
  decoder.free();
  assert.ok(totalDecodedSamples > 48000 * 2.5, `Expected ~144k decoded samples, got ${totalDecodedSamples}`);

  const pcmBody = Buffer.concat(pcmChunks);
  const wasmWavPath = path.join(tmpDir, "wasm_decoded.wav");
  await fs.promises.writeFile(
    wasmWavPath,
    Buffer.concat([buildWavHeader(pcmBody.length, 48000, 2), pcmBody])
  );
  const wasmWaveform = await computeWaveformFromWavFile(wasmWavPath, 120);
  assert.equal(wasmWaveform.length, 120);
  assert.ok(wasmWaveform.some((v) => v > 0.5), "Expected non-zero waveform peaks from decoded 440Hz sine wave");
  console.log(
    `[PASS] Built-in WASM AAC decoder decoded ${totalDecodedSamples} stereo samples to WAV + 120-bar waveform with 0 errors`
  );

  // 4. Verify Hybrid prepareMediaSession
  resetFfmpegCache();
  const session = await prepareMediaSession(sampleMp4);
  assert.equal(session.isAac, true);
  assert.ok(session.externalAudioPath && fs.existsSync(session.externalAudioPath));
  assert.equal(session.waveform.length, 220);
  console.log(`[PASS] Hybrid prepareMediaSession prepared cached WAV + 220-bar waveform (${session.codecSummary})`);

  // 5. Verify Trim + Crop MP4, GitHub <10MB MP4, WebM, and Animated GIF exports
  const trimmedCroppedMp4 = path.join(tmpDir, "out_trimmed_cropped.mp4");
  await exportWithFfmpeg({
    ffmpegBin,
    inputPath: sampleMp4,
    outputPath: trimmedCroppedMp4,
    preset: "mp4",
    trimStart: 0.5,
    trimEnd: 2.0,
    sourceDuration: 3.0,
    crop: { x: 140, y: 0, width: 360, height: 360 },
    sourceWidth: 640,
    sourceHeight: 360,
    muteAudio: false,
  });
  const outIso = await inspectIsoBmffFile(trimmedCroppedMp4);
  assert.equal(outIso.video.width, 360);
  assert.equal(outIso.video.height, 360);
  assert.ok(outIso.durationSec >= 1.3 && outIso.durationSec <= 1.7, `Unexpected trimmed duration: ${outIso.durationSec}`);
  console.log(`[PASS] Trim + 1:1 Crop MP4 export verified (${outIso.video.width}x${outIso.video.height}, ${outIso.durationSec.toFixed(2)}s)`);

  const githubMp4 = path.join(tmpDir, "out_github.mp4");
  await exportWithFfmpeg({
    ffmpegBin,
    inputPath: sampleMp4,
    outputPath: githubMp4,
    preset: "github",
    trimStart: 0,
    trimEnd: 2.5,
    sourceDuration: 3.0,
    sourceWidth: 640,
    sourceHeight: 360,
    muteAudio: true,
    githubTargetMB: 9.5,
  });
  const ghStat = await fs.promises.stat(githubMp4);
  assert.ok(ghStat.size > 1000 && ghStat.size < 9.5 * 1024 * 1024);
  console.log(`[PASS] GitHub (<10 MB) muted MP4 export verified (${(ghStat.size / 1024).toFixed(1)} KB)`);

  const outGif = path.join(tmpDir, "out_clip.gif");
  await exportWithFfmpeg({
    ffmpegBin,
    inputPath: sampleMp4,
    outputPath: outGif,
    preset: "gif",
    trimStart: 0.2,
    trimEnd: 1.2,
    sourceDuration: 3.0,
    crop: { x: 80, y: 20, width: 480, height: 320 },
    sourceWidth: 640,
    sourceHeight: 360,
    gifFps: 10,
    gifMaxWidth: 320,
  });
  const gifBuf = await fs.promises.readFile(outGif);
  assert.equal(gifBuf.toString("ascii", 0, 6), "GIF89a");
  console.log(`[PASS] Palette-optimized Animated GIF export verified (${(gifBuf.length / 1024).toFixed(1)} KB)`);

  // 6. Verify VP9-in-MP4 triggers automatic preview transcode AND converts cleanly to Universal H.264 MP4
  const vp9Mp4 = path.join(tmpDir, "sample_vp9.mp4");
  await execFileAsync(ffmpegBin, [
    "-y",
    "-v",
    "error",
    "-f",
    "lavfi",
    "-i",
    "testsrc=duration=1.5:size=320x180:rate=24",
    "-f",
    "lavfi",
    "-i",
    "sine=frequency=440:sample_rate=48000:duration=1.5",
    "-c:v",
    "libvpx-vp9",
    "-b:v",
    "300k",
    "-c:a",
    "aac",
    vp9Mp4,
  ]);
  const vp9Session = await prepareMediaSession(vp9Mp4);
  assert.ok(
    vp9Session.previewVideoPath && fs.existsSync(vp9Session.previewVideoPath),
    "Expected VP9-in-MP4 to automatically prepare a playable WebM preview"
  );
  const convertedH264 = path.join(tmpDir, "converted_h264.mp4");
  await exportWithFfmpeg({
    ffmpegBin,
    inputPath: vp9Mp4,
    outputPath: convertedH264,
    preset: "mp4",
    trimStart: 0,
    trimEnd: 1.5,
    sourceDuration: 1.5,
    sourceWidth: 320,
    sourceHeight: 180,
    muteAudio: false,
  });
  const convIso = await inspectIsoBmffFile(convertedH264);
  assert.equal(convIso.video.codec, "avc1", "Expected Universal MP4 export to be H.264 (avc1)");
  console.log("[PASS] VP9-in-MP4 auto-preview transcode + Universal H.264 conversion verified");

  console.log("All verification checks passed!");
} finally {
  await fs.promises.rm(tmpDir, { recursive: true, force: true });
}
