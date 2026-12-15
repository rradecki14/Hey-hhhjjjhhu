import {
  applyBilateralDenoisePass,
  applyColorOptimizePass,
  applyDirectionalMotionBlurPass,
  applySharpenPass,
  buildCanvasFilterString,
  computeDampedOffset,
  computeRetryDelayMs,
  computeTemporalRetention,
  EnhancementSettings,
  getResolutionDimensions,
  getTargetFpsNumber,
  MAX_SUPPORTED_DURATION_SEC,
  resolveFullDurationSec,
} from './videoMath';
import {
  estimateMotionField,
  MotionField,
  synthesizeInterpolatedFrame,
} from './motionInterpolator';
import { DemoClipSpec, renderDemoSceneFrame } from './demoClips';
import {
  sleepUnthrottled,
  withActiveTaskLock,
  yieldWithoutThrottle,
} from './keepAlive';

export interface ExportVideoOptions {
  sourceType: 'demo' | 'video';
  demoClipId: DemoClipSpec['id'];
  videoElement: HTMLVideoElement | null;
  uploadedFile?: File | null;
  uploadedFileUrl?: string | null;
  durationSec: number;
  settings: EnhancementSettings;
  sanitizedSvgOverlay: string | null;
  includeSvgOverlay: boolean;
  targetFpsOverride?: number;
  onProgress?: (pct: number, stage?: string) => void;
}

export async function canvasToJpegBuffer(
  canvas: HTMLCanvasElement,
  quality = 0.86
): Promise<ArrayBuffer> {
  const blob = await new Promise<Blob | null>((resolve) =>
    canvas.toBlob(resolve, 'image/jpeg', quality)
  );
  if (!blob) {
    throw new Error('Failed to capture rendered frame.');
  }
  return blob.arrayBuffer();
}

const UPLOAD_CHUNK_BYTES = 4 * 1024 * 1024;
const DOWNLOAD_SLICE_BYTES = 8 * 1024 * 1024;

async function readErrorMessage(res: Response, fallback: string): Promise<string> {
  try {
    const text = await res.text();
    try {
      const json = JSON.parse(text) as { error?: string };
      if (json?.error) return json.error;
    } catch {
      if (text && !text.trimStart().startsWith('<')) {
        return `${fallback} (${res.status}): ${text.slice(0, 140)}`;
      }
    }
  } catch {
    // ignore read failure
  }
  return `${fallback} (HTTP ${res.status})`;
}

async function fetchWithRetry(
  url: string,
  init?: RequestInit,
  maxRetries = 8
): Promise<Response> {
  let lastError: unknown;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      const res = await fetch(url, init);
      if (
        (res.status === 429 ||
          res.status === 502 ||
          res.status === 503 ||
          res.status === 504) &&
        attempt < maxRetries
      ) {
        const delayMs = computeRetryDelayMs(
          attempt,
          res.headers.get('retry-after')
        );
        await sleepUnthrottled(delayMs);
        continue;
      }
      return res;
    } catch (err) {
      lastError = err;
      if (attempt < maxRetries) {
        const delayMs = computeRetryDelayMs(attempt, null);
        await sleepUnthrottled(delayMs);
        continue;
      }
    }
  }
  throw lastError instanceof Error
    ? lastError
    : new Error('Network request failed after retries.');
}

async function uploadBlobAsJob(
  blob: Blob,
  ext: 'mjpeg' | 'mp4' | 'webm' | 'mov',
  onChunk?: (doneChunks: number, totalChunks: number) => void
): Promise<string> {
  const startRes = await fetchWithRetry('/api/video/job/start', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ext }),
  });
  if (!startRes.ok) {
    throw new Error(await readErrorMessage(startRes, 'Failed to start video job'));
  }
  const { jobId } = (await startRes.json()) as { jobId: string };

  const totalChunks = Math.max(1, Math.ceil(blob.size / UPLOAD_CHUNK_BYTES));
  let chunkIdx = 0;

  for (let offset = 0; offset < blob.size; offset += UPLOAD_CHUNK_BYTES) {
    const slice = blob.slice(offset, offset + UPLOAD_CHUNK_BYTES);
    const bytes = await slice.arrayBuffer();
    const chunkRes = await fetchWithRetry(`/api/video/job/${jobId}/chunk`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: bytes,
    });
    if (!chunkRes.ok) {
      await fetch(`/api/video/job/${jobId}`, { method: 'DELETE' }).catch(() => {});
      throw new Error(await readErrorMessage(chunkRes, 'Failed to upload video chunk'));
    }
    chunkIdx++;
    onChunk?.(chunkIdx, totalChunks);
  }

  return jobId;
}

