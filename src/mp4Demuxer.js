const fs = require("fs");

const CONTAINER_BOXES = new Set([
  "moov",
  "trak",
  "mdia",
  "minf",
  "stbl",
  "edts",
  "dinf",
  "udta",
  "mvex",
  "moof",
  "traf",
]);

function readAscii(buf, offset, len) {
  return buf.toString("latin1", offset, offset + len);
}

function parseDescriptorLength(buf, offset, end) {
  let len = 0;
  let pos = offset;
  for (let i = 0; i < 4 && pos < end; i++) {
    const b = buf[pos++];
    len = (len << 7) | (b & 0x7f);
    if ((b & 0x80) === 0) {
      break;
    }
  }
  return { len, nextOffset: pos };
}

/**
 * Extracts AudioSpecificConfig (Tag 0x05) from an ISO-BMFF esds box payload.
 */
function parseEsdsBox(buf) {
  // esds is a FullBox: 4 bytes version + flags
  let pos = 4;
  const end = buf.length;
  while (pos < end) {
    const tag = buf[pos++];
    const { len, nextOffset } = parseDescriptorLength(buf, pos, end);
    pos = nextOffset;
    if (tag === 0x03) {
      // ES_Descriptor: ES_ID (2 bytes) + flags (1 byte)
      if (pos + 3 > end) break;
      const flags = buf[pos + 2];
      pos += 3;
      if (flags & 0x80) pos += 2; // streamDependenceFlag
      if (flags & 0x40) {
        const urlLen = buf[pos];
        pos += 1 + urlLen;
      }
      if (flags & 0x20) pos += 2; // OCRstreamFlag
    } else if (tag === 0x04) {
      // DecoderConfigDescriptor: objectTypeIndication (1) + streamType (1) + bufferSizeDB (3) + maxBitrate (4) + avgBitrate (4) = 13 bytes
      pos += 13;
    } else if (tag === 0x05) {
      // DecoderSpecificInfo -> AudioSpecificConfig!
      if (pos + len <= end && len > 0) {
        return new Uint8Array(buf.buffer, buf.byteOffset + pos, len).slice();
      }
      break;
    } else {
      pos += len;
    }
  }
  return null;
}

const AAC_SAMPLE_RATES = [
  96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000, 7350,
];

function buildDefaultAudioSpecificConfig(sampleRate, channelCount) {
  let freqIdx = AAC_SAMPLE_RATES.indexOf(sampleRate);
  if (freqIdx < 0) freqIdx = 4; // 44100 fallback
  const audioObjectType = 2; // AAC-LC
  const chanCfg = Math.max(1, Math.min(7, channelCount || 2));
  const b0 = (audioObjectType << 3) | (freqIdx >> 1);
  const b1 = ((freqIdx & 1) << 7) | (chanCfg << 3);
  return new Uint8Array([b0, b1]);
}

function parseBoxesInBuffer(buf, start, end) {
  const boxes = [];
  let offset = start;
  while (offset + 8 <= end) {
    let size = buf.readUInt32BE(offset);
    const type = readAscii(buf, offset + 4, 4);
    let headerSize = 8;
    if (size === 1) {
      if (offset + 16 > end) break;
      size = Number(buf.readBigUInt64BE(offset + 8));
      headerSize = 16;
    } else if (size === 0) {
      size = end - offset;
    }
    if (size < headerSize || offset + size > end) {
      break;
    }
    const bodyStart = offset + headerSize;
    const bodyEnd = offset + size;
    const box = {
      type,
      offset,
      size,
      bodyStart,
      bodyEnd,
      children: CONTAINER_BOXES.has(type) ? parseBoxesInBuffer(buf, bodyStart, bodyEnd) : [],
    };
    boxes.push(box);
    offset += size;
  }
  return boxes;
}

function findChild(box, type) {
  return box.children.find((c) => c.type === type) || null;
}

function findChildren(box, type) {
  return box.children.filter((c) => c.type === type);
}

