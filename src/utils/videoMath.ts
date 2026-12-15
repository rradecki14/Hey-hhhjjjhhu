export type TargetFpsMode = 'native' | '30fps' | '60fps' | '120fps';
export type TargetResolution = '720p' | '1080p' | '4k';
export type PresetId =
  | 'cinematic_smooth'
  | 'sports_60fps'
  | 'lowlight_restore'
  | 'crisp_4k_upscale';

export interface EnhancementSettings {
  temporalSmoothing: number; // 0..100
  stabilization: number; // 0..100
  frameInterpolation: TargetFpsMode;
  sharpness: number; // 0..100
  denoise: number; // 0..100
  contrast: number; // 70..140 (100 = neutral)
  vibrance: number; // 60..150 (100 = neutral)
  exposure: number; // -30..30 (0 = neutral)
  autoColorOptimize: boolean;
  aiInterpolationStrength: number; // 0..100
  motionBlur: number; // 0..100
  resolution: TargetResolution;
}

export interface EnhancementPreset {
  id: PresetId;
  name: string;
  summary: string;
  settings: EnhancementSettings;
}

export const DEFAULT_ENHANCEMENT_SETTINGS: EnhancementSettings = {
  temporalSmoothing: 64,
  stabilization: 55,
  frameInterpolation: '60fps',
  sharpness: 38,
  denoise: 25,
  contrast: 108,
  vibrance: 112,
  exposure: 4,
  autoColorOptimize: true,
  aiInterpolationStrength: 80,
  motionBlur: 0,
  resolution: '1080p',
};

export const ENHANCEMENT_PRESETS: EnhancementPreset[] = [
  {
    id: 'cinematic_smooth',
    name: 'Cinematic Smooth 60fps',
    summary: 'Silky optical frame blend and gentle stabilization.',
    settings: {
      temporalSmoothing: 72,
      stabilization: 65,
      frameInterpolation: '60fps',
      sharpness: 34,
      denoise: 22,
      contrast: 110,
      vibrance: 112,
      exposure: 3,
      autoColorOptimize: true,
      aiInterpolationStrength: 85,
      motionBlur: 25,
      resolution: '1080p',
    },
  },
  {
    id: 'sports_60fps',
    name: 'Action Motion Flow',
    summary: 'Crisp 60fps edge lock and high stabilization.',
    settings: {
      temporalSmoothing: 46,
      stabilization: 78,
      frameInterpolation: '60fps',
      sharpness: 58,
      denoise: 15,
      contrast: 112,
      vibrance: 118,
      exposure: 6,
      autoColorOptimize: true,
      aiInterpolationStrength: 90,
      motionBlur: 0,
      resolution: '1080p',
    },
  },
  {
    id: 'lowlight_restore',
    name: 'Low-Light Denoise & Lift',
    summary: 'Temporal grain reduction and shadow lift.',
    settings: {
      temporalSmoothing: 80,
      stabilization: 50,
      frameInterpolation: '60fps',
      sharpness: 30,
      denoise: 74,
      contrast: 104,
      vibrance: 108,
      exposure: 14,
      autoColorOptimize: true,
      aiInterpolationStrength: 75,
      motionBlur: 0,
      resolution: '1080p',
    },
  },
  {
    id: 'crisp_4k_upscale',
    name: 'Master 4K Clarity',
    summary: 'High detail sharpness and 4K export grade.',
    settings: {
      temporalSmoothing: 58,
      stabilization: 60,
      frameInterpolation: '60fps',
      sharpness: 72,
      denoise: 32,
      contrast: 114,
      vibrance: 115,
      exposure: 4,
      autoColorOptimize: true,
      aiInterpolationStrength: 85,
      motionBlur: 0,
      resolution: '4k',
    },
  },
];

export const MAX_SUPPORTED_DURATION_SEC = 7200;

export function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
}