export async function convertBlobToMp4(
  blob: Blob,
  targetFps: number,
  mode: 'video' | 'mjpeg' = 'video',
  onStage?: (pctOffset: number, stage: string) => void
): Promise<{ blob: Blob; mimeType: string }> {
  const isMjpeg = mode === 'mjpeg' || blob.type.includes('motion-jpeg');
  const ext: 'mjpeg' | 'mp4' | 'webm' = isMjpeg
    ? 'mjpeg'
    : blob.type.includes('mp4')
      ? 'mp4'
      : 'webm';

  // Fast single-request path only for small streams safely below proxy/upload limits
  if (blob.size <= UPLOAD_CHUNK_BYTES) {
    const form = new FormData();
    if (isMjpeg) {
      form.append('video', blob, 'frames.mjpeg');
      form.append('mode', 'mjpeg');
    } else {
      form.append('video', blob, `source.${ext}`);
    }
    form.append('targetFps', String(targetFps));

    const res = await fetch('/api/video/export-mp4', {
      method: 'POST',
      body: form,
    });
    if (res.ok) {
      const mp4Bytes = await res.arrayBuffer();
      return {
        blob: new Blob([mp4Bytes], { type: 'video/mp4' }),
        mimeType: 'video/mp4',
      };
    }
    // If single upload hit a proxy status (e.g. 413), fall through to chunked upload
    if (res.status !== 413) {
      throw new Error(await readErrorMessage(res, 'Failed to finalize MP4 export'));
    }
  }

  // Chunked disk-backed pipeline for any medium or full-length video stream
  const jobId = await uploadBlobAsJob(blob, ext, (done, total) => {
    onStage?.(Math.round((done / total) * 4), `Uploading stream (${done}/${total})`);
  });
  try {
    onStage?.(5, `Finalizing ${targetFps}fps .mp4 master`);
    const finRes = await fetchWithRetry(`/api/video/job/${jobId}/finalize-mp4`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        targetFps,
        mode: isMjpeg ? 'mjpeg' : 'video',
      }),
    });
    if (!finRes.ok) {
      throw new Error(await readErrorMessage(finRes, 'Failed to finalize MP4 export'));
    }
    const { size } = (await finRes.json()) as { size: number };

    onStage?.(7, 'Downloading .mp4 master');
    if (size <= DOWNLOAD_SLICE_BYTES) {
      const dlRes = await fetchWithRetry(`/api/video/job/${jobId}/download`);
      if (!dlRes.ok) {
        throw new Error(await readErrorMessage(dlRes, 'Failed to download MP4 export'));
      }
      const mp4Bytes = await dlRes.arrayBuffer();
      return {
        blob: new Blob([mp4Bytes], { type: 'video/mp4' }),
        mimeType: 'video/mp4',
      };
    }

    const parts: ArrayBuffer[] = [];
    for (let start = 0; start < size; start += DOWNLOAD_SLICE_BYTES) {
      const end = Math.min(size, start + DOWNLOAD_SLICE_BYTES);
      const sliceRes = await fetchWithRetry(
        `/api/video/job/${jobId}/download?start=${start}&end=${end}`
      );
      if (!sliceRes.ok) {
        throw new Error(
          await readErrorMessage(sliceRes, 'Failed to download MP4 export slice')
        );
      }
      parts.push(await sliceRes.arrayBuffer());
    }
    return {
      blob: new Blob(parts, { type: 'video/mp4' }),
      mimeType: 'video/mp4',
    };
  } finally {
    await fetch(`/api/video/job/${jobId}`, { method: 'DELETE' }).catch(() => {});
  }
}

export class StreamingMjpegJobWriter {
  private jobId: string | null = null;
  private pending: ArrayBuffer[] = [];
  private pendingBytes = 0;
  private readonly flushThreshold = 3.5 * 1024 * 1024;
  private readonly fps: number;

  constructor(fps: number) {
    this.fps = fps;
  }

