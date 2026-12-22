const fs = require("fs");

function buildWavHeader(dataByteLength, sampleRate, numChannels) {
  const header = Buffer.alloc(44);
  const byteRate = sampleRate * numChannels * 2;
  const blockAlign = numChannels * 2;

  header.write("RIFF", 0, "ascii");
  header.writeUInt32LE(36 + dataByteLength, 4);
  header.write("WAVE", 8, "ascii");
  header.write("fmt ", 12, "ascii");
  header.writeUInt32LE(16, 16); // PCM fmt chunk size
  header.writeUInt16LE(1, 20); // AudioFormat = 1 (PCM)
  header.writeUInt16LE(numChannels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(16, 34); // BitsPerSample = 16
  header.write("data", 36, "ascii");
  header.writeUInt32LE(dataByteLength, 40);
  return header;
}

/**
 * Interleaves Float32Array[] channelData into 16-bit signed PCM Buffer.
 */
function floatChannelsToPcm16Buffer(channelData, samplesCount) {
  const numChannels = Math.min(2, Math.max(1, channelData.length));
  const out = Buffer.allocUnsafe(samplesCount * numChannels * 2);
  let offset = 0;

  if (numChannels === 1) {
    const ch0 = channelData[0];
    for (let i = 0; i < samplesCount; i++) {
      let s = ch0[i];
      if (s > 1) s = 1;
      else if (s < -1) s = -1;
      out.writeInt16LE(s < 0 ? Math.round(s * 32768) : Math.round(s * 32767), offset);
      offset += 2;
    }
  } else {
    const ch0 = channelData[0];
    const ch1 = channelData[1];
    for (let i = 0; i < samplesCount; i++) {
      let s0 = ch0[i];
      let s1 = ch1[i];
      if (s0 > 1) s0 = 1;
      else if (s0 < -1) s0 = -1;
      if (s1 > 1) s1 = 1;
      else if (s1 < -1) s1 = -1;
      out.writeInt16LE(s0 < 0 ? Math.round(s0 * 32768) : Math.round(s0 * 32767), offset);
      out.writeInt16LE(s1 < 0 ? Math.round(s1 * 32768) : Math.round(s1 * 32767), offset + 2);
      offset += 4;
    }
  }
  return out;
}

/**
 * Computes a normalized peak waveform array (0..1, `bars` entries) directly from a 16-bit PCM WAV file on disk.
 * Uses strided sampling on large WAV files so even 1-hour videos finish in < 5ms.
 */
async function computeWaveformFromWavFile(wavPath, bars = 220) {
  const fh = await fs.promises.open(wavPath, "r");
  try {
    const stat = await fh.stat();
    if (stat.size <= 64) {
      return new Array(bars).fill(0);
    }

    // Parse RIFF chunks to find actual 'fmt ' and 'data' offsets (ffmpeg adds a LIST/INFO chunk before data!)
    const probe = Buffer.alloc(Math.min(4096, stat.size));
    await fh.read(probe, 0, probe.length, 0);

    let numChannels = 2;
    let dataOffset = 44;
    let dataSize = stat.size - 44;

    if (probe.toString("ascii", 0, 4) === "RIFF" && probe.toString("ascii", 8, 12) === "WAVE") {
      let p = 12;
      while (p + 8 <= probe.length) {
        const id = probe.toString("ascii", p, p + 4);
        const sz = probe.readUInt32LE(p + 4);
        if (id === "fmt " && p + 12 <= probe.length) {
          numChannels = Math.max(1, probe.readUInt16LE(p + 10));
        } else if (id === "data") {
          dataOffset = p + 8;
          dataSize = Math.min(sz, stat.size - dataOffset);
          break;
        }
        p += 8 + sz + (sz % 2);
      }
    }

    const bytesPerFrame = numChannels * 2;
    const totalFrames = Math.floor(dataSize / bytesPerFrame);
    if (totalFrames <= 0) {
      return new Array(bars).fill(0);
    }

    const peaks = new Float32Array(bars);
    const windowBuf = Buffer.allocUnsafe(8192);
    let globalMax = 0;

    for (let b = 0; b < bars; b++) {
      const startFrame = Math.floor((b / bars) * totalFrames);
      const endFrame = Math.max(startFrame + 1, Math.floor(((b + 1) / bars) * totalFrames));
      const spanFrames = endFrame - startFrame;
      // Sample up to 1024 frames from each bar bucket for instant response
      const readFrames = Math.min(spanFrames, 1024);
      const bytePos = dataOffset + startFrame * bytesPerFrame;
      const byteLen = Math.min(windowBuf.length, readFrames * bytesPerFrame);
      const { bytesRead } = await fh.read(windowBuf, 0, byteLen, bytePos);

      let maxAmp = 0;
      for (let i = 0; i + 1 < bytesRead; i += 2) {
        const val = Math.abs(windowBuf.readInt16LE(i)) / 32768;
        if (val > maxAmp) maxAmp = val;
      }
      peaks[b] = maxAmp;
      if (maxAmp > globalMax) globalMax = maxAmp;
    }

    const norm = globalMax > 0.01 ? globalMax : 1;
    return Array.from(peaks, (v) => Math.round(Math.min(1, v / norm) * 1000) / 1000);
  } finally {
    await fh.close();
  }
}

module.exports = {
  buildWavHeader,
  floatChannelsToPcm16Buffer,
  computeWaveformFromWavFile,
};
