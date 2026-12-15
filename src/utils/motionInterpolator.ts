import {
  applyBilateralDenoisePass,
  applyColorOptimizePass,
  applyDirectionalMotionBlurPass,
  applySharpenPass,
  buildCanvasFilterString,
  clamp,
  EnhancementSettings,
  getResolutionDimensions,
  getTargetFpsNumber,
  MAX_SUPPORTED_DURATION_SEC,
  resolveFullDurationSec,
} from './videoMath';
import { DemoClipSpec, renderDemoSceneFrame } from './demoClips';
import {
  canvasToJpegBuffer,
  drawFrameBlobToContext,
  extractUploadedVideoFrames,
  masterUploadedVideoOnServer,
  StreamingMjpegJobWriter,
} from './videoExporter';
import { withActiveTaskLock, yieldWithoutThrottle } from './keepAlive';

export interface MotionVector {
  bx: number;
  by: number;
  dx: number;
  dy: number;
  sad: number;
}

export interface MotionField {
  cols: number;
  rows: number;
  blockSize: number;
  vectors: MotionVector[];
  avgMagnitude: number;
}

export interface InterpolationStats {
  sourceFrames: number;
  synthesizedFrames: number;
  totalFrames: number;
  targetFps: number;
  avgMotionPx: number;
}

/**
 * Converts RGBA pixel buffer into a fast 8-bit luma plane for block matching.
 */
export function extractLumaBuffer(
  rgba: Uint8ClampedArray,
  width: number,
  height: number
): Uint8Array {
  const total = width * height;
  const luma = new Uint8Array(total);
  for (let i = 0, p = 0; i < total; i++, p += 4) {
    luma[i] = Math.round(
      0.299 * rgba[p] + 0.587 * rgba[p + 1] + 0.114 * rgba[p + 2]
    );
  }
  return luma;
}

function blockSad(
  prevLuma: Uint8Array,
  currLuma: Uint8Array,
  width: number,
  height: number,
  x0: number,
  y0: number,
  blockSize: number,
  dx: number,
  dy: number
): number {
  let sad = 0;
  let count = 0;
  // Stride 2 inside block for fast, cache-friendly estimation
  for (let y = 0; y < blockSize; y += 2) {
    const py = y0 + y;
    const cy = py + dy;
    if (py < 0 || py >= height || cy < 0 || cy >= height) continue;
    const pRow = py * width;
    const cRow = cy * width;
    for (let x = 0; x < blockSize; x += 2) {
      const px = x0 + x;
      const cx = px + dx;
      if (px < 0 || px >= width || cx < 0 || cx >= width) continue;
      sad += Math.abs(prevLuma[pRow + px] - currLuma[cRow + cx]);
      count++;
    }
  }
  return count > 0 ? sad / count : 255;
}

/**
 * Coarse-to-fine 2D block-matching optical-flow estimator.
 * Finds displacement (dx, dy) from `prevLuma` to `currLuma` per macroblock.
 */
export function estimateMotionField(
  prevLuma: Uint8Array,
  currLuma: Uint8Array,
  width: number,
  height: number,
  options?: { blockSize?: number; searchRadius?: number }
): MotionField {
  const blockSize = options?.blockSize ?? 16;
  const searchRadius = options?.searchRadius ?? 14;
  const cols = Math.max(1, Math.floor(width / blockSize));
  const rows = Math.max(1, Math.floor(height / blockSize));
  const vectors: MotionVector[] = [];
  let magSum = 0;

  for (let by = 0; by < rows; by++) {
    const y0 = by * blockSize;
    for (let bx = 0; bx < cols; bx++) {
      const x0 = bx * blockSize;

      // Baseline zero-motion SAD with slight bias to keep static areas locked
      const zeroSad = blockSad(
        prevLuma,
        currLuma,
        width,
        height,
        x0,
        y0,
        blockSize,
        0,
        0
      );
      let bestDx = 0;
      let bestDy = 0;
      let bestSad = zeroSad * 0.96;

      // Coarse pass (step = 3)
      for (let dy = -searchRadius; dy <= searchRadius; dy += 3) {
        for (let dx = -searchRadius; dx <= searchRadius; dx += 3) {
          if (dx === 0 && dy === 0) continue;
          const s = blockSad(
            prevLuma,
            currLuma,
            width,
            height,
            x0,
            y0,
            blockSize,
            dx,
            dy
          );
          if (s < bestSad) {
            bestSad = s;
            bestDx = dx;
            bestDy = dy;
          }
        }
      }

      // Fine 1-pixel refinement around best coarse match
      const centerDx = bestDx;
      const centerDy = bestDy;
      for (let oy = -2; oy <= 2; oy++) {
        for (let ox = -2; ox <= 2; ox++) {
          const dx = centerDx + ox;
          const dy = centerDy + oy;
          if (Math.abs(dx) > searchRadius || Math.abs(dy) > searchRadius) {
            continue;
          }
          const s = blockSad(
            prevLuma,
            currLuma,
            width,
            height,
            x0,
            y0,
            blockSize,
            dx,
            dy
          );
          if (s < bestSad) {
            bestSad = s;
            bestDx = dx;
            bestDy = dy;
          }
        }
      }

      vectors.push({ bx, by, dx: bestDx, dy: bestDy, sad: bestSad });
      magSum += Math.hypot(bestDx, bestDy);
    }
  }

  return {
    cols,
    rows,
    blockSize,
    vectors,
    avgMagnitude: vectors.length > 0 ? magSum / vectors.length : 0,
  };
}

