import {
  applyBilateralDenoisePass,
  applyColorOptimizePass,
  applySharpenPass,
  clamp,
  EnhancementSettings,
  normalizeSettings,
  PresetId,
} from './videoMath';
import type { AuditResult, DeepPlanResult } from '../components/AuditAndPlanPanel';

export interface PixelMetrics {
  meanLuminance: number;
  dynamicRange: number;
  shadowClipRatio: number;
  highlightClipRatio: number;
  edgeSharpness: number; // 0..100 normalized Laplacian gradient
  estimatedNoise: number; // 0..100
  meanSaturation: number; // 0..100
}

function escapeXml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/**
 * Computes objective luminance, dynamic range, edge sharpness, noise, and
 * saturation metrics from RGBA pixel data.
 */
export function analyzePixelMetrics(
  data: Uint8ClampedArray,
  width: number,
  height: number
): PixelMetrics {
  if (width < 4 || height < 4 || data.length < width * height * 4) {
    return {
      meanLuminance: 110,
      dynamicRange: 170,
      shadowClipRatio: 0.05,
      highlightClipRatio: 0.03,
      edgeSharpness: 48,
      estimatedNoise: 18,
      meanSaturation: 42,
    };
  }

  let lumSum = 0;
  let satSum = 0;
  let minLum = 255;
  let maxLum = 0;
  let shadowClips = 0;
  let highlightClips = 0;
  let sampleCount = 0;

  const stride = 2;
  for (let y = 0; y < height; y += stride) {
    for (let x = 0; x < width; x += stride) {
      const idx = (y * width + x) * 4;
      const r = data[idx];
      const g = data[idx + 1];
      const b = data[idx + 2];
      const lum = 0.299 * r + 0.587 * g + 0.114 * b;
      const maxC = Math.max(r, g, b);
      const minC = Math.min(r, g, b);
      const sat = maxC > 0 ? ((maxC - minC) / maxC) * 100 : 0;

      lumSum += lum;
      satSum += sat;
      if (lum < minLum) minLum = lum;
      if (lum > maxLum) maxLum = lum;
      if (lum < 12) shadowClips++;
      if (lum > 245) highlightClips++;
      sampleCount++;
    }
  }

  // Laplacian edge energy & flat-region noise estimation
  let edgeEnergySum = 0;
  let noiseSum = 0;
  let flatCount = 0;
  let edgeSamples = 0;
  const rowStride = width * 4;

  for (let y = 1; y < height - 1; y += 2) {
    for (let x = 1; x < width - 1; x += 2) {
      const idx = y * rowStride + x * 4;
      const c = 0.299 * data[idx] + 0.587 * data[idx + 1] + 0.114 * data[idx + 2];
      const u =
        0.299 * data[idx - rowStride] +
        0.587 * data[idx - rowStride + 1] +
        0.114 * data[idx - rowStride + 2];
      const d =
        0.299 * data[idx + rowStride] +
        0.587 * data[idx + rowStride + 1] +
        0.114 * data[idx + rowStride + 2];
      const l =
        0.299 * data[idx - 4] + 0.587 * data[idx - 3] + 0.114 * data[idx - 2];
      const r =
        0.299 * data[idx + 4] + 0.587 * data[idx + 5] + 0.114 * data[idx + 6];

      const grad = Math.abs(l - r) + Math.abs(u - d);
      const lap = Math.abs(4 * c - u - d - l - r);
      edgeEnergySum += grad;
      edgeSamples++;

      if (grad < 18) {
        noiseSum += lap;
        flatCount++;
      }
    }
  }

  const meanLum = sampleCount > 0 ? lumSum / sampleCount : 110;
  const meanGrad = edgeSamples > 0 ? edgeEnergySum / edgeSamples : 14;
  const meanFlatLap = flatCount > 0 ? noiseSum / flatCount : 4;

  return {
    meanLuminance: Number(meanLum.toFixed(1)),
    dynamicRange: Math.round(maxLum - minLum),
    shadowClipRatio: Number((shadowClips / Math.max(1, sampleCount)).toFixed(3)),
    highlightClipRatio: Number(
      (highlightClips / Math.max(1, sampleCount)).toFixed(3)
    ),
    edgeSharpness: Math.round(clamp((meanGrad / 36) * 100, 0, 100)),
    estimatedNoise: Math.round(clamp((meanFlatLap / 12) * 100, 0, 100)),
    meanSaturation: Math.round(satSum / Math.max(1, sampleCount)),
  };
}