  async start(): Promise<void> {
    if (this.jobId) return;
    const startRes = await fetchWithRetry('/api/video/job/start', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ext: 'mjpeg' }),
    });
    if (!startRes.ok) {
      throw new Error(await readErrorMessage(startRes, 'Failed to start video job'));
    }
    const { jobId } = (await startRes.json()) as { jobId: string };
    this.jobId = jobId;
  }

  private async flushChunk(): Promise<void> {
    if (!this.jobId || this.pendingBytes === 0) return;
    const chunkBlob = new Blob(this.pending, { type: 'application/octet-stream' });
    this.pending = [];
    this.pendingBytes = 0;
    const bytes = await chunkBlob.arrayBuffer();
    const chunkRes = await fetchWithRetry(`/api/video/job/${this.jobId}/chunk`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: bytes,
    });
    if (!chunkRes.ok) {
      throw new Error(await readErrorMessage(chunkRes, 'Failed to upload video chunk'));
    }
  }

  async pushFrame(frameJpeg: ArrayBuffer): Promise<void> {
    if (!this.jobId) await this.start();
    this.pending.push(frameJpeg);
    this.pendingBytes += frameJpeg.byteLength;
    if (this.pendingBytes >= this.flushThreshold) {
      await this.flushChunk();
    }
  }

  async finalize(
    onStage?: (pctOffset: number, stage: string) => void
  ): Promise<{ blob: Blob; mimeType: string }> {
    if (!this.jobId) {
      throw new Error('No video frames were rendered.');
    }
    await this.flushChunk();
    onStage?.(3, `Finalizing ${this.fps}fps .mp4 master`);
    const finRes = await fetchWithRetry(`/api/video/job/${this.jobId}/finalize-mp4`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ targetFps: this.fps, mode: 'mjpeg' }),
    });
    if (!finRes.ok) {
      throw new Error(await readErrorMessage(finRes, 'Failed to finalize MP4 export'));
    }
    const { size } = (await finRes.json()) as { size: number };

    onStage?.(7, 'Downloading .mp4 master');
    if (size <= DOWNLOAD_SLICE_BYTES) {
      const dlRes = await fetchWithRetry(`/api/video/job/${this.jobId}/download`);
      if (!dlRes.ok) {
        throw new Error(await readErrorMessage(dlRes, 'Failed to download MP4 export'));
      }
      const mp4Bytes = await dlRes.arrayBuffer();
      return {
        blob: new Blob([mp4Bytes], { type: 'video/mp4' }),
        mimeType: 'video/mp4',
      };
    }

    const parts: ArrayBuffer[] = [];
    for (let start = 0; start < size; start += DOWNLOAD_SLICE_BYTES) {
      const end = Math.min(size, start + DOWNLOAD_SLICE_BYTES);
      const sliceRes = await fetchWithRetry(
        `/api/video/job/${this.jobId}/download?start=${start}&end=${end}`
      );
      if (!sliceRes.ok) {
        throw new Error(
          await readErrorMessage(sliceRes, 'Failed to download MP4 export slice')
        );
      }
      parts.push(await sliceRes.arrayBuffer());
    }
    return {
      blob: new Blob(parts, { type: 'video/mp4' }),
      mimeType: 'video/mp4',
    };
  }

  async dispose(): Promise<void> {
    this.pending = [];
    this.pendingBytes = 0;
    if (this.jobId) {
      const id = this.jobId;
      this.jobId = null;
      await fetch(`/api/video/job/${id}`, { method: 'DELETE' }).catch(() => {});
    }
  }
}

export async function extractUploadedVideoFrames(options: {
  uploadedFile?: File | null;
  sourceUrl?: string | null;
  sampleFps: number;
  width: number;
  height: number;
  maxDurationSec?: number;
  onProgress?: (pct: number, stage: string) => void;
}): Promise<{ durationSec: number; frames: Blob[] }> {
  options.onProgress?.(4, 'Reading source video');
  let sourceBlob: Blob | null = options.uploadedFile ?? null;
  if (!sourceBlob && options.sourceUrl) {
    const resp = await fetch(options.sourceUrl);
    if (!resp.ok) {
      throw new Error('Could not read uploaded video stream.');
    }
    sourceBlob = await resp.blob();
  }
  if (!sourceBlob || sourceBlob.size === 0) {
    throw new Error('Uploaded video source is empty.');
  }

  const lowerName = options.uploadedFile?.name?.toLowerCase() ?? '';
  const ext: 'mp4' | 'mov' | 'webm' =
    sourceBlob.type.includes('mp4') || lowerName.endsWith('.mp4')
      ? 'mp4'
      : sourceBlob.type.includes('quicktime') || lowerName.endsWith('.mov')
        ? 'mov'
        : 'webm';

  // Always use the disk-backed chunked extractor + batched reader so even long
  // compressed videos (<4MB input, >32MB decoded keyframes) never exceed proxy limits.
  const jobId = await uploadBlobAsJob(sourceBlob, ext, (done, total) => {
    const pct = 4 + Math.round((done / total) * 6);
    options.onProgress?.(pct, `Uploading video (${done}/${total})`);
  });
  try {
    options.onProgress?.(11, 'Extracting source keyframes');
    const extRes = await fetchWithRetry(`/api/video/job/${jobId}/extract-frames`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        sampleFps: options.sampleFps,
        width: options.width,
        height: options.height,
        maxDurationSec: options.maxDurationSec ?? MAX_SUPPORTED_DURATION_SEC,
      }),
    });
    if (!extRes.ok) {
      throw new Error(await readErrorMessage(extRes, 'Sequential frame extraction failed'));
    }
    const { durationSec, frameCount } = (await extRes.json()) as {
      durationSec: number;
      frameCount: number;
    };

    const frames: Blob[] = [];
    const batchSize = 80;
    for (let start = 0; start < frameCount; start += batchSize) {
      const batchRes = await fetchWithRetry(
        `/api/video/job/${jobId}/frames?start=${start}&count=${batchSize}`
      );
      if (!batchRes.ok) {
        throw new Error(await readErrorMessage(batchRes, 'Failed to fetch extracted keyframes'));
      }
      const buf = await batchRes.arrayBuffer();
      const view = new DataView(buf);
      const count = view.getUint32(0, true);
      const bytes = new Uint8Array(buf);
      let offset = 4;
      for (let i = 0; i < count && offset + 4 <= bytes.length; i++) {
        const len = view.getUint32(offset, true);
        offset += 4;
        if (offset + len > bytes.length) break;
        frames.push(
          new Blob([bytes.subarray(offset, offset + len)], { type: 'image/jpeg' })
        );
        offset += len;
      }
      const pct = 12 + Math.round((Math.min(frameCount, start + batchSize) / Math.max(1, frameCount)) * 5);
      options.onProgress?.(pct, `Loading keyframes (${frames.length}/${frameCount})`);
    }
    return { durationSec, frames };
  } finally {
    await fetch(`/api/video/job/${jobId}`, { method: 'DELETE' }).catch(() => {});
  }
}