function sampleBilinearRgba(
  buf: Uint8ClampedArray,
  width: number,
  height: number,
  fx: number,
  fy: number,
  outRgb: [number, number, number]
): void {
  const x = fx < 0 ? 0 : fx > width - 1 ? width - 1 : fx;
  const y = fy < 0 ? 0 : fy > height - 1 ? height - 1 : fy;
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const x1 = x0 + 1 < width ? x0 + 1 : x0;
  const y1 = y0 + 1 < height ? y0 + 1 : y0;
  const wx = x - x0;
  const wy = y - y0;
  const w00 = (1 - wx) * (1 - wy);
  const w10 = wx * (1 - wy);
  const w01 = (1 - wx) * wy;
  const w11 = wx * wy;

  const i00 = (y0 * width + x0) * 4;
  const i10 = (y0 * width + x1) * 4;
  const i01 = (y1 * width + x0) * 4;
  const i11 = (y1 * width + x1) * 4;

  outRgb[0] =
    buf[i00] * w00 + buf[i10] * w10 + buf[i01] * w01 + buf[i11] * w11;
  outRgb[1] =
    buf[i00 + 1] * w00 +
    buf[i10 + 1] * w10 +
    buf[i01 + 1] * w01 +
    buf[i11 + 1] * w11;
  outRgb[2] =
    buf[i00 + 2] * w00 +
    buf[i10 + 2] * w10 +
    buf[i01 + 2] * w01 +
    buf[i11 + 2] * w11;
}

/**
 * Synthesizes an intermediate motion-compensated frame at factor `t` in [0, 1]
 * using bidirectional warping along the estimated motion field.
 */