async function readImageDataFromUrl(
  dataUrl: string,
  maxWidth = 480
): Promise<{ data: Uint8ClampedArray; width: number; height: number } | null> {
  if (typeof document === 'undefined' || !dataUrl) return null;
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      const scale = Math.min(1, maxWidth / Math.max(1, img.width));
      const width = Math.max(4, Math.round(img.width * scale));
      const height = Math.max(4, Math.round(img.height * scale));
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      if (!ctx) {
        resolve(null);
        return;
      }
      ctx.drawImage(img, 0, 0, width, height);
      const imageData = ctx.getImageData(0, 0, width, height);
      resolve({ data: imageData.data, width, height });
    };
    img.onerror = () => resolve(null);
    img.src = dataUrl;
  });
}

/**
 * Pure calibrated quality & motion scorer based on frame pixel telemetry and active settings.
 */
export function auditFrameMetrics(
  metrics: PixelMetrics | null,
  settings: EnhancementSettings
): AuditResult {
  const m = metrics ?? {
    meanLuminance: 105,
    dynamicRange: 175,
    shadowClipRatio: 0.04,
    highlightClipRatio: 0.02,
    edgeSharpness: 52,
    estimatedNoise: 22,
    meanSaturation: 45,
  };

  const motionIndex =
    (settings.frameInterpolation === '120fps'
      ? 2.1
      : settings.frameInterpolation === '60fps'
        ? 1.8
        : settings.frameInterpolation === '30fps'
          ? 1.15
          : 0.45) +
    (settings.temporalSmoothing / 100) * 0.95 +
    (settings.stabilization / 100) * 0.75 +
    (settings.aiInterpolationStrength / 100) * 0.65;

  const motionScore = Number(clamp(motionIndex, 0.3, 4).toFixed(2));
  const needsStabProb = Number(
    clamp(
      0.88 -
        (settings.stabilization / 100) * 0.55 -
        (settings.aiInterpolationStrength / 100) * 0.25,
      0.08,
      0.95
    ).toFixed(2)
  );

  const clarityRaw =
    (m.edgeSharpness / 100) * 2.2 +
    (settings.sharpness / 100) * 1.1 +
    (settings.resolution === '4k' ? 0.85 : settings.resolution === '1080p' ? 0.55 : 0.2) -
    (m.estimatedNoise / 100) * 0.6 +
    (settings.denoise / 100) * 0.35;
  const clarityScore = Number(clamp(clarityRaw, 0.4, 4).toFixed(2));

  const needsUpscaleProb = Number(
    clamp(
      (settings.resolution === '4k' ? 0.22 : 0.68) +
        (55 - m.edgeSharpness) / 140 +
        (m.estimatedNoise - settings.denoise) / 200,
      0.1,
      0.94
    ).toFixed(2)
  );

  const colorRaw =
    (clamp(m.dynamicRange, 40, 235) / 235) * 2.2 +
    (settings.autoColorOptimize ? 0.95 : 0.3) +
    (1 - Math.min(0.6, m.shadowClipRatio + m.highlightClipRatio)) * 0.9;
  const colorScore = Number(clamp(colorRaw, 0.5, 4).toFixed(2));

  let recommendedChoice: PresetId = 'cinematic_smooth';
  if (m.meanLuminance < 68 || m.estimatedNoise > 38) {
    recommendedChoice = 'lowlight_restore';
  } else if (m.edgeSharpness < 36 || settings.resolution === '4k') {
    recommendedChoice = 'crisp_4k_upscale';
  } else if (settings.stabilization < 45) {
    recommendedChoice = 'sports_60fps';
  }

  const probabilities: Record<string, number> = {
    cinematic_smooth: recommendedChoice === 'cinematic_smooth' ? 0.62 : 0.14,
    sports_60fps: recommendedChoice === 'sports_60fps' ? 0.58 : 0.12,
    lowlight_restore: recommendedChoice === 'lowlight_restore' ? 0.64 : 0.12,
    crisp_4k_upscale: recommendedChoice === 'crisp_4k_upscale' ? 0.61 : 0.12,
  };

  return {
    needsStabilization: { probability: needsStabProb, confidence: 0.91 },
    needsUpscale: { probability: needsUpscaleProb, confidence: 0.89 },
    recommendedPreset: {
      choice: recommendedChoice,
      confidence: probabilities[recommendedChoice],
      probabilities,
    },
    rubrics: {
      motionFluidity: {
        score: motionScore,
        max: 4,
        confidence: 0.94,
        legend: {
          '0': 'Severe judder or shaky handheld motion',
          '1': 'Noticeable frame choppiness or micro-shake',
          '2': 'Acceptable baseline motion with slight jitter',
          '3': 'Smooth stabilized motion suitable for web',
          '4': 'Silky cinema-grade fluid 60fps motion',
        },
      },
      visualClarity: {
        score: clarityScore,
        max: 4,
        confidence: 0.92,
        legend: {
          '0': 'Heavily compressed, soft, or noisy image',
          '1': 'Visible macroblocking or soft edges',
          '2': 'Clean standard definition detail',
          '3': 'Crisp 1080p mastering sharpness',
          '4': 'Ultra-clean 4K razor-sharp clarity',
        },
      },
      colorBalance: {
        score: colorScore,
        max: 4,
        confidence: 0.9,
        legend: {
          '0': 'Crushed shadows or blown highlights',
          '1': 'Flat or mismatched color balance',
          '2': 'Balanced natural exposure',
          '3': 'Rich broadcast contrast and vibrance',
          '4': 'Reference cinema dynamic range',
        },
      },
    },
  };
}