export function resolveFullDurationSec(
  probedSec: number | null | undefined,
  fallbackSec = 6
): number {
  if (
    typeof probedSec === 'number' &&
    Number.isFinite(probedSec) &&
    probedSec > 0.1
  ) {
    return Math.min(MAX_SUPPORTED_DURATION_SEC, probedSec);
  }
  if (Number.isFinite(fallbackSec) && fallbackSec > 0.1) {
    return Math.min(MAX_SUPPORTED_DURATION_SEC, Math.max(1, fallbackSec));
  }
  return 6;
}

export function normalizeSettings(
  partial: Partial<EnhancementSettings>
): EnhancementSettings {
  const base = DEFAULT_ENHANCEMENT_SETTINGS;
  const fps: TargetFpsMode =
    partial.frameInterpolation === 'native' ||
    partial.frameInterpolation === '30fps' ||
    partial.frameInterpolation === '60fps' ||
    partial.frameInterpolation === '120fps'
      ? partial.frameInterpolation
      : base.frameInterpolation;

  const res: TargetResolution =
    partial.resolution === '720p' ||
    partial.resolution === '1080p' ||
    partial.resolution === '4k'
      ? partial.resolution
      : base.resolution;

  return {
    temporalSmoothing: Math.round(
      clamp(partial.temporalSmoothing ?? base.temporalSmoothing, 0, 100)
    ),
    stabilization: Math.round(
      clamp(partial.stabilization ?? base.stabilization, 0, 100)
    ),
    frameInterpolation: fps,
    sharpness: Math.round(clamp(partial.sharpness ?? base.sharpness, 0, 100)),
    denoise: Math.round(clamp(partial.denoise ?? base.denoise, 0, 100)),
    contrast: Math.round(clamp(partial.contrast ?? base.contrast, 70, 140)),
    vibrance: Math.round(clamp(partial.vibrance ?? base.vibrance, 60, 150)),
    exposure: Math.round(clamp(partial.exposure ?? base.exposure, -30, 30)),
    autoColorOptimize:
      typeof partial.autoColorOptimize === 'boolean'
        ? partial.autoColorOptimize
        : base.autoColorOptimize,
    aiInterpolationStrength: Math.round(
      clamp(
        partial.aiInterpolationStrength ?? base.aiInterpolationStrength,
        0,
        100
      )
    ),
    motionBlur: Math.round(clamp(partial.motionBlur ?? base.motionBlur, 0, 100)),
    resolution: res,
  };
}

/**
 * Low-pass damped stabilizer that suppresses high-frequency camera shake
 * and returns a minimal overscan scale factor to prevent edge clipping.
 */
export function computeDampedOffset(
  rawX: number,
  rawY: number,
  prevSmoothedX: number,
  prevSmoothedY: number,
  stabilizationStrength: number
): { x: number; y: number; zoomScale: number } {
  const s = clamp(stabilizationStrength, 0, 100) / 100;
  // Higher stabilization = lower alpha (stronger smoothing / inertia)
  const alpha = 1 - s * 0.86;
  const x = prevSmoothedX + (rawX - prevSmoothedX) * alpha;
  const y = prevSmoothedY + (rawY - prevSmoothedY) * alpha;
  const zoomScale = Number((1 + s * 0.08).toFixed(4));
  return { x, y, zoomScale };
}

/**
 * Computes temporal frame blend weight for smooth motion interpolation.
 * Returns alpha in [0, 0.72] representing how much of the current frame is
 * blended over the trailing motion buffer (1 = no smoothing, lower = smoother trails).
 */
export function computeTemporalRetention(
  temporalSmoothing: number,
  frameInterpolation: TargetFpsMode
): number {
  const s = clamp(temporalSmoothing, 0, 100) / 100;
  const fpsBoost =
    frameInterpolation === '120fps'
      ? 1.08
      : frameInterpolation === '60fps'
        ? 1
        : frameInterpolation === '30fps'
          ? 0.78
          : 0.45;
  return Number(clamp(s * 0.65 * fpsBoost, 0, 0.72).toFixed(3));
}

export function getTargetFpsNumber(mode: TargetFpsMode): number {
  if (mode === '120fps') return 120;
  if (mode === '60fps') return 60;
  if (mode === '30fps') return 30;
  return 24;
}