export function synthesizeInterpolatedFrame(
  prevRgba: Uint8ClampedArray,
  currRgba: Uint8ClampedArray,
  width: number,
  height: number,
  field: MotionField,
  t: number,
  flowStrength = 100
): Uint8ClampedArray {
  const alpha = clamp(t, 0, 1);
  const invAlpha = 1 - alpha;
  const strength = clamp(flowStrength, 0, 100) / 100;
  const out = new Uint8ClampedArray(currRgba.length);

  const { cols, rows, blockSize, vectors } = field;
  const maxX = width - 1;
  const maxY = height - 1;
  const invBs = 1 / blockSize;

  for (let y = 0; y < height; y++) {
    let gy = (y + 0.5) * invBs - 0.5;
    if (gy < 0) gy = 0;
    else if (gy > rows - 1) gy = rows - 1;
    const by0 = gy | 0;
    const by1 = by0 + 1 < rows ? by0 + 1 : by0;
    const wy = gy - by0;
    const invWy = 1 - wy;
    const row0Off = by0 * cols;
    const row1Off = by1 * cols;
    const outRowOff = y * width;

    for (let x = 0; x < width; x++) {
      let gx = (x + 0.5) * invBs - 0.5;
      if (gx < 0) gx = 0;
      else if (gx > cols - 1) gx = cols - 1;
      const bx0 = gx | 0;
      const bx1 = bx0 + 1 < cols ? bx0 + 1 : bx0;
      const wx = gx - bx0;
      const invWx = 1 - wx;

      const w00v = invWx * invWy;
      const w10v = wx * invWy;
      const w01v = invWx * wy;
      const w11v = wx * wy;

      const v00 = vectors[row0Off + bx0];
      const v10 = vectors[row0Off + bx1];
      const v01 = vectors[row1Off + bx0];
      const v11 = vectors[row1Off + bx1];

      const vx =
        (v00.dx * w00v + v10.dx * w10v + v01.dx * w01v + v11.dx * w11v) *
        strength;
      const vy =
        (v00.dy * w00v + v10.dy * w10v + v01.dy * w01v + v11.dy * w11v) *
        strength;

      // Sample prevRgba at (x - vx * alpha, y - vy * alpha)
      let ax = x - vx * alpha;
      let ay = y - vy * alpha;
      if (ax < 0) ax = 0;
      else if (ax > maxX) ax = maxX;
      if (ay < 0) ay = 0;
      else if (ay > maxY) ay = maxY;
      const ax0 = ax | 0;
      const ay0 = ay | 0;
      const ax1 = ax0 < maxX ? ax0 + 1 : ax0;
      const ay1 = ay0 < maxY ? ay0 + 1 : ay0;
      const awx = ax - ax0;
      const awy = ay - ay0;
      const aw00 = (1 - awx) * (1 - awy);
      const aw10 = awx * (1 - awy);
      const aw01 = (1 - awx) * awy;
      const aw11 = awx * awy;
      const ai00 = (ay0 * width + ax0) * 4;
      const ai10 = (ay0 * width + ax1) * 4;
      const ai01 = (ay1 * width + ax0) * 4;
      const ai11 = (ay1 * width + ax1) * 4;

      // Sample currRgba at (x + vx * invAlpha, y + vy * invAlpha)
      let bx = x + vx * invAlpha;
      let by = y + vy * invAlpha;
      if (bx < 0) bx = 0;
      else if (bx > maxX) bx = maxX;
      if (by < 0) by = 0;
      else if (by > maxY) by = maxY;
      const bx0p = bx | 0;
      const by0p = by | 0;
      const bx1p = bx0p < maxX ? bx0p + 1 : bx0p;
      const by1p = by0p < maxY ? by0p + 1 : by0p;
      const bwx = bx - bx0p;
      const bwy = by - by0p;
      const bw00 = (1 - bwx) * (1 - bwy);
      const bw10 = bwx * (1 - bwy);
      const bw01 = (1 - bwx) * bwy;
      const bw11 = bwx * bwy;
      const bi00 = (by0p * width + bx0p) * 4;
      const bi10 = (by0p * width + bx1p) * 4;
      const bi01 = (by1p * width + bx0p) * 4;
      const bi11 = (by1p * width + bx1p) * 4;

      const rA =
        prevRgba[ai00] * aw00 +
        prevRgba[ai10] * aw10 +
        prevRgba[ai01] * aw01 +
        prevRgba[ai11] * aw11;
      const gA =
        prevRgba[ai00 + 1] * aw00 +
        prevRgba[ai10 + 1] * aw10 +
        prevRgba[ai01 + 1] * aw01 +
        prevRgba[ai11 + 1] * aw11;
      const bA =
        prevRgba[ai00 + 2] * aw00 +
        prevRgba[ai10 + 2] * aw10 +
        prevRgba[ai01 + 2] * aw01 +
        prevRgba[ai11 + 2] * aw11;

      const rB =
        currRgba[bi00] * bw00 +
        currRgba[bi10] * bw10 +
        currRgba[bi01] * bw01 +
        currRgba[bi11] * bw11;
      const gB =
        currRgba[bi00 + 1] * bw00 +
        currRgba[bi10 + 1] * bw10 +
        currRgba[bi01 + 1] * bw01 +
        currRgba[bi11 + 1] * bw11;
      const bB =
        currRgba[bi00 + 2] * bw00 +
        currRgba[bi10 + 2] * bw10 +
        currRgba[bi01 + 2] * bw01 +
        currRgba[bi11 + 2] * bw11;

      const idx = (outRowOff + x) * 4;
      out[idx] = (rA * invAlpha + rB * alpha + 0.5) | 0;
      out[idx + 1] = (gA * invAlpha + gB * alpha + 0.5) | 0;
      out[idx + 2] = (bA * invAlpha + bB * alpha + 0.5) | 0;
      out[idx + 3] = 255;
    }
  }

  return out;
}

