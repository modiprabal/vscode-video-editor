import fs from "fs";
import zlib from "zlib";
import path from "path";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const outPath = path.resolve(__dirname, "..", "media", "icon.png");

// Render at 512x512 and 2x2 box-filter downsample to 256x256 for crisp anti-aliased edges and true RGBA alpha corners
const HI = 512;
const LO = 256;
const hiBuf = new Float32Array(HI * HI * 4);

function clamp01(v) {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function smoothstep(edge0, edge1, x) {
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

function sdRoundedBox(px, py, cx, cy, hw, hh, r) {
  const qx = Math.abs(px - cx) - hw + r;
  const qy = Math.abs(py - cy) - hh + r;
  const outDist = Math.hypot(Math.max(qx, 0), Math.max(qy, 0));
  const inDist = Math.min(Math.max(qx, qy), 0);
  return outDist + inDist - r;
}

function sdSegment(px, py, ax, ay, bx, by) {
  const pax = px - ax;
  const pay = py - ay;
  const bax = bx - ax;
  const bay = by - ay;
  const denom = bax * bax + bay * bay;
  const h = denom > 0 ? clamp01((pax * bax + pay * bay) / denom) : 0;
  return Math.hypot(pax - bax * h, pay - bay * h);
}

// Signed distance to a convex clockwise/CCW triangle
function sdTriangle(px, py, x0, y0, x1, y1, x2, y2) {
  const e0x = x1 - x0, e0y = y1 - y0;
  const e1x = x2 - x1, e1y = y2 - y1;
  const e2x = x0 - x2, e2y = y0 - y2;

  const v0x = px - x0, v0y = py - y0;
  const v1x = px - x1, v1y = py - y1;
  const v2x = px - x2, v2y = py - y2;

  const pq0h = clamp01((v0x * e0x + v0y * e0y) / (e0x * e0x + e0y * e0y));
  const pq1h = clamp01((v1x * e1x + v1y * e1y) / (e1x * e1x + e1y * e1y));
  const pq2h = clamp01((v2x * e2x + v2y * e2y) / (e2x * e2x + e2y * e2y));

  const d0 = Math.hypot(v0x - e0x * pq0h, v0y - e0y * pq0h);
  const d1 = Math.hypot(v1x - e1x * pq1h, v1y - e1y * pq1h);
  const d2 = Math.hypot(v2x - e2x * pq2h, v2y - e2y * pq2h);

  const s = Math.sign(e0x * e2y - e0y * e2x);
  const c0 = s * (v0x * e0y - v0y * e0x);
  const c1 = s * (v1x * e1y - v1y * e1x);
  const c2 = s * (v2x * e2y - v2y * e2x);

  const minD = Math.min(d0, d1, d2);
  const inside = c0 <= 0 && c1 <= 0 && c2 <= 0;
  return inside ? -minD : minD;
}

function brandGrad(x, y) {
  // Matches Quick Image Cropper cyan (#38bdf8) -> blue (#3b82f6) -> indigo (#6366f1)
  const t = clamp01(((x - 90) + (y - 90)) / 660);
  let r, g, b;
  if (t < 0.5) {
    const u = t * 2;
    r = 56 * (1 - u) + 59 * u;
    g = 189 * (1 - u) + 130 * u;
    b = 248 * (1 - u) + 246 * u;
  } else {
    const u = (t - 0.5) * 2;
    r = 59 * (1 - u) + 109 * u;
    g = 130 * (1 - u) + 94 * u;
    b = 246 * (1 - u) + 244 * u;
  }
  return [r / 255, g / 255, b / 255];
}

function blendOver(dstIdx, sr, sg, sb, sa) {
  if (sa <= 0) return;
  const da = hiBuf[dstIdx + 3];
  const outA = sa + da * (1 - sa);
  if (outA <= 0) return;
  hiBuf[dstIdx] = (sr * sa + hiBuf[dstIdx] * da * (1 - sa)) / outA;
  hiBuf[dstIdx + 1] = (sg * sa + hiBuf[dstIdx + 1] * da * (1 - sa)) / outA;
  hiBuf[dstIdx + 2] = (sb * sa + hiBuf[dstIdx + 2] * da * (1 - sa)) / outA;
  hiBuf[dstIdx + 3] = outA;
}

const waveHeights = [26, 46, 34, 62, 44, 68, 36, 54, 28];

for (let y = 0; y < HI; y++) {
  for (let x = 0; x < HI; x++) {
    const idx = (y * HI + x) * 4;

    // 1. Dark squircle background with subtle top-left highlight border
    const bgDist = sdRoundedBox(x, y, 256, 256, 244, 244, 108);
    const bgAlpha = 1 - smoothstep(-1.2, 1.2, bgDist);
    if (bgAlpha <= 0) continue;

    const vGrad = y / HI;
    let bgR = (35 * (1 - vGrad) + 19 * vGrad) / 255;
    let bgG = (37 * (1 - vGrad) + 20 * vGrad) / 255;
    let bgB = (42 * (1 - vGrad) + 24 * vGrad) / 255;

    // Inner subtle border ring
    const borderRing = 1 - smoothstep(0, 3.2, Math.abs(bgDist + 5));
    bgR += borderRing * 0.14;
    bgG += borderRing * 0.15;
    bgB += borderRing * 0.17;

    hiBuf[idx] = clamp01(bgR);
    hiBuf[idx + 1] = clamp01(bgG);
    hiBuf[idx + 2] = clamp01(bgB);
    hiBuf[idx + 3] = bgAlpha;

    const [gr, gg, gb] = brandGrad(x, y);

    // 2. Subtle rule-of-thirds crop frame lines inside video viewport
    const frameLeft = 114, frameRight = 398, frameTop = 104, frameBot = 312;
    if (x >= frameLeft && x <= frameRight && y >= frameTop && y <= frameBot) {
      const gx1 = frameLeft + (frameRight - frameLeft) / 3;
      const gx2 = frameLeft + ((frameRight - frameLeft) * 2) / 3;
      const gy1 = frameTop + (frameBot - frameTop) / 3;
      const gy2 = frameTop + ((frameBot - frameTop) * 2) / 3;
      const gridDist = Math.min(
        Math.abs(x - gx1),
        Math.abs(x - gx2),
        Math.abs(y - gy1),
        Math.abs(y - gy2)
      );
      const gridA = (1 - smoothstep(0.5, 2.2, gridDist)) * 0.16;
      blendOver(idx, gr, gg, gb, gridA);
    }

    // 3. Crop frame corner & edge L-brackets around the video area
    const strokeR = 13;
    const dTop = sdSegment(x, y, 86, frameTop, frameRight - 14, frameTop);
    const dLeft = sdSegment(x, y, frameLeft, 76, frameLeft, frameBot - 14);
    const dBot = sdSegment(x, y, frameLeft + 14, frameBot, 426, frameBot);
    const dRight = sdSegment(x, y, frameRight, frameTop + 14, frameRight, 340);
    const bracketDist = Math.min(dTop, dLeft, dBot, dRight) - strokeR;
    const bracketA = 1 - smoothstep(-1.1, 1.1, bracketDist);
    blendOver(idx, gr, gg, gb, bracketA);

    // 4. Rounded Play triangle centered inside the video crop frame
    const triDist = sdTriangle(x, y, 222, 158, 222, 258, 308, 208) - 10;
    const triA = 1 - smoothstep(-1.2, 1.2, triDist);
    blendOver(idx, gr, gg, gb, triA);

    // 5. Audio waveform + amber trim brackets along the bottom (symbolizes AAC audio + timeline trim!)
    const waveY = 392;
    for (let i = 0; i < waveHeights.length; i++) {
      const bx = 148 + i * 27;
      const hh = waveHeights[i] * 0.5;
      const dBar = sdSegment(x, y, bx, waveY - hh, bx, waveY + hh) - 6.5;
      const barA = 1 - smoothstep(-1.1, 1.1, dBar);
      if (barA > 0) {
        blendOver(idx, 0.306, 0.82, 0.77, barA * 0.95); // Teal audio waveform (#4ed1c5)
      }
    }

    // Amber trim [ and ] handles flanking the waveform
    const dTrimL1 = sdSegment(x, y, 114, waveY - 36, 114, waveY + 36);
    const dTrimL2 = sdSegment(x, y, 114, waveY - 36, 128, waveY - 36);
    const dTrimL3 = sdSegment(x, y, 114, waveY + 36, 128, waveY + 36);
    const dTrimR1 = sdSegment(x, y, 398, waveY - 36, 398, waveY + 36);
    const dTrimR2 = sdSegment(x, y, 384, waveY - 36, 398, waveY - 36);
    const dTrimR3 = sdSegment(x, y, 384, waveY + 36, 398, waveY + 36);
    const trimDist =
      Math.min(dTrimL1, dTrimL2, dTrimL3, dTrimR1, dTrimR2, dTrimR3) - 6.5;
    const trimA = 1 - smoothstep(-1.1, 1.1, trimDist);
    if (trimA > 0) {
      blendOver(idx, 0.96, 0.64, 0.08, trimA); // Amber trim handles (#f59e0b)
    }
  }
}

// Downsample 512x512 -> 256x256 RGBA
const rawScanlines = Buffer.alloc(LO * (1 + LO * 4));
for (let y = 0; y < LO; y++) {
  const rowOffset = y * (1 + LO * 4);
  rawScanlines[rowOffset] = 0; // PNG filter type 0 (None)
  for (let x = 0; x < LO; x++) {
    let r = 0, g = 0, b = 0, a = 0;
    for (let dy = 0; dy < 2; dy++) {
      for (let dx = 0; dx < 2; dx++) {
        const si = ((y * 2 + dy) * HI + (x * 2 + dx)) * 4;
        const sa = hiBuf[si + 3];
        r += hiBuf[si] * sa;
        g += hiBuf[si + 1] * sa;
        b += hiBuf[si + 2] * sa;
        a += sa;
      }
    }
    const avgA = a / 4;
    const pxOff = rowOffset + 1 + x * 4;
    if (avgA > 0) {
      rawScanlines[pxOff] = Math.round(clamp01(r / a) * 255);
      rawScanlines[pxOff + 1] = Math.round(clamp01(g / a) * 255);
      rawScanlines[pxOff + 2] = Math.round(clamp01(b / a) * 255);
      rawScanlines[pxOff + 3] = Math.round(clamp01(avgA) * 255);
    }
  }
}

// Encode valid PNG
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const typeBuf = Buffer.from(type, "ascii");
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcInput = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([lenBuf, crcInput, crcBuf]);
}

const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(LO, 0);
ihdr.writeUInt32BE(LO, 4);
ihdr[8] = 8; // 8-bit depth
ihdr[9] = 6; // RGBA
ihdr[10] = 0;
ihdr[11] = 0;
ihdr[12] = 0;

const idat = zlib.deflateSync(rawScanlines, { level: 9 });
const pngSignature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const pngFile = Buffer.concat([
  pngSignature,
  pngChunk("IHDR", ihdr),
  pngChunk("IDAT", idat),
  pngChunk("IEND", Buffer.alloc(0)),
]);

await fs.promises.writeFile(outPath, pngFile);
console.log(`Generated ${outPath} (${(pngFile.length / 1024).toFixed(1)} KB)`);