export function buildCanvasFilterString(settings: EnhancementSettings): string {
  const brightness = 100 + clamp(settings.exposure, -30, 30);
  const contrast = clamp(settings.contrast, 70, 140);
  const saturate = clamp(settings.vibrance, 60, 150);
  // Subtle micro-blur when high denoise is selected, compensated by unsharp kernel
  const denoiseBlur =
    settings.denoise > 45 ? ((settings.denoise - 45) / 55) * 0.45 : 0;

  const parts = [
    `brightness(${brightness}%)`,
    `contrast(${contrast}%)`,
    `saturate(${saturate}%)`,
  ];
  if (denoiseBlur > 0.05) {
    parts.push(`blur(${denoiseBlur.toFixed(2)}px)`);
  }
  return parts.join(' ');
}

/**
 * Applies a fast 3x3 unsharp-mask convolution kernel on RGBA pixel data in-place
 * to enhance edge clarity and detail definition.
 */
export function applySharpenPass(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  sharpness: number
): void {
  const amount = clamp(sharpness, 0, 100) / 100;
  if (amount <= 0.02 || width < 3 || height < 3) return;

  const strength = amount * 0.85;
  const copy = new Uint8ClampedArray(data);
  const rowStride = width * 4;
  const maxX = width - 1;
  const maxY = height - 1;

  for (let y = 1; y < maxY; y++) {
    const rowOffset = y * rowStride;
    for (let x = 1; x < maxX; x++) {
      const idx = rowOffset + x * 4;
      const up = idx - rowStride;
      const down = idx + rowStride;
      const left = idx - 4;
      const right = idx + 4;

      const cr = copy[idx];
      const cg = copy[idx + 1];
      const cb = copy[idx + 2];

      const nr = (copy[up] + copy[down] + copy[left] + copy[right]) * 0.25;
      const ng =
        (copy[up + 1] + copy[down + 1] + copy[left + 1] + copy[right + 1]) *
        0.25;
      const nb =
        (copy[up + 2] + copy[down + 2] + copy[left + 2] + copy[right + 2]) *
        0.25;

      const sr = cr + (cr - nr) * strength;
      const sg = cg + (cg - ng) * strength;
      const sb = cb + (cb - nb) * strength;

      data[idx] = sr < 0 ? 0 : sr > 255 ? 255 : sr;
      data[idx + 1] = sg < 0 ? 0 : sg > 255 ? 255 : sg;
      data[idx + 2] = sb < 0 ? 0 : sb > 255 ? 255 : sb;
    }
  }
}

/**
 * Edge-preserving bilateral spatial denoise pass: suppresses film grain and
 * compression mosquito noise on flat surfaces while keeping sharp edges intact.
 */