function parseStsd(buf, stsdBox, handlerType) {
  const pos = stsdBox.bodyStart;
  const end = stsdBox.bodyEnd;
  if (pos + 8 > end) return null;
  const entryCount = buf.readUInt32BE(pos + 4);
  if (entryCount < 1) return null;

  const entryOffset = pos + 8;
  if (entryOffset + 8 > end) return null;
  const entrySize = buf.readUInt32BE(entryOffset);
  const codec = readAscii(buf, entryOffset + 4, 4);
  const entryEnd = Math.min(end, entryOffset + entrySize);

  if (handlerType === "vide") {
    // VisualSampleEntry: 8 (box header) + 6 (reserved) + 2 (data_ref_idx) + 16 (pre_defined/reserved) = 32 bytes before width/height
    if (entryOffset + 36 <= entryEnd) {
      const width = buf.readUInt16BE(entryOffset + 32);
      const height = buf.readUInt16BE(entryOffset + 34);
      return { codec: codec.trim(), width, height };
    }
    return { codec: codec.trim(), width: 0, height: 0 };
  }

  if (handlerType === "soun") {
    // AudioSampleEntry: 8 (box header) + 6 (reserved) + 2 (data_ref_idx) = 16
    // version (2) at +16, channelCount (2) at +24, sampleSize (2) at +26, sampleRate (16.16 fixed) at +32
    let version = 0;
    let channelCount = 2;
    let sampleRate = 44100;
    let subBoxesOffset = entryOffset + 36;

    if (entryOffset + 36 <= entryEnd) {
      version = buf.readUInt16BE(entryOffset + 16);
      channelCount = buf.readUInt16BE(entryOffset + 24) || 2;
      sampleRate = buf.readUInt16BE(entryOffset + 32) || 44100;
      if (version === 1) {
        subBoxesOffset = entryOffset + 36 + 16;
      } else if (version === 2) {
        subBoxesOffset = entryOffset + 72;
        if (entryOffset + 56 <= entryEnd) {
          const floatRate = buf.readDoubleBE(entryOffset + 40);
          if (floatRate > 0 && Number.isFinite(floatRate)) {
            sampleRate = Math.round(floatRate);
          }
          const v2Ch = buf.readUInt32BE(entryOffset + 48);
          if (v2Ch > 0 && v2Ch <= 16) {
            channelCount = v2Ch;
          }
        }
      }
    }

    let audioSpecificConfig = null;
    if (subBoxesOffset + 8 <= entryEnd) {
      const subBoxes = parseBoxesInBuffer(buf, subBoxesOffset, entryEnd);
      let esds = subBoxes.find((b) => b.type === "esds");
      if (!esds) {
        // QuickTime .mov files often nest esds inside a 'wave' box
        const wave = subBoxes.find((b) => b.type === "wave");
        if (wave) {
          const waveChildren = parseBoxesInBuffer(buf, wave.bodyStart, wave.bodyEnd);
          esds = waveChildren.find((b) => b.type === "esds");
        }
      }
      if (esds) {
        audioSpecificConfig = parseEsdsBox(buf.subarray(esds.bodyStart, esds.bodyEnd));
      }
    }

    // Parse true sampleRate / channels from AudioSpecificConfig when present (handles HE-AAC / high rates)
    if (audioSpecificConfig && audioSpecificConfig.length >= 2) {
      let idx = ((audioSpecificConfig[0] & 0x07) << 1) | (audioSpecificConfig[1] >> 7);
      if (idx === 0x0f && audioSpecificConfig.length >= 5) {
        const explicitRate =
          ((audioSpecificConfig[1] & 0x7f) << 17) |
          (audioSpecificConfig[2] << 9) |
          (audioSpecificConfig[3] << 1) |
          (audioSpecificConfig[4] >> 7);
        if (explicitRate > 0) sampleRate = explicitRate;
      } else if (idx < AAC_SAMPLE_RATES.length) {
        sampleRate = AAC_SAMPLE_RATES[idx];
      }
    }

    return {
      codec: codec.trim(),
      channelCount,
      sampleRate,
      audioSpecificConfig,
    };
  }

  return { codec: codec.trim() };
}