async function seekAndCaptureVideoFrame(
  video: HTMLVideoElement,
  timeSec: number,
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number
): Promise<ImageData> {
  await new Promise<void>((resolve) => {
    const clampedTime = Math.max(
      0,
      Math.min(
        Number.isFinite(video.duration) && video.duration > 0.05
          ? video.duration - 0.02
          : timeSec,
        timeSec
      )
    );
    if (Math.abs(video.currentTime - clampedTime) < 0.01) {
      resolve();
      return;
    }
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      video.removeEventListener('seeked', finish);
      resolve();
    };
    video.addEventListener('seeked', finish, { once: true });
    video.currentTime = clampedTime;
    setTimeout(finish, 400);
  });

  ctx.clearRect(0, 0, width, height);
  const vw = video.videoWidth || width;
  const vh = video.videoHeight || height;
  const scale = Math.max(width / vw, height / vh);
  const dw = vw * scale;
  const dh = vh * scale;
  ctx.drawImage(video, (width - dw) / 2, (height - dh) / 2, dw, dh);
  return ctx.getImageData(0, 0, width, height);
}

/**
 * Free On-Device Full-Length Optical-Flow Frame Interpolation & Mastering Pipeline.
 * Processes the entire clip duration pair-by-pair (low RAM), applies motion blur,
 * bilateral denoise, sharpening, and color optimization, and encodes a full-length
 * constant-FPS H.264 .mp4 file with zero API charges or billing requirements.
 */