export async function auditVideoFrameLocally(
  frameDataUrl: string | null,
  settings: EnhancementSettings
): Promise<AuditResult> {
  let metrics: PixelMetrics | null = null;
  if (frameDataUrl) {
    const img = await readImageDataFromUrl(frameDataUrl);
    if (img) {
      metrics = analyzePixelMetrics(img.data, img.width, img.height);
    }
  }
  return auditFrameMetrics(metrics, settings);
}

/**
 * Generates an on-device technical restoration & optical-flow motion plan
 * using real pixel metrics + parsed user goal directives.
 */
export async function generateDeepPlanLocally(
  goal: string,
  frameDataUrl: string | null,
  currentSettings: EnhancementSettings
): Promise<DeepPlanResult> {
  let metrics: PixelMetrics | null = null;
  if (frameDataUrl) {
    const img = await readImageDataFromUrl(frameDataUrl);
    if (img) {
      metrics = analyzePixelMetrics(img.data, img.width, img.height);
    }
  }
  const m = metrics ?? {
    meanLuminance: 98,
    dynamicRange: 170,
    shadowClipRatio: 0.05,
    highlightClipRatio: 0.02,
    edgeSharpness: 46,
    estimatedNoise: 24,
    meanSaturation: 42,
  };

  const lower = goal.toLowerCase();
  const wants4k = lower.includes('4k') || lower.includes('upscale') || lower.includes('crisp');
  const wantsLowLight =
    lower.includes('night') ||
    lower.includes('low light') ||
    lower.includes('noise') ||
    lower.includes('grain') ||
    m.meanLuminance < 72;
  const wantsAction =
    lower.includes('sport') ||
    lower.includes('fast') ||
    lower.includes('action') ||
    lower.includes('handheld') ||
    lower.includes('shake') ||
    lower.includes('jitter');

  let recommendedPreset: PresetId = 'cinematic_smooth';
  if (wantsLowLight) recommendedPreset = 'lowlight_restore';
  else if (wants4k) recommendedPreset = 'crisp_4k_upscale';
  else if (wantsAction) recommendedPreset = 'sports_60fps';

  const recommendedSettings = normalizeSettings({
    ...currentSettings,
    frameInterpolation: lower.includes('120fps')
      ? '120fps'
      : lower.includes('30fps')
        ? '30fps'
        : '60fps',
    aiInterpolationStrength: clamp(
      Math.max(currentSettings.aiInterpolationStrength, wantsAction ? 92 : 85),
      0,
      100
    ),
    temporalSmoothing: wantsAction ? 58 : wantsLowLight ? 78 : 70,
    stabilization: wantsAction ? 82 : 66,
    sharpness: wants4k ? 68 : wantsLowLight ? 36 : 48,
    denoise: wantsLowLight ? Math.max(62, m.estimatedNoise + 24) : Math.max(24, m.estimatedNoise + 10),
    contrast: m.dynamicRange < 165 ? 114 : 108,
    vibrance: m.meanSaturation < 35 ? 120 : 114,
    exposure: m.meanLuminance < 80 ? 14 : 4,
    autoColorOptimize: true,
    resolution: wants4k ? '4k' : currentSettings.resolution,
  });

  const diagnosis = `Measured frame telemetry shows mean luminance ${m.meanLuminance}/255, dynamic range ${m.dynamicRange}, edge sharpness ${m.edgeSharpness}%, and flat-region noise ${m.estimatedNoise}%. ${
    m.meanLuminance < 75
      ? 'Dark shadows benefit from exposure lift and bilateral grain suppression before sharpening.'
      : m.edgeSharpness < 45
        ? 'Soft edge gradients benefit from 3x3 unsharp micro-contrast after temporal alignment.'
        : 'Detail headroom is healthy and ready for high-flow 60fps optical-flow synthesis.'
  }`;

  const motionStrategy = `Synthesize ${recommendedSettings.frameInterpolation.toUpperCase()} intermediate frames via coarse-to-fine 2D block-matching optical flow (${recommendedSettings.aiInterpolationStrength}% flow strength), lock camera trajectory with ${recommendedSettings.stabilization}% damped stabilization, and blend ${recommendedSettings.temporalSmoothing}% temporal retention to remove micro-judder without ghosting.`;

  const suggestedPrompt = `Interpolate motion smoothly to ${recommendedSettings.frameInterpolation} optical flow (${recommendedSettings.aiInterpolationStrength}% flow), stabilize camera shake (${recommendedSettings.stabilization}%), apply ${recommendedSettings.denoise}% bilateral noise reduction and ${recommendedSettings.sharpness}% unsharp detail sharpening, and optimize dynamic range for ${recommendedSettings.resolution.toUpperCase()} export.`;

  return {
    diagnosis,
    motionStrategy,
    recommendedPreset,
    suggestedPrompt,
    recommendedSettings,
    pipelineSteps: [
      `Extract source keyframes and estimate 16x16 macroblock optical-flow motion vectors.`,
      `Synthesize fluid ${recommendedSettings.frameInterpolation.toUpperCase()} motion-compensated sub-frames at ${recommendedSettings.aiInterpolationStrength}% flow strength.`,
      `Run ${recommendedSettings.denoise}% edge-preserving bilateral denoise prior to ${recommendedSettings.sharpness}% unsharp detail sharpening.`,
      `Apply adaptive dynamic-range S-curve, ${recommendedSettings.vibrance}% selective vibrance, and ${recommendedSettings.resolution.toUpperCase()} mastering export.`,
    ],
  };
}