function buildSampleTable(buf, stblBox) {
  const stsz = findChild(stblBox, "stsz");
  const stsc = findChild(stblBox, "stsc");
  const stco = findChild(stblBox, "stco");
  const co64 = findChild(stblBox, "co64");

  if (!stsz || !stsc || (!stco && !co64)) {
    return [];
  }

  // Parse chunk offsets
  const chunkOffsets = [];
  if (stco) {
    const count = buf.readUInt32BE(stco.bodyStart + 4);
    let p = stco.bodyStart + 8;
    for (let i = 0; i < count && p + 4 <= stco.bodyEnd; i++, p += 4) {
      chunkOffsets.push(buf.readUInt32BE(p));
    }
  } else if (co64) {
    const count = buf.readUInt32BE(co64.bodyStart + 4);
    let p = co64.bodyStart + 8;
    for (let i = 0; i < count && p + 8 <= co64.bodyEnd; i++, p += 8) {
      chunkOffsets.push(Number(buf.readBigUInt64BE(p)));
    }
  }

  // Parse sample sizes
  const uniformSize = buf.readUInt32BE(stsz.bodyStart + 4);
  const sampleCount = buf.readUInt32BE(stsz.bodyStart + 8);
  const sampleSizes = new Uint32Array(sampleCount);
  if (uniformSize > 0) {
    sampleSizes.fill(uniformSize);
  } else {
    let p = stsz.bodyStart + 12;
    for (let i = 0; i < sampleCount && p + 4 <= stsz.bodyEnd; i++, p += 4) {
      sampleSizes[i] = buf.readUInt32BE(p);
    }
  }

  // Parse sample-to-chunk runs
  const stscCount = buf.readUInt32BE(stsc.bodyStart + 4);
  const runs = [];
  let p = stsc.bodyStart + 8;
  for (let i = 0; i < stscCount && p + 12 <= stsc.bodyEnd; i++, p += 12) {
    runs.push({
      firstChunk: buf.readUInt32BE(p), // 1-based
      samplesPerChunk: buf.readUInt32BE(p + 4),
    });
  }

  const samples = [];
  let sampleIndex = 0;
  for (let r = 0; r < runs.length && sampleIndex < sampleCount; r++) {
    const startChunkIdx = Math.max(0, runs[r].firstChunk - 1);
    const endChunkIdx =
      r + 1 < runs.length
        ? Math.min(chunkOffsets.length, runs[r + 1].firstChunk - 1)
        : chunkOffsets.length;
    const spc = runs[r].samplesPerChunk;

    for (let c = startChunkIdx; c < endChunkIdx && sampleIndex < sampleCount; c++) {
      let byteOffset = chunkOffsets[c];
      for (let s = 0; s < spc && sampleIndex < sampleCount; s++) {
        const byteLength = sampleSizes[sampleIndex];
        if (byteLength > 0) {
          samples.push({ offset: byteOffset, size: byteLength });
          byteOffset += byteLength;
        }
        sampleIndex++;
      }
    }
  }

  return samples;
}

function parseTrack(buf, trakBox) {
  const mdia = findChild(trakBox, "mdia");
  if (!mdia) return null;
  const hdlr = findChild(mdia, "hdlr");
  const mdhd = findChild(mdia, "mdhd");
  const minf = findChild(mdia, "minf");
  if (!hdlr || !minf) return null;

  if (hdlr.bodyStart + 12 > hdlr.bodyEnd) return null;
  const handlerType = readAscii(buf, hdlr.bodyStart + 8, 4);

  let durationSec = 0;
  if (mdhd && mdhd.bodyStart + 24 <= mdhd.bodyEnd) {
    const ver = buf[mdhd.bodyStart];
    if (ver === 1 && mdhd.bodyStart + 32 <= mdhd.bodyEnd) {
      const timescale = buf.readUInt32BE(mdhd.bodyStart + 20);
      const duration = Number(buf.readBigUInt64BE(mdhd.bodyStart + 24));
      if (timescale > 0) durationSec = duration / timescale;
    } else {
      const timescale = buf.readUInt32BE(mdhd.bodyStart + 12);
      const duration = buf.readUInt32BE(mdhd.bodyStart + 16);
      if (timescale > 0) durationSec = duration / timescale;
    }
  }

  const stbl = findChild(minf, "stbl");
  if (!stbl) return null;
  const stsd = findChild(stbl, "stsd");
  const codecInfo = stsd ? parseStsd(buf, stsd, handlerType) : null;

  let trackId = 0;
  const tkhd = findChild(trakBox, "tkhd");
  if (tkhd && tkhd.bodyStart + 20 <= tkhd.bodyEnd) {
    const ver = buf[tkhd.bodyStart];
    trackId = ver === 1 ? buf.readUInt32BE(tkhd.bodyStart + 20) : buf.readUInt32BE(tkhd.bodyStart + 12);
  }

  return {
    trackId,
    handlerType,
    durationSec,
    codecInfo,
    stbl,
  };
}

/**
 * Inspects an ISO-BMFF (.mp4 / .mov / .m4v) file on disk by scanning top-level box headers
 * and reading only the `moov` box (plus fragmented `moof` boxes if needed).
 */