export async function drawFrameBlobToContext(
  blob: Blob,
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number
): Promise<ImageData> {
  const bitmap = await createImageBitmap(blob);
  try {
    ctx.clearRect(0, 0, width, height);
    ctx.drawImage(bitmap, 0, 0, width, height);
  } finally {
    bitmap.close();
  }
  return ctx.getImageData(0, 0, width, height);
}

function loadSvgAsImage(svgXml: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    try {
      const blob = new Blob([svgXml], { type: 'image/svg+xml;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const img = new Image();
      img.onload = () => {
        URL.revokeObjectURL(url);
        resolve(img);
      };
      img.onerror = () => {
        URL.revokeObjectURL(url);
        resolve(null);
      };
      img.src = url;
    } catch {
      resolve(null);
    }
  });
}

function downsampleLuma2x(
  rgba: Uint8ClampedArray,
  width: number,
  height: number
): { luma: Uint8Array; flowW: number; flowH: number } {
  const flowW = Math.max(1, Math.floor(width / 2));
  const flowH = Math.max(1, Math.floor(height / 2));
  const luma = new Uint8Array(flowW * flowH);
  for (let y = 0; y < flowH; y++) {
    const sy = y * 2 * width;
    for (let x = 0; x < flowW; x++) {
      const p = (sy + x * 2) * 4;
      luma[y * flowW + x] = Math.round(
        0.299 * rgba[p] + 0.587 * rgba[p + 1] + 0.114 * rgba[p + 2]
      );
    }
  }
  return { luma, flowW, flowH };
}

function estimateScaledMotion(
  prevRgba: Uint8ClampedArray,
  currRgba: Uint8ClampedArray,
  width: number,
  height: number
): MotionField {
  const prev = downsampleLuma2x(prevRgba, width, height);
  const curr = downsampleLuma2x(currRgba, width, height);
  const raw = estimateMotionField(prev.luma, curr.luma, prev.flowW, prev.flowH, {
    blockSize: 12,
    searchRadius: 8,
  });
  return {
    cols: raw.cols,
    rows: raw.rows,
    blockSize: raw.blockSize * 2,
    vectors: raw.vectors.map((v) => ({
      ...v,
      dx: v.dx * 2,
      dy: v.dy * 2,
    })),
    avgMagnitude: raw.avgMagnitude * 2,
  };
}

async function resolveVideoDuration(
  video: HTMLVideoElement,
  fallbackSec: number
): Promise<number> {
  if (video.readyState < 1) {
    await new Promise<void>((resolve) => {
      const done = () => resolve();
      video.addEventListener('loadedmetadata', done, { once: true });
      setTimeout(done, 2000);
    });
  }
  if (video.duration === Infinity) {
    await new Promise<void>((resolve) => {
      const done = () => {
        video.currentTime = 0;
        resolve();
      };
      video.addEventListener('timeupdate', done, { once: true });
      video.currentTime = 1e6;
      setTimeout(done, 1000);
    });
  }
  return resolveFullDurationSec(video.duration, fallbackSec);
}