export function applyBilateralDenoisePass(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  denoise: number
): void {
  const amount = clamp(denoise, 0, 100) / 100;
  if (amount <= 0.04 || width < 3 || height < 3) return;

  const copy = new Uint8ClampedArray(data);
  const rowStride = width * 4;
  // Range sigma controls edge preservation threshold
  const rangeThreshold = 14 + amount * 38;
  const invRangeSq = 1 / (2 * rangeThreshold * rangeThreshold);
  const blend = amount * 0.78;

  // Precompute range weight LUT for integer luma deltas [0..255]
  const expLut = new Float32Array(256);
  for (let d = 0; d < 256; d++) {
    expLut[d] = Math.exp(-(d * d) * invRangeSq);
  }

  const maxX = width - 1;
  const maxY = height - 1;

  for (let y = 1; y < maxY; y++) {
    const rowOffset = y * rowStride;
    for (let x = 1; x < maxX; x++) {
      const idx = rowOffset + x * 4;
      const cr = copy[idx];
      const cg = copy[idx + 1];
      const cb = copy[idx + 2];
      const cLum = 0.299 * cr + 0.587 * cg + 0.114 * cb;

      const o0 = idx - rowStride;
      const o1 = idx + rowStride;
      const o2 = idx - 4;
      const o3 = idx + 4;

      const d0 = Math.abs(
        ((0.299 * copy[o0] + 0.587 * copy[o0 + 1] + 0.114 * copy[o0 + 2]) -
          cLum) |
          0
      );
      const d1 = Math.abs(
        ((0.299 * copy[o1] + 0.587 * copy[o1 + 1] + 0.114 * copy[o1 + 2]) -
          cLum) |
          0
      );
      const d2 = Math.abs(
        ((0.299 * copy[o2] + 0.587 * copy[o2 + 1] + 0.114 * copy[o2 + 2]) -
          cLum) |
          0
      );
      const d3 = Math.abs(
        ((0.299 * copy[o3] + 0.587 * copy[o3 + 1] + 0.114 * copy[o3 + 2]) -
          cLum) |
          0
      );

      const w0 = expLut[d0 > 255 ? 255 : d0];
      const w1 = expLut[d1 > 255 ? 255 : d1];
      const w2 = expLut[d2 > 255 ? 255 : d2];
      const w3 = expLut[d3 > 255 ? 255 : d3];

      const invW = 1 / (1 + w0 + w1 + w2 + w3);
      const rAvg =
        (cr + copy[o0] * w0 + copy[o1] * w1 + copy[o2] * w2 + copy[o3] * w3) *
        invW;
      const gAvg =
        (cg +
          copy[o0 + 1] * w0 +
          copy[o1 + 1] * w1 +
          copy[o2 + 1] * w2 +
          copy[o3 + 1] * w3) *
        invW;
      const bAvg =
        (cb +
          copy[o0 + 2] * w0 +
          copy[o1 + 2] * w1 +
          copy[o2 + 2] * w2 +
          copy[o3 + 2] * w3) *
        invW;

      data[idx] = (cr + (rAvg - cr) * blend + 0.5) | 0;
      data[idx + 1] = (cg + (gAvg - cg) * blend + 0.5) | 0;
      data[idx + 2] = (cb + (bAvg - cb) * blend + 0.5) | 0;
    }
  }
}

/**
 * Optimizes dynamic range and selective color vibrance on RGBA pixels.
 * When `autoOptimize` is true, applies subtle S-curve highlight/shadow balance
 * and lifts muted tones without oversaturating already vivid hues.
 */
export function applyColorOptimizePass(
  data: Uint8ClampedArray,
  autoOptimize: boolean,
  vibrance: number
): void {
  if (!autoOptimize && vibrance === 100) return;

  const vibGain = (clamp(vibrance, 60, 150) - 100) / 100;
  const len = data.length;

  // Measure frame luminance bounds (sampled every 4th pixel for speed)
  let minLum = 255;
  let maxLum = 0;
  if (autoOptimize) {
    for (let i = 0; i < len; i += 16) {
      const lum = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
      if (lum < minLum) minLum = lum;
      if (lum > maxLum) maxLum = lum;
    }
  }

  const range = maxLum - minLum;
  // Gentle stretch only if dynamic range is compressed (< 210) and non-flat (> 24)
  const stretchScale =
    autoOptimize && range > 24 && range < 215
      ? Math.min(1.22, 225 / range)
      : 1;
  const stretchOffset = autoOptimize && stretchScale > 1 ? minLum * 0.45 : 0;

  // Precompute contrast stretch + filmic S-curve LUT across [0..255] (eliminates per-pixel Math.sin)
  const curveLut = autoOptimize ? new Float32Array(256) : null;
  if (curveLut) {
    for (let v = 0; v < 256; v++) {
      const stretched = stretchScale > 1 ? (v - stretchOffset) * stretchScale : v;
      const norm = stretched < 0 ? 0 : stretched > 255 ? 1 : stretched / 255;
      curveLut[v] = (norm + 0.08 * Math.sin(norm * Math.PI * 2 - Math.PI)) * 255;
    }
  }

  const applyVib = Math.abs(vibGain) > 0.01 || autoOptimize;
  const baseVibBoost = vibGain + (autoOptimize ? 0.14 : 0);

  for (let i = 0; i < len; i += 4) {
    let r = curveLut ? curveLut[data[i]] : data[i];
    let g = curveLut ? curveLut[data[i + 1]] : data[i + 1];
    let b = curveLut ? curveLut[data[i + 2]] : data[i + 2];

    // Selective vibrance: boosts low-saturation pixels more than high-saturation ones
    if (applyVib) {
      const maxC = r > g ? (r > b ? r : b) : g > b ? g : b;
      const minC = r < g ? (r < b ? r : b) : g < b ? g : b;
      const avg = (r + g + b) * 0.3333333;
      const sat = maxC > 0 ? (maxC - minC) / maxC : 0;
      const effectiveBoost = baseVibBoost * (1 - sat * 0.65);
      r = avg + (r - avg) * (1 + effectiveBoost);
      g = avg + (g - avg) * (1 + effectiveBoost);
      b = avg + (b - avg) * (1 + effectiveBoost);
    }

    data[i] = r < 0 ? 0 : r > 255 ? 255 : (r + 0.5) | 0;
    data[i + 1] = g < 0 ? 0 : g > 255 ? 255 : (g + 0.5) | 0;
    data[i + 2] = b < 0 ? 0 : b > 255 ? 255 : (b + 0.5) | 0;
  }
}