async function inspectIsoBmffFile(filePath) {
  const fh = await fs.promises.open(filePath, "r");
  try {
    const stat = await fh.stat();
    const fileSize = stat.size;
    const headerBuf = Buffer.alloc(16);

    let offset = 0;
    let moovOffset = -1;
    let moovSize = 0;
    const moofBoxes = [];

    while (offset + 8 <= fileSize) {
      const { bytesRead } = await fh.read(headerBuf, 0, Math.min(16, fileSize - offset), offset);
      if (bytesRead < 8) break;
      let size = headerBuf.readUInt32BE(0);
      const type = readAscii(headerBuf, 4, 4);
      let hdrLen = 8;
      if (size === 1) {
        if (bytesRead < 16) break;
        size = Number(headerBuf.readBigUInt64BE(8));
        hdrLen = 16;
      } else if (size === 0) {
        size = fileSize - offset;
      }
      if (size < hdrLen || offset + size > fileSize) {
        break;
      }
      if (type === "moov") {
        moovOffset = offset;
        moovSize = size;
      } else if (type === "moof") {
        moofBoxes.push({ offset, size });
      }
      offset += size;
    }

    if (moovOffset < 0 || moovSize <= 8 || moovSize > 256 * 1024 * 1024) {
      return null;
    }

    const moovBuf = Buffer.alloc(moovSize);
    await fh.read(moovBuf, 0, moovSize, moovOffset);
    const parsedTop = parseBoxesInBuffer(moovBuf, 0, moovSize);
    const moov = parsedTop[0];
    if (!moov || moov.type !== "moov") {
      return null;
    }

    let movieDurationSec = 0;
    const mvhd = findChild(moov, "mvhd");
    if (mvhd && mvhd.bodyStart + 20 <= mvhd.bodyEnd) {
      const ver = moovBuf[mvhd.bodyStart];
      if (ver === 1 && mvhd.bodyStart + 32 <= mvhd.bodyEnd) {
        const ts = moovBuf.readUInt32BE(mvhd.bodyStart + 20);
        const dur = Number(moovBuf.readBigUInt64BE(mvhd.bodyStart + 24));
        if (ts > 0) movieDurationSec = dur / ts;
      } else {
        const ts = moovBuf.readUInt32BE(mvhd.bodyStart + 12);
        const dur = moovBuf.readUInt32BE(mvhd.bodyStart + 16);
        if (ts > 0) movieDurationSec = dur / ts;
      }
    }

    const traks = findChildren(moov, "trak")
      .map((t) => parseTrack(moovBuf, t))
      .filter(Boolean);

    const videoTrack = traks.find((t) => t.handlerType === "vide") || null;
    const audioTrack = traks.find((t) => t.handlerType === "soun") || null;

    let audioSamples = [];
    if (audioTrack) {
      audioSamples = buildSampleTable(moovBuf, audioTrack.stbl);

      // Handle fragmented MP4 (fMP4) if stbl has 0 samples and moof boxes exist
      if (audioSamples.length === 0 && moofBoxes.length > 0) {
        let defaultSampleSize = 0;
        const mvex = findChild(moov, "mvex");
        if (mvex) {
          for (const trex of findChildren(mvex, "trex")) {
            if (trex.bodyStart + 20 <= trex.bodyEnd) {
              const tid = moovBuf.readUInt32BE(trex.bodyStart + 4);
              if (tid === audioTrack.trackId) {
                defaultSampleSize = moovBuf.readUInt32BE(trex.bodyStart + 16);
              }
            }
          }
        }
        for (const mf of moofBoxes) {
          if (mf.size > 16 * 1024 * 1024) continue;
          const mfBuf = Buffer.alloc(mf.size);
          await fh.read(mfBuf, 0, mf.size, mf.offset);
          const moof = parseBoxesInBuffer(mfBuf, 0, mf.size)[0];
          if (!moof) continue;
          for (const traf of findChildren(moof, "traf")) {
            const tfhd = findChild(traf, "tfhd");
            if (!tfhd || tfhd.bodyStart + 8 > tfhd.bodyEnd) continue;
            const tfFlags =
              (mfBuf[tfhd.bodyStart + 1] << 16) |
              (mfBuf[tfhd.bodyStart + 2] << 8) |
              mfBuf[tfhd.bodyStart + 3];
            const tid = mfBuf.readUInt32BE(tfhd.bodyStart + 4);
            if (tid !== audioTrack.trackId) continue;

            let p = tfhd.bodyStart + 8;
            let baseDataOffset = mf.offset;
            let trafDefaultSampleSize = defaultSampleSize;
            if (tfFlags & 0x000001) {
              baseDataOffset = Number(mfBuf.readBigUInt64BE(p));
              p += 8;
            }
            if (tfFlags & 0x000002) p += 4;
            if (tfFlags & 0x000008) p += 4;
            if (tfFlags & 0x000010) {
              trafDefaultSampleSize = mfBuf.readUInt32BE(p);
              p += 4;
            }

            for (const trun of findChildren(traf, "trun")) {
              if (trun.bodyStart + 8 > trun.bodyEnd) continue;
              const trFlags =
                (mfBuf[trun.bodyStart + 1] << 16) |
                (mfBuf[trun.bodyStart + 2] << 8) |
                mfBuf[trun.bodyStart + 3];
              const count = mfBuf.readUInt32BE(trun.bodyStart + 4);
              let tp = trun.bodyStart + 8;
              let dataOffset = baseDataOffset;
              if (trFlags & 0x000001) {
                dataOffset = baseDataOffset + mfBuf.readInt32BE(tp);
                tp += 4;
              }
              if (trFlags & 0x000004) tp += 4;

              let curOffset = dataOffset;
              for (let i = 0; i < count && tp <= trun.bodyEnd; i++) {
                if (trFlags & 0x000100) tp += 4; // duration
                let sSize = trafDefaultSampleSize;
                if (trFlags & 0x000200) {
                  sSize = mfBuf.readUInt32BE(tp);
                  tp += 4;
                }
                if (trFlags & 0x000400) tp += 4; // flags
                if (trFlags & 0x000800) tp += 4; // composition time offset
                if (sSize > 0 && curOffset + sSize <= fileSize) {
                  audioSamples.push({ offset: curOffset, size: sSize });
                  curOffset += sSize;
                }
              }
            }
          }
        }
      }
    }

    const durationSec =
      movieDurationSec ||
      (videoTrack && videoTrack.durationSec) ||
      (audioTrack && audioTrack.durationSec) ||
      0;

    return {
      durationSec,
      video: videoTrack
        ? {
            codec: videoTrack.codecInfo?.codec || "unknown",
            width: videoTrack.codecInfo?.width || 0,
            height: videoTrack.codecInfo?.height || 0,
          }
        : null,
      audio: audioTrack
        ? {
            codec: audioTrack.codecInfo?.codec || "unknown",
            sampleRate: audioTrack.codecInfo?.sampleRate || 44100,
            channelCount: audioTrack.codecInfo?.channelCount || 2,
            audioSpecificConfig:
              audioTrack.codecInfo?.audioSpecificConfig ||
              buildDefaultAudioSpecificConfig(
                audioTrack.codecInfo?.sampleRate || 44100,
                audioTrack.codecInfo?.channelCount || 2
              ),
            samples: audioSamples,
          }
        : null,
    };
  } finally {
    await fh.close();
  }
}