async function seekVideoToTime(
  video: HTMLVideoElement,
  timeSec: number
): Promise<void> {
  const maxTime =
    Number.isFinite(video.duration) && video.duration > 0.05
      ? video.duration - 0.015
      : timeSec;
  const clamped = Math.max(0, Math.min(maxTime, timeSec));
  if (Math.abs(video.currentTime - clamped) < 0.008) {
    return;
  }
  await new Promise<void>((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      video.removeEventListener('seeked', finish);
      resolve();
    };
    video.addEventListener('seeked', finish, { once: true });
    video.currentTime = clamped;
    setTimeout(finish, 400);
  });
}

export async function masterUploadedVideoOnServer(options: {
  uploadedFile?: File | null;
  sourceUrl?: string | null;
  durationSec: number;
  settings: EnhancementSettings;
  targetFps: number;
  sanitizedSvgOverlay?: string | null;
  includeSvgOverlay?: boolean;
  onProgress?: (pct: number, stage: string) => void;
}): Promise<{ blob: Blob; mimeType: string; durationSec: number }> {
  return withActiveTaskLock('motioncraft-master', async () => {
  const {
    uploadedFile,
    sourceUrl,
    durationSec,
    settings,
    targetFps,
    sanitizedSvgOverlay,
    includeSvgOverlay,
    onProgress,
  } = options;

  onProgress?.(2, 'Reading source video');
  let sourceBlob: Blob | null = uploadedFile ?? null;
  if (!sourceBlob && sourceUrl) {
    const resp = await fetch(sourceUrl);
    if (!resp.ok) {
      throw new Error('Could not read uploaded video stream.');
    }
    sourceBlob = await resp.blob();
  }
  if (!sourceBlob || sourceBlob.size === 0) {
    throw new Error('Uploaded video source is empty.');
  }

  const lowerName = uploadedFile?.name?.toLowerCase() ?? '';
  const ext: 'mp4' | 'mov' | 'webm' =
    sourceBlob.type.includes('mp4') || lowerName.endsWith('.mp4')
      ? 'mp4'
      : sourceBlob.type.includes('quicktime') || lowerName.endsWith('.mov')
        ? 'mov'
        : 'webm';

  const jobId = await uploadBlobAsJob(sourceBlob, ext, (done, total) => {
    const pct = 3 + Math.round((done / total) * 8);
    onProgress?.(pct, `Uploading video (${done}/${total})`);
  });

  try {
    if (includeSvgOverlay && sanitizedSvgOverlay) {
      const overlayImg = await loadSvgAsImage(sanitizedSvgOverlay);
      if (overlayImg) {
        const dims = getResolutionDimensions(settings.resolution, '16:9');
        const ovCanvas = document.createElement('canvas');
        ovCanvas.width = dims.width;
        ovCanvas.height = dims.height;
        const ovCtx = ovCanvas.getContext('2d');
        if (ovCtx) {
          ovCtx.clearRect(0, 0, dims.width, dims.height);
          ovCtx.drawImage(overlayImg, 0, 0, dims.width, dims.height);
          const pngBlob = await new Promise<Blob | null>((resolve) =>
            ovCanvas.toBlob(resolve, 'image/png')
          );
          if (pngBlob) {
            const ovRes = await fetchWithRetry(`/api/video/job/${jobId}/overlay`, {
              method: 'POST',
              headers: { 'Content-Type': 'image/png' },
              body: await pngBlob.arrayBuffer(),
            });
            if (!ovRes.ok) {
              throw new Error(await readErrorMessage(ovRes, 'Failed to attach overlay'));
            }
          }
        }
      }
    }

    onProgress?.(12, `Starting full ${settings.resolution.toUpperCase()} ${targetFps}fps master`);
    const startMasterRes = await fetchWithRetry(`/api/video/job/${jobId}/master-mp4`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        targetFps,
        settings,
        fallbackDurationSec: durationSec,
      }),
    });
    if (!startMasterRes.ok) {
      throw new Error(await readErrorMessage(startMasterRes, 'Failed to start MP4 mastering'));
    }

    let size = 0;
    let finalDuration = durationSec;
    let lastServerPct = 0;

    while (true) {
      const statusRes = await fetchWithRetry(
        `/api/video/job/${jobId}/status?since=${lastServerPct}&waitMs=15000`,
        undefined,
        12
      );
      if (!statusRes.ok) {
        throw new Error(await readErrorMessage(statusRes, 'Lost mastering job status'));
      }
      const st = (await statusRes.json()) as {
        status: 'processing' | 'done' | 'error';
        progressPct: number;
        stage: string;
        size?: number;
        durationSec?: number;
        error?: string;
      };
      if (st.status === 'error') {
        throw new Error(st.error || 'FFmpeg mastering failed.');
      }
      if (st.status === 'done') {
        size = st.size ?? 0;
        finalDuration = resolveFullDurationSec(st.durationSec, durationSec);
        break;
      }
      lastServerPct = Math.max(lastServerPct, st.progressPct ?? 0);
      const mappedPct = Math.min(94, Math.max(12, Math.round(12 + (st.progressPct / 100) * 82)));
      onProgress?.(mappedPct, st.stage || `Mastering full ${targetFps}fps MP4`);
      await sleepUnthrottled(1500);
    }

    onProgress?.(95, 'Downloading .mp4 master');
    if (size <= DOWNLOAD_SLICE_BYTES) {
      const dlRes = await fetchWithRetry(`/api/video/job/${jobId}/download`);
      if (!dlRes.ok) {
        throw new Error(await readErrorMessage(dlRes, 'Failed to download MP4 master'));
      }
      const mp4Bytes = await dlRes.arrayBuffer();
      onProgress?.(100, 'MP4 ready');
      return {
        blob: new Blob([mp4Bytes], { type: 'video/mp4' }),
        mimeType: 'video/mp4',
        durationSec: finalDuration,
      };
    }

    const parts: ArrayBuffer[] = [];
    const totalSlices = Math.max(1, Math.ceil(size / DOWNLOAD_SLICE_BYTES));
    let sliceIdx = 0;
    for (let start = 0; start < size; start += DOWNLOAD_SLICE_BYTES) {
      const end = Math.min(size, start + DOWNLOAD_SLICE_BYTES);
      const sliceRes = await fetchWithRetry(
        `/api/video/job/${jobId}/download?start=${start}&end=${end}`
      );
      if (!sliceRes.ok) {
        throw new Error(
          await readErrorMessage(sliceRes, 'Failed to download MP4 master slice')
        );
      }
      parts.push(await sliceRes.arrayBuffer());
      sliceIdx++;
      onProgress?.(
        95 + Math.round((sliceIdx / totalSlices) * 4),
        `Downloading .mp4 master (${sliceIdx}/${totalSlices})`
      );
    }

    onProgress?.(100, 'MP4 ready');
    return {
      blob: new Blob(parts, { type: 'video/mp4' }),
      mimeType: 'video/mp4',
      durationSec: finalDuration,
    };
  } finally {
    await fetch(`/api/video/job/${jobId}`, { method: 'DELETE' }).catch(() => {});
  }
  });
}