/**
 * Generates an intermediate sub-frame buffer between prevData and currData
 * at factor `t` in [0, 1] for smooth temporal motion interpolation.
 */
export function interpolateFrameBuffers(
  prevData: Uint8ClampedArray,
  currData: Uint8ClampedArray,
  t: number
): Uint8ClampedArray {
  const alpha = clamp(t, 0, 1);
  const inv = 1 - alpha;
  const out = new Uint8ClampedArray(currData.length);
  for (let i = 0; i < currData.length; i += 4) {
    out[i] = Math.round(prevData[i] * inv + currData[i] * alpha);
    out[i + 1] = Math.round(prevData[i + 1] * inv + currData[i + 1] * alpha);
    out[i + 2] = Math.round(prevData[i + 2] * inv + currData[i + 2] * alpha);
    out[i + 3] = 255;
  }
  return out;
}

/**
 * Applies directional shutter motion blur along per-block velocity vectors (dx, dy).
 * Static blocks (dx === 0 && dy === 0) remain razor sharp.
 */
export function applyDirectionalMotionBlurPass(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  field: {
    cols: number;
    rows: number;
    blockSize: number;
    vectors: ReadonlyArray<{ dx: number; dy: number }>;
  },
  motionBlurAmount: number
): void {
  const intensity = clamp(motionBlurAmount, 0, 100) / 100;
  if (intensity <= 0.02 || field.vectors.length === 0) return;

  const src = new Uint8ClampedArray(data);
  const { cols, rows, blockSize, vectors } = field;
  const maxX = width - 1;
  const maxY = height - 1;
  const invBs = 1 / blockSize;
  const shutterScale = intensity * 0.55;
  const taps = [-1, -2 / 3, -1 / 3, 0, 1 / 3, 2 / 3, 1];
  const tapCount = taps.length;

  for (let y = 0; y < height; y++) {
    const gy = Math.min(rows - 1, Math.max(0, Math.floor(y * invBs)));
    const rowOff = gy * cols;
    const yOff = y * width;

    for (let x = 0; x < width; x++) {
      const gx = Math.min(cols - 1, Math.max(0, Math.floor(x * invBs)));
      const v = vectors[rowOff + gx];
      const vx = v.dx * shutterScale;
      const vy = v.dy * shutterScale;
      if (Math.abs(vx) < 0.35 && Math.abs(vy) < 0.35) {
        continue;
      }

      let sumR = 0;
      let sumG = 0;
      let sumB = 0;
      for (let t = 0; t < tapCount; t++) {
        const s = taps[t];
        let sx = Math.round(x + vx * s);
        let sy = Math.round(y + vy * s);
        if (sx < 0) sx = 0;
        else if (sx > maxX) sx = maxX;
        if (sy < 0) sy = 0;
        else if (sy > maxY) sy = maxY;
        const p = (sy * width + sx) * 4;
        sumR += src[p];
        sumG += src[p + 1];
        sumB += src[p + 2];
      }

      const idx = (yOff + x) * 4;
      data[idx] = Math.round(sumR / tapCount);
      data[idx + 1] = Math.round(sumG / tapCount);
      data[idx + 2] = Math.round(sumB / tapCount);
    }
  }
}