/**
 * Reads audio sample frames in batches from disk without loading the video track into memory.
 */
async function* readAudioSampleBatches(filePath, samples, batchSize = 512) {
  const fh = await fs.promises.open(filePath, "r");
  try {
    for (let i = 0; i < samples.length; i += batchSize) {
      const slice = samples.slice(i, i + batchSize);
      // Coalesce contiguous samples into single disk reads for fast I/O
      const frames = [];
      let j = 0;
      while (j < slice.length) {
        const startOffset = slice[j].offset;
        let totalBytes = slice[j].size;
        let k = j + 1;
        while (
          k < slice.length &&
          slice[k].offset === startOffset + totalBytes &&
          totalBytes + slice[k].size <= 2 * 1024 * 1024
        ) {
          totalBytes += slice[k].size;
          k++;
        }
        const chunkBuf = Buffer.allocUnsafe(totalBytes);
        await fh.read(chunkBuf, 0, totalBytes, startOffset);
        let rel = 0;
        for (let m = j; m < k; m++) {
          const sz = slice[m].size;
          frames.push(new Uint8Array(chunkBuf.buffer, chunkBuf.byteOffset + rel, sz));
          rel += sz;
        }
        j = k;
      }
      yield frames;
    }
  } finally {
    await fh.close();
  }
}

module.exports = {
  inspectIsoBmffFile,
  readAudioSampleBatches,
};