/**
 * Deterministic full-length video mastering exporter.
 * Renders every frame from 0 to full duration at exact target FPS, applies
 * optical-flow smoothing, directional shutter motion blur, stabilization,
 * bilateral denoising, sharpening, color optimization, and SVG overlay, then
 * encodes a constant-FPS H.264 .mp4 file completely free of charge.
 */
export async function exportEnhancedVideo(
  options: ExportVideoOptions
): Promise<{ blob: Blob; filename: string; mimeType: string }> {
  return withActiveTaskLock('motioncraft-export', async () => {
  const {
    sourceType,
    demoClipId,
    videoElement,
    uploadedFile,
    uploadedFileUrl,
    durationSec,
    settings,
    sanitizedSvgOverlay,
    includeSvgOverlay,
    targetFpsOverride,
    onProgress,
  } = options;

  const fps = targetFpsOverride ?? getTargetFpsNumber(settings.frameInterpolation);

  if (sourceType === 'video') {
    const sourceUrl =
      uploadedFileUrl || videoElement?.currentSrc || videoElement?.src || null;
    if (uploadedFile || sourceUrl) {
      if (videoElement) videoElement.pause();
      const mastered = await masterUploadedVideoOnServer({
        uploadedFile,
        sourceUrl,
        durationSec: resolveFullDurationSec(durationSec, 6),
        settings,
        targetFps: fps,
        sanitizedSvgOverlay,
        includeSvgOverlay,
        onProgress,
      });
      const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
      return {
        blob: mastered.blob,
        filename: `motioncraft-${settings.resolution}-${fps}fps-${stamp}.mp4`,
        mimeType: mastered.mimeType,
      };
    }
  }

  const targetDims = getResolutionDimensions(settings.resolution, '16:9');
  // Cap live canvas demo mastering resolution to 854x480 for responsive in-browser rendering
  const width = Math.min(854, targetDims.width);
  const height = Math.min(480, targetDims.height);

  const outputCanvas = document.createElement('canvas');
  outputCanvas.width = width;
  outputCanvas.height = height;
  const outCtx = outputCanvas.getContext('2d', { willReadFrequently: true });

  const workCanvas = document.createElement('canvas');
  workCanvas.width = width;
  workCanvas.height = height;
  const workCtx = workCanvas.getContext('2d', { willReadFrequently: true });

  const prevCanvas = document.createElement('canvas');
  prevCanvas.width = width;
  prevCanvas.height = height;
  const prevCtx = prevCanvas.getContext('2d');

  if (!outCtx || !workCtx || !prevCtx) {
    throw new Error('Browser canvas 2D context is unavailable for export.');
  }

  onProgress?.(2, 'Preparing full-video pipeline');

  const overlayImage =
    includeSvgOverlay && sanitizedSvgOverlay
      ? await loadSvgAsImage(sanitizedSvgOverlay)
      : null;

  // For fallback video element exported at >30fps, sample source frames at 15fps and synthesize subframes
  const videoSampleFps = fps > 30 ? 15 : fps;
  let actualDuration = resolveFullDurationSec(durationSec, 6);
  if (sourceType === 'video' && videoElement) {
    actualDuration = await resolveVideoDuration(videoElement, actualDuration);
  }

  const totalFrames = Math.max(2, Math.round(actualDuration * fps));
  const effectiveSmoothing = Math.max(
    settings.temporalSmoothing,
    Math.round(settings.aiInterpolationStrength * 0.85)
  );
  const retention = computeTemporalRetention(
    effectiveSmoothing,
    settings.frameInterpolation
  );
  const filterString = buildCanvasFilterString(settings);
  const useOpticalFlow =
    settings.frameInterpolation !== 'native' &&
    settings.aiInterpolationStrength >= 20;

  let smoothedX = 0;
  let smoothedY = 0;
  let hasPrev = false;
  let prevRawData: Uint8ClampedArray | null = null;

  const videoSubMultiplier =
    sourceType === 'video' ? Math.max(1, Math.round(fps / videoSampleFps)) : 1;
  let prevVideoKeyData: Uint8ClampedArray | null = null;
  let nextVideoKeyData: Uint8ClampedArray | null = null;
  let cachedVideoFlow: MotionField | null = null;
  let lastVideoSampleIdx = -1;

  const writer = new StreamingMjpegJobWriter(fps);
  await writer.start();

  try {
  let lastYieldMs = performance.now();

  for (let i = 0; i < totalFrames; i++) {
    const tSec = i / fps;
    let rawJitterX = 0;
    let rawJitterY = 0;
    let frameMotionField: MotionField | null = null;
    let imgData: ImageData;

    if (sourceType === 'video' && videoElement && videoElement.readyState >= 1) {
      if (videoSubMultiplier > 1) {
        const sampleIdx = Math.floor(i / videoSubMultiplier);
        const subIdx = i % videoSubMultiplier;

        if (sampleIdx !== lastVideoSampleIdx) {
          if (sampleIdx === 0 || !nextVideoKeyData) {
            await seekVideoToTime(videoElement, sampleIdx / videoSampleFps);
            workCtx.clearRect(0, 0, width, height);
            const vw = videoElement.videoWidth || width;
            const vh = videoElement.videoHeight || height;
            const scale = Math.max(width / vw, height / vh);
            workCtx.drawImage(
              videoElement,
              (width - vw * scale) / 2,
              (height - vh * scale) / 2,
              vw * scale,
              vh * scale
            );
            prevVideoKeyData = new Uint8ClampedArray(
              workCtx.getImageData(0, 0, width, height).data
            );
          } else {
            prevVideoKeyData = nextVideoKeyData;
          }

          const nextTime = Math.min(
            actualDuration,
            (sampleIdx + 1) / videoSampleFps
          );
          await seekVideoToTime(videoElement, nextTime);
          workCtx.clearRect(0, 0, width, height);
          const vw = videoElement.videoWidth || width;
          const vh = videoElement.videoHeight || height;
          const scale = Math.max(width / vw, height / vh);
          workCtx.drawImage(
            videoElement,
            (width - vw * scale) / 2,
            (height - vh * scale) / 2,
            vw * scale,
            vh * scale
          );
          nextVideoKeyData = new Uint8ClampedArray(
            workCtx.getImageData(0, 0, width, height).data
          );

          cachedVideoFlow = estimateScaledMotion(
            prevVideoKeyData,
            nextVideoKeyData,
            width,
            height
          );
          lastVideoSampleIdx = sampleIdx;
        }

        imgData = workCtx.createImageData(width, height);
        frameMotionField = cachedVideoFlow;
        if (subIdx === 0 || !prevVideoKeyData || !nextVideoKeyData || !cachedVideoFlow) {
          if (prevVideoKeyData) imgData.data.set(prevVideoKeyData);
        } else {
          const synth = synthesizeInterpolatedFrame(
            prevVideoKeyData,
            nextVideoKeyData,
            width,
            height,
            cachedVideoFlow,
            subIdx / videoSubMultiplier,
            settings.aiInterpolationStrength
          );
          imgData.data.set(synth);
        }
      } else {
        await seekVideoToTime(videoElement, tSec);
        workCtx.clearRect(0, 0, width, height);
        const vw = videoElement.videoWidth || width;
        const vh = videoElement.videoHeight || height;
        const scale = Math.max(width / vw, height / vh);
        workCtx.drawImage(
          videoElement,
          (width - vw * scale) / 2,
          (height - vh * scale) / 2,
          vw * scale,
          vh * scale
        );
        imgData = workCtx.getImageData(0, 0, width, height);
      }
    } else {
      workCtx.clearRect(0, 0, width, height);
      const j = renderDemoSceneFrame(
        workCtx,
        width,
        height,
        demoClipId,
        tSec,
        false
      );
      rawJitterX = j.jitterX;
      rawJitterY = j.jitterY;
      imgData = workCtx.getImageData(0, 0, width, height);
    }

    // Directional shutter motion blur along optical-flow vectors when enabled
    if (settings.motionBlur > 0) {
      if (!frameMotionField && prevRawData) {
        frameMotionField = estimateScaledMotion(
          prevRawData,
          imgData.data,
          width,
          height
        );
      }
      prevRawData = new Uint8ClampedArray(imgData.data);
      if (frameMotionField) {
        applyDirectionalMotionBlurPass(
          imgData.data,
          width,
          height,
          frameMotionField,
          settings.motionBlur
        );
      }
    } else if (useOpticalFlow && sourceType === 'video' && videoSubMultiplier === 1 && prevRawData) {
      prevRawData = new Uint8ClampedArray(imgData.data);
    }

    // Pixel-level pre-download enhancement passes
    if (
      settings.denoise > 8 ||
      settings.sharpness > 8 ||
      settings.autoColorOptimize ||
      settings.vibrance !== 100
    ) {
      if (settings.denoise > 8) {
        applyBilateralDenoisePass(imgData.data, width, height, settings.denoise);
      }
      if (settings.sharpness > 8) {
        applySharpenPass(imgData.data, width, height, settings.sharpness);
      }
      if (settings.autoColorOptimize || settings.vibrance !== 100) {
        applyColorOptimizePass(
          imgData.data,
          settings.autoColorOptimize,
          settings.vibrance
        );
      }
    }
    workCtx.putImageData(imgData, 0, 0);

    const damped = computeDampedOffset(
      rawJitterX,
      rawJitterY,
      smoothedX,
      smoothedY,
      settings.stabilization
    );
    smoothedX = damped.x;
    smoothedY = damped.y;

    outCtx.save();
    outCtx.filter = filterString;
    outCtx.clearRect(0, 0, width, height);

    if (hasPrev && retention > 0.02) {
      outCtx.globalAlpha = retention;
      outCtx.drawImage(prevCanvas, 0, 0);
      outCtx.globalAlpha = 1 - retention * 0.45;
    }

    outCtx.translate(width / 2, height / 2);
    outCtx.scale(damped.zoomScale, damped.zoomScale);
    outCtx.translate(-width / 2, -height / 2);
    outCtx.drawImage(workCanvas, 0, 0);
    outCtx.restore();

    prevCtx.clearRect(0, 0, width, height);
    prevCtx.drawImage(outputCanvas, 0, 0);
    hasPrev = true;

    if (overlayImage) {
      outCtx.drawImage(overlayImage, 0, 0, width, height);
    }

    await writer.pushFrame(await canvasToJpegBuffer(outputCanvas, 0.86));

    const now = performance.now();
    if (now - lastYieldMs >= 120 || i === totalFrames - 1) {
      lastYieldMs = now;
      const pct = Math.min(90, Math.max(18, 18 + Math.round(((i + 1) / totalFrames) * 72)));
      const stageLabel =
        pct < 40
          ? 'Optical-flow & denoise pass'
          : pct < 70
            ? 'Sharpening & optimizing colors'
            : `Rendering full ${fps}fps frames`;
      onProgress?.(pct, stageLabel);
      await yieldWithoutThrottle();
    }
  }

  onProgress?.(91, `Encoding full .mp4 at ${fps}fps`);
  const mp4Result = await writer.finalize((off, msg) => {
    onProgress?.(Math.min(99, 91 + off), msg);
  });
  onProgress?.(100, 'MP4 ready');

  const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
  return {
    blob: mp4Result.blob,
    filename: `motioncraft-${settings.resolution}-${fps}fps-${stamp}.mp4`,
    mimeType: mp4Result.mimeType,
  };
  } finally {
    await writer.dispose();
  }
  });
}

export function triggerBlobDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