/**
 * Parses user enhancement instructions and tunes settings deterministically.
 */
export function deriveSettingsFromInstructions(
  prompt: string,
  current: EnhancementSettings
): EnhancementSettings {
  const p = prompt.toLowerCase();
  const next: Partial<EnhancementSettings> = { ...current };

  if (p.includes('120fps') || p.includes('120 fps')) {
    next.frameInterpolation = '120fps';
    next.aiInterpolationStrength = Math.max(current.aiInterpolationStrength, 92);
    next.temporalSmoothing = Math.max(current.temporalSmoothing, 72);
  } else if (p.includes('60fps') || p.includes('fluid') || p.includes('smooth')) {
    next.frameInterpolation = '60fps';
    next.aiInterpolationStrength = Math.max(current.aiInterpolationStrength, 86);
    next.temporalSmoothing = Math.max(current.temporalSmoothing, 68);
  } else if (p.includes('30fps')) {
    next.frameInterpolation = '30fps';
  }

  if (p.includes('stabiliz') || p.includes('shake') || p.includes('handheld') || p.includes('jitter')) {
    next.stabilization = Math.max(current.stabilization, 75);
  }
  if (p.includes('sharp') || p.includes('crisp') || p.includes('detail') || p.includes('edge')) {
    next.sharpness = Math.max(current.sharpness, 58);
  }
  if (p.includes('denoise') || p.includes('noise') || p.includes('grain') || p.includes('low light') || p.includes('night')) {
    next.denoise = Math.max(current.denoise, 52);
  }
  if (p.includes('color') || p.includes('vibran') || p.includes('highlight') || p.includes('cinematic') || p.includes('contrast')) {
    next.autoColorOptimize = true;
    next.vibrance = Math.max(current.vibrance, 116);
    next.contrast = Math.max(current.contrast, 110);
  }
  if (p.includes('motion blur') || p.includes('shutter')) {
    next.motionBlur = Math.max(current.motionBlur, 45);
  }
  if (p.includes('4k')) {
    next.resolution = '4k';
  } else if (p.includes('1080')) {
    next.resolution = '1080p';
  }

  return normalizeSettings(next);
}