export function getResolutionDimensions(
  resolution: TargetResolution,
  aspectRatio: '16:9' | '9:16' = '16:9'
): { width: number; height: number } {
  const map: Record<TargetResolution, { w: number; h: number }> = {
    '720p': { w: 1280, h: 720 },
    '1080p': { w: 1920, h: 1080 },
    '4k': { w: 3840, h: 2160 },
  };
  const base = map[resolution];
  return aspectRatio === '9:16'
    ? { width: base.h, height: base.w }
    : { width: base.w, height: base.h };
}

export function formatTimecode(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '00:00.00';
  const mins = Math.floor(seconds / 60);
  const secs = Math.floor(seconds % 60);
  const cs = Math.floor((seconds - Math.floor(seconds)) * 100);
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}.${String(cs).padStart(2, '0')}`;
}

export function buildFfmpegMasteringFilter(options: {
  settings: EnhancementSettings;
  targetFps: number;
  width: number;
  height: number;
}): string {
  const settings = normalizeSettings(options.settings);
  const targetFps = clamp(Math.round(options.targetFps || 30), 12, 120);
  const width = Math.max(160, Math.round(options.width / 2) * 2);
  const height = Math.max(160, Math.round(options.height / 2) * 2);

  const filters: string[] = [];

  if (
    settings.frameInterpolation !== 'native' &&
    settings.aiInterpolationStrength >= 20
  ) {
    filters.push(
      `framerate=fps=${targetFps}:interp_start=0:interp_end=255:scene=8.2`
    );
  } else {
    filters.push(`fps=${targetFps}`);
  }

  if (settings.motionBlur > 10) {
    const centerWeight = Math.max(
      2,
      Math.round(8 - (settings.motionBlur / 100) * 6)
    );
    filters.push(`tmix=frames=3:weights='1 ${centerWeight} 1'`);
  }

  if (settings.denoise > 8) {
    const luma = (0.4 + (settings.denoise / 100) * 3.2).toFixed(2);
    const chroma = (0.3 + (settings.denoise / 100) * 2.4).toFixed(2);
    filters.push(`hqdn3d=${luma}:${chroma}:${luma}:${chroma}`);
  }

  if (settings.stabilization > 5) {
    const zoom = 1 + (settings.stabilization / 100) * 0.08;
    const z = zoom.toFixed(4);
    filters.push(`crop=trunc(iw/${z}/2)*2:trunc(ih/${z}/2)*2`);
  }

  filters.push(
    `scale=${width}:${height}:force_original_aspect_ratio=increase`,
    `crop=${width}:${height}`,
    'setsar=1'
  );

  if (settings.sharpness > 8) {
    const amount = (0.15 + (settings.sharpness / 100) * 1.1).toFixed(2);
    filters.push(`unsharp=5:5:${amount}:5:5:0.0`);
  }

  const brightness = (settings.exposure / 100).toFixed(3);
  const contrast = (
    (settings.contrast / 100) *
    (settings.autoColorOptimize ? 1.04 : 1)
  ).toFixed(3);
  const saturation = (
    (settings.vibrance / 100) *
    (settings.autoColorOptimize ? 1.08 : 1)
  ).toFixed(3);
  filters.push(
    `eq=brightness=${brightness}:contrast=${contrast}:saturation=${saturation}`
  );

  return filters.join(',');
}

export function computeRetryDelayMs(
  attempt: number,
  retryAfterHeader?: string | null,
  baseMs = 1500,
  maxMs = 15000
): number {
  if (retryAfterHeader) {
    const asSeconds = Number(retryAfterHeader.trim());
    if (Number.isFinite(asSeconds) && asSeconds > 0) {
      return Math.min(maxMs, Math.max(500, Math.round(asSeconds * 1000)));
    }
  }
  const safeAttempt = Math.max(0, Math.min(8, Math.floor(attempt)));
  return Math.min(maxMs, Math.round(baseMs * Math.pow(1.8, safeAttempt)));
}