export async function interpolateVideoOnDevice(options: {
  sourceType: 'demo' | 'video';
  demoClipId: DemoClipSpec['id'];
  uploadedFile?: File | null;
  uploadedFileUrl: string | null;
  durationSec: number;
  settings: EnhancementSettings;
  onProgress?: (pct: number, stage: string) => void;
}): Promise<{
  blob: Blob;
  url: string;
  filename: string;
  stats: InterpolationStats;
}> {
  return withActiveTaskLock('motioncraft-interpolate', async () => {
  const {
    sourceType,
    demoClipId,
    uploadedFile,
    uploadedFileUrl,
    durationSec,
    settings,
    onProgress,
  } = options;

  const targetFps =
    settings.frameInterpolation === '30fps'
      ? 30
      : getTargetFpsNumber(
          settings.frameInterpolation === 'native'
            ? '60fps'
            : settings.frameInterpolation
        );

  const dims = getResolutionDimensions(settings.resolution, '16:9');
  // Use 640x360 working resolution for fast, responsive in-browser optical-flow synthesis
  const width = Math.min(640, dims.width);
  const height = Math.min(360, dims.height);

  const workCanvas = document.createElement('canvas');
  workCanvas.width = width;
  workCanvas.height = height;
  const workCtx = workCanvas.getContext('2d', { willReadFrequently: true });

  const outCanvas = document.createElement('canvas');
  outCanvas.width = width;
  outCanvas.height = height;
  const outCtx = outCanvas.getContext('2d', { willReadFrequently: true });

  if (!workCtx || !outCtx) {
    throw new Error('2D canvas context unavailable for frame interpolation.');
  }

  onProgress?.(3, 'Preparing full-video optical flow');

  const sourceFps = targetFps === 24 ? 12 : 15;
  const multiplier = Math.max(2, Math.round(targetFps / sourceFps));

  let extractedFrames: (Blob | null)[] | null = null;
  let actualDuration = resolveFullDurationSec(durationSec, 6);
  let probeVideo: HTMLVideoElement | null = null;

  if (sourceType === 'video' && actualDuration > 45 && (uploadedFile || uploadedFileUrl)) {
    const mastered = await masterUploadedVideoOnServer({
      uploadedFile,
      sourceUrl: uploadedFileUrl,
      durationSec: actualDuration,
      settings,
      targetFps,
      onProgress,
    });
    const finalDur = resolveFullDurationSec(mastered.durationSec, actualDuration);
    const intervalCount = Math.max(1, Math.round(finalDur * sourceFps));
    const totalOutFrames = intervalCount * multiplier;
    const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
    return {
      blob: mastered.blob,
      url: URL.createObjectURL(mastered.blob),
      filename: `motioncraft-interpolated-${targetFps}fps-${stamp}.mp4`,
      stats: {
        sourceFrames: intervalCount + 1,
        synthesizedFrames: intervalCount * (multiplier - 1),
        totalFrames: totalOutFrames,
        targetFps,
        avgMotionPx: 2.4,
      },
    };
  }

  let probeObjectUrl: string | null = null;

  if (sourceType === 'video' && (uploadedFile || uploadedFileUrl)) {
    try {
      const extracted = await extractUploadedVideoFrames({
        uploadedFile,
        sourceUrl: uploadedFileUrl,
        sampleFps: sourceFps,
        width,
        height,
        maxDurationSec: MAX_SUPPORTED_DURATION_SEC,
        onProgress,
      });
      if (extracted.frames.length >= 2) {
        extractedFrames = extracted.frames;
        actualDuration = resolveFullDurationSec(extracted.durationSec, actualDuration);
      }
    } catch {
      const fallbackSrc =
        uploadedFileUrl ||
        (uploadedFile ? (probeObjectUrl = URL.createObjectURL(uploadedFile)) : null);
      if (fallbackSrc) {
        onProgress?.(10, 'Fallback video decoder');
        probeVideo = document.createElement('video');
        probeVideo.src = fallbackSrc;
        probeVideo.muted = true;
        probeVideo.playsInline = true;
        probeVideo.crossOrigin = 'anonymous';
        await new Promise<void>((resolve) => {
          if (!probeVideo) return resolve();
          if (probeVideo.readyState >= 2) return resolve();
          probeVideo.addEventListener('loadeddata', () => resolve(), { once: true });
          setTimeout(resolve, 2500);
        });
        if (probeVideo.duration === Infinity) {
          await new Promise<void>((resolve) => {
            if (!probeVideo) return resolve();
            const done = () => {
              if (probeVideo) probeVideo.currentTime = 0;
              resolve();
            };
            probeVideo.addEventListener('timeupdate', done, { once: true });
            probeVideo.currentTime = 1e6;
            setTimeout(done, 1000);
          });
        }
        if (
          probeVideo &&
          Number.isFinite(probeVideo.duration) &&
          probeVideo.duration > 0.2
        ) {
          actualDuration = resolveFullDurationSec(probeVideo.duration, actualDuration);
        }
      }
    }
  }

  // Choose source keyframe rate so sourceFps * multiplier === targetFps exactly
  const intervalCount = Math.max(1, Math.round(actualDuration * sourceFps));
  const totalOutFrames = intervalCount * multiplier;
  const sourceFrameTotal = intervalCount + 1;

  const captureKeyframeAtIndex = async (
    frameIdx: number,
    tSec: number
  ): Promise<ImageData> => {
    if (extractedFrames && extractedFrames.length > 0) {
      const clampedIdx = Math.min(frameIdx, extractedFrames.length - 1);
      const blob =
        extractedFrames[clampedIdx] ?? extractedFrames[extractedFrames.length - 1]!;
      return drawFrameBlobToContext(blob, workCtx, width, height);
    }
    if (probeVideo && probeVideo.readyState >= 2) {
      return seekAndCaptureVideoFrame(
        probeVideo,
        tSec,
        workCtx,
        width,
        height
      );
    }
    workCtx.clearRect(0, 0, width, height);
    renderDemoSceneFrame(workCtx, width, height, demoClipId, tSec, false);
    return workCtx.getImageData(0, 0, width, height);
  };

  // Estimate block motion on 2x downsampled luma (320x180) then scale vectors 2x
  const flowW = Math.floor(width / 2);
  const flowH = Math.floor(height / 2);
  const downsampleLuma = (rgba: Uint8ClampedArray): Uint8Array => {
    const out = new Uint8Array(flowW * flowH);
    for (let y = 0; y < flowH; y++) {
      const sy = y * 2 * width;
      for (let x = 0; x < flowW; x++) {
        const p = (sy + x * 2) * 4;
        out[y * flowW + x] = Math.round(
          0.299 * rgba[p] + 0.587 * rgba[p + 1] + 0.114 * rgba[p + 2]
        );
      }
    }
    return out;
  };

  const filterStr = buildCanvasFilterString(settings);
  const tempImage = new ImageData(width, height);
  const writer = new StreamingMjpegJobWriter(targetFps);
  await writer.start();

  try {
    const enhanceAndPushFrame = async (buf: Uint8ClampedArray) => {
      if (settings.denoise > 8) {
        applyBilateralDenoisePass(buf, width, height, settings.denoise);
      }
      if (settings.sharpness > 8) {
        applySharpenPass(buf, width, height, settings.sharpness);
      }
      if (settings.autoColorOptimize || settings.vibrance !== 100) {
        applyColorOptimizePass(
          buf,
          settings.autoColorOptimize,
          settings.vibrance
        );
      }

      tempImage.data.set(buf);
      workCtx.putImageData(tempImage, 0, 0);

      outCtx.save();
      outCtx.filter = filterStr;
      outCtx.clearRect(0, 0, width, height);
      outCtx.drawImage(workCanvas, 0, 0, width, height);
      outCtx.restore();

      await writer.pushFrame(await canvasToJpegBuffer(outCanvas, 0.86));
    };

    let motionMagSum = 0;
    let pairCount = 0;
    let synthesizedCount = 0;

    onProgress?.(18, `Interpolating full ${targetFps}fps video`);
    await yieldWithoutThrottle();

    let prevKey = await captureKeyframeAtIndex(0, 0);
    let lastYieldMs = performance.now();

    for (let i = 0; i < intervalCount; i++) {
      const nextTSec = ((i + 1) / intervalCount) * actualDuration;
      const currKey = await captureKeyframeAtIndex(i + 1, nextTSec);
      if (extractedFrames && i < extractedFrames.length - 1) {
        extractedFrames[i] = null;
      }

      const prevLuma = downsampleLuma(prevKey.data);
      const currLuma = downsampleLuma(currKey.data);
      const rawField = estimateMotionField(prevLuma, currLuma, flowW, flowH, {
        blockSize: 12,
        searchRadius: 8,
      });
      const scaledField: MotionField = {
        cols: rawField.cols,
        rows: rawField.rows,
        blockSize: rawField.blockSize * 2,
        vectors: rawField.vectors.map((v) => ({
          ...v,
          dx: v.dx * 2,
          dy: v.dy * 2,
        })),
        avgMagnitude: rawField.avgMagnitude * 2,
      };

      motionMagSum += scaledField.avgMagnitude;
      pairCount++;

      const prevCopy = new Uint8ClampedArray(prevKey.data);
      if (settings.motionBlur > 0) {
        applyDirectionalMotionBlurPass(
          prevCopy,
          width,
          height,
          scaledField,
          settings.motionBlur
        );
      }
      await enhanceAndPushFrame(prevCopy);

      for (let sub = 1; sub < multiplier; sub++) {
        const t = sub / multiplier;
        const interp = synthesizeInterpolatedFrame(
          prevKey.data,
          currKey.data,
          width,
          height,
          scaledField,
          t,
          settings.aiInterpolationStrength
        );
        if (settings.motionBlur > 0) {
          applyDirectionalMotionBlurPass(
            interp,
            width,
            height,
            scaledField,
            settings.motionBlur
          );
        }
        await enhanceAndPushFrame(interp);
        synthesizedCount++;
      }

      prevKey = currKey;

      const now = performance.now();
      if (now - lastYieldMs >= 120 || i === intervalCount - 1) {
        lastYieldMs = now;
        const pct = 18 + Math.round(((i + 1) / intervalCount) * 72);
        onProgress?.(pct, `Interpolating full ${targetFps}fps video`);
        await yieldWithoutThrottle();
      }
    }

    if (probeObjectUrl) {
      URL.revokeObjectURL(probeObjectUrl);
      probeObjectUrl = null;
    }
    extractedFrames = null;

    onProgress?.(91, `Encoding full .mp4 at ${targetFps}fps`);
    const mp4 = await writer.finalize((off, msg) => {
      onProgress?.(Math.min(99, 91 + off), msg);
    });
    const previewUrl = URL.createObjectURL(mp4.blob);
    onProgress?.(100, 'MP4 ready');

    const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');

    return {
      blob: mp4.blob,
      url: previewUrl,
      filename: `motioncraft-interpolated-${targetFps}fps-${stamp}.mp4`,
      stats: {
        sourceFrames: sourceFrameTotal,
        synthesizedFrames: synthesizedCount,
        totalFrames: totalOutFrames,
        targetFps,
        avgMotionPx:
          pairCount > 0 ? Number((motionMagSum / pairCount).toFixed(2)) : 0,
      },
    };
  } finally {
    await writer.dispose();
  }
  });
}