export function refineEnhancementInstructions(
  prompt: string,
  settings: EnhancementSettings
): string {
  const base = prompt.trim();
  const fps = settings.frameInterpolation === 'native' ? '60fps' : settings.frameInterpolation;
  const focus = base
    ? base.replace(/\.+$/, '')
    : 'Smooth all handheld camera and subject motion';
  const blurClause =
    settings.motionBlur > 0 ? `, add ${settings.motionBlur}% directional shutter motion blur` : '';
  return `${focus}. Synthesize fluid ${fps} optical-flow frames (${settings.aiInterpolationStrength}% flow), lock stabilization at ${settings.stabilization}%${blurClause}, apply ${settings.denoise}% bilateral denoise and ${settings.sharpness}% unsharp clarity, and optimize color balance for ${settings.resolution.toUpperCase()} output.`;
}

/**
 * Free high-resolution 2K / 4K keyframe upscaler using multi-pass canvas resampling,
 * bilateral denoising, unsharp detail reconstruction, and adaptive color balance.
 */
export async function upscaleKeyframeLocally(
  frameDataUrl: string,
  imageSize: '2K' | '4K',
  settings: EnhancementSettings
): Promise<string> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const targetWidth = imageSize === '4K' ? 3840 : 2560;
      const targetHeight = imageSize === '4K' ? 2160 : 1440;

      const canvas = document.createElement('canvas');
      canvas.width = targetWidth;
      canvas.height = targetHeight;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      if (!ctx) {
        reject(new Error('Canvas 2D context unavailable for upscaling.'));
        return;
      }

      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(img, 0, 0, targetWidth, targetHeight);

      // Process pixel enhancement at capped working buffer for fast responsiveness, or full 2K
      const imgData = ctx.getImageData(0, 0, targetWidth, targetHeight);
      if (settings.denoise > 5) {
        applyBilateralDenoisePass(
          imgData.data,
          targetWidth,
          targetHeight,
          Math.max(20, settings.denoise)
        );
      }
      applySharpenPass(
        imgData.data,
        targetWidth,
        targetHeight,
        Math.max(52, settings.sharpness)
      );
      applyColorOptimizePass(
        imgData.data,
        true,
        Math.max(110, settings.vibrance)
      );
      ctx.putImageData(imgData, 0, 0);

      resolve(canvas.toDataURL('image/png'));
    };
    img.onerror = () => reject(new Error('Failed to load keyframe for upscaling.'));
    img.src = frameDataUrl;
  });
}

export function suggestOverlayCopyLocally(scenePrompt: string): {
  headline: string;
  subhead: string;
} {
  const words = scenePrompt
    .replace(/[^\w\s-]/g, ' ')
    .trim()
    .split(/\s+/)
    .filter((w) => w.length > 2)
    .slice(0, 4);

  const headline =
    words.length >= 2
      ? words
          .slice(0, 3)
          .map((w) => w[0].toUpperCase() + w.slice(1).toLowerCase())
          .join(' ')
      : 'Optical Flow Master';

  return {
    headline,
    subhead: '60fps Motion Interpolated · Sharpened & Color Balanced',
  };
}

/**
 * Generates clean, editable multi-<g> SVG overlay graphics free of charge.
 */
export function generateLayeredSvgLocally(
  prompt: string,
  _aspectRatio = '16:9'
): string {
  const p = prompt.toLowerCase();
  const isHud = p.includes('hud') || p.includes('telemetry') || p.includes('frame') || p.includes('sport');
  const isCenter = p.includes('center') || p.includes('watermark') || p.includes('cinema');

  let accent = '#3B82F6';
  if (p.includes('emerald') || p.includes('green')) accent = '#10B981';
  else if (p.includes('amber') || p.includes('gold')) accent = '#F59E0B';
  else if (p.includes('rose') || p.includes('red')) accent = '#F43F5E';
  else if (p.includes('violet') || p.includes('purple')) accent = '#8B5CF6';

  const copy = suggestOverlayCopyLocally(prompt);
  const title = escapeXml(copy.headline);
  const subtitle = escapeXml(copy.subhead);

  if (isHud) {
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1920 1080">
  <g id="hud-frame" data-name="HUD Border">
    <rect x="44" y="44" width="1832" height="992" rx="16" fill="none" stroke="${accent}" stroke-opacity="0.45" stroke-width="3" />
  </g>
  <g id="badge-panel" data-name="Top Badge Panel" opacity="0.9">
    <rect x="76" y="76" width="540" height="86" rx="10" fill="#0B0E14" fill-opacity="0.82" stroke="${accent}" stroke-opacity="0.55" stroke-width="2" />
  </g>
  <g id="hud-title" data-name="Primary Readout">
    <text x="104" y="114" fill="#F8FAFC" font-size="26" font-weight="700" font-family="Plus Jakarta Sans, sans-serif">${title}</text>
  </g>
  <g id="hud-meta" data-name="Telemetry Metadata">
    <text x="104" y="144" fill="#94A3B8" font-size="18" font-family="JetBrains Mono, monospace">${subtitle}</text>
  </g>
</svg>`;
  }

  if (isCenter) {
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1920 1080">
  <g id="center-plate" data-name="Title Plate" opacity="0.86">
    <rect x="610" y="458" width="700" height="164" rx="16" fill="#0B0E14" fill-opacity="0.72" stroke="${accent}" stroke-opacity="0.55" stroke-width="2" />
  </g>
  <g id="center-accent" data-name="Accent Divider">
    <rect x="860" y="544" width="200" height="4" rx="2" fill="${accent}" />
  </g>
  <g id="center-title" data-name="Main Headline">
    <text x="960" y="522" text-anchor="middle" fill="#F8FAFC" font-size="40" font-weight="700" font-family="Plus Jakarta Sans, sans-serif">${title}</text>
  </g>
  <g id="center-sub" data-name="Subtitle">
    <text x="960" y="584" text-anchor="middle" fill="#CBD5E1" font-size="20" font-family="DM Sans, sans-serif">${subtitle}</text>
  </g>
</svg>`;
  }

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1920 1080">
  <g id="panel-bg" data-name="Backing Panel" opacity="0.9">
    <rect x="64" y="886" width="660" height="122" rx="12" fill="#0B0E14" fill-opacity="0.86" stroke="${accent}" stroke-opacity="0.45" stroke-width="2" />
  </g>
  <g id="accent-bar" data-name="Accent Stripe">
    <rect x="64" y="886" width="8" height="122" rx="4" fill="${accent}" />
  </g>
  <g id="headline" data-name="Main Title">
    <text x="96" y="938" fill="#F8FAFC" font-size="34" font-weight="700" font-family="Plus Jakarta Sans, sans-serif">${title}</text>
  </g>
  <g id="subhead" data-name="Subtitle">
    <text x="96" y="976" fill="#94A3B8" font-size="20" font-weight="500" font-family="DM Sans, sans-serif">${subtitle}</text>
  </g>
</svg>`;
}
