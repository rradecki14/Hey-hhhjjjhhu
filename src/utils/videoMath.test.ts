import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyBilateralDenoisePass,
  applyColorOptimizePass,
  applyDirectionalMotionBlurPass,
  applySharpenPass,
  buildCanvasFilterString,
  buildFfmpegMasteringFilter,
  computeDampedOffset,
  computeRetryDelayMs,
  computeTemporalRetention,
  DEFAULT_ENHANCEMENT_SETTINGS,
  formatTimecode,
  getResolutionDimensions,
  getTargetFpsNumber,
  interpolateFrameBuffers,
  MAX_SUPPORTED_DURATION_SEC,
  normalizeSettings,
  resolveFullDurationSec,
} from './videoMath';

test('resolveFullDurationSec preserves videos longer than 2 minutes', () => {
  assert.equal(resolveFullDurationSec(150, 6), 150);
  assert.equal(resolveFullDurationSec(645.5, 6), 645.5);
  assert.equal(resolveFullDurationSec(Infinity, 185), 185);
  assert.equal(resolveFullDurationSec(NaN, 0), 6);
  assert.equal(resolveFullDurationSec(99999, 6), MAX_SUPPORTED_DURATION_SEC);
});

test('computeDampedOffset suppresses jitter proportionally to stabilization', () => {
  const highStab = computeDampedOffset(20, -16, 0, 0, 90);
  const lowStab = computeDampedOffset(20, -16, 0, 0, 10);

  assert.ok(Math.abs(highStab.x) < Math.abs(lowStab.x));
  assert.ok(Math.abs(highStab.y) < Math.abs(lowStab.y));
  assert.ok(highStab.zoomScale > lowStab.zoomScale);
  assert.equal(computeDampedOffset(10, 5, 0, 0, 0).zoomScale, 1);
});

test('computeTemporalRetention stays within safe anti-ghosting bounds', () => {
  assert.equal(computeTemporalRetention(0, '60fps'), 0);
  const max120 = computeTemporalRetention(100, '120fps');
  const max60 = computeTemporalRetention(100, '60fps');
  const max30 = computeTemporalRetention(100, '30fps');
  assert.ok(max120 <= 0.72 && max120 >= max60);
  assert.ok(max60 <= 0.72 && max60 > 0.5);
  assert.ok(max30 < max60);
});

test('getTargetFpsNumber maps native, 30fps, 60fps, and 120fps accurately', () => {
  assert.equal(getTargetFpsNumber('native'), 24);
  assert.equal(getTargetFpsNumber('30fps'), 30);
  assert.equal(getTargetFpsNumber('60fps'), 60);
  assert.equal(getTargetFpsNumber('120fps'), 120);
});

test('normalizeSettings clamps out-of-range parameters safely', () => {
  const normalized = normalizeSettings({
    temporalSmoothing: 999,
    stabilization: -50,
    frameInterpolation: '120fps',
    contrast: 10,
    vibrance: 500,
    exposure: -100,
    aiInterpolationStrength: 140,
  });

  assert.equal(normalized.temporalSmoothing, 100);
  assert.equal(normalized.stabilization, 0);
  assert.equal(normalized.frameInterpolation, '120fps');
  assert.equal(normalized.contrast, 70);
  assert.equal(normalized.vibrance, 150);
  assert.equal(normalized.exposure, -30);
  assert.equal(normalized.aiInterpolationStrength, 100);
});

test('buildCanvasFilterString encodes brightness, contrast, and saturation', () => {
  const filter = buildCanvasFilterString({
    ...DEFAULT_ENHANCEMENT_SETTINGS,
    exposure: 10,
    contrast: 115,
    vibrance: 120,
    denoise: 80,
  });

  assert.ok(filter.includes('brightness(110%)'));
  assert.ok(filter.includes('contrast(115%)'));
  assert.ok(filter.includes('saturate(120%)'));
  assert.ok(filter.includes('blur('));
});

test('applySharpenPass increases edge contrast on center pixel', () => {
  const buf = new Uint8ClampedArray(3 * 3 * 4);
  for (let i = 0; i < 9; i++) {
    const val = i === 4 ? 150 : 50;
    buf[i * 4] = val;
    buf[i * 4 + 1] = val;
    buf[i * 4 + 2] = val;
    buf[i * 4 + 3] = 255;
  }

  applySharpenPass(buf, 3, 3, 80);
  assert.ok(buf[4 * 4] > 150);
  assert.equal(buf[4 * 4 + 3], 255);
});

test('applyBilateralDenoisePass smooths subtle grain while preserving strong edges', () => {
  // Subtle noise: center 106 surrounded by 100 -> should pull toward 100
  const noisy = new Uint8ClampedArray(3 * 3 * 4);
  for (let i = 0; i < 9; i++) {
    const val = i === 4 ? 106 : 100;
    noisy[i * 4] = val;
    noisy[i * 4 + 1] = val;
    noisy[i * 4 + 2] = val;
    noisy[i * 4 + 3] = 255;
  }
  applyBilateralDenoisePass(noisy, 3, 3, 80);
  assert.ok(noisy[4 * 4] < 106);

  // Strong edge: center 240 surrounded by 20 -> should barely move
  const sharp = new Uint8ClampedArray(3 * 3 * 4);
  for (let i = 0; i < 9; i++) {
    const val = i === 4 ? 240 : 20;
    sharp[i * 4] = val;
    sharp[i * 4 + 1] = val;
    sharp[i * 4 + 2] = val;
    sharp[i * 4 + 3] = 255;
  }
  applyBilateralDenoisePass(sharp, 3, 3, 80);
  assert.ok(sharp[4 * 4] >= 235);
});

test('applyColorOptimizePass expands compressed contrast and boosts vibrance', () => {
  // Compressed muted color pixels
  const buf = new Uint8ClampedArray([
    80, 90, 110, 255,
    140, 120, 110, 255,
    90, 95, 100, 255,
    130, 135, 145, 255,
  ]);
  const beforeSpread = buf[4] - buf[0];
  applyColorOptimizePass(buf, true, 125);
  const afterSpread = buf[4] - buf[0];
  assert.ok(afterSpread > beforeSpread);
});

test('interpolateFrameBuffers produces smooth midpoint frame', () => {
  const prev = new Uint8ClampedArray([100, 0, 200, 255]);
  const curr = new Uint8ClampedArray([200, 100, 100, 255]);
  const mid = interpolateFrameBuffers(prev, curr, 0.5);
  assert.deepEqual(Array.from(mid), [150, 50, 150, 255]);
});

test('getResolutionDimensions returns 16:9 and 9:16 dimensions accurately', () => {
  assert.deepEqual(getResolutionDimensions('1080p', '16:9'), {
    width: 1920,
    height: 1080,
  });
  assert.deepEqual(getResolutionDimensions('4k', '9:16'), {
    width: 2160,
    height: 3840,
  });
});

test('formatTimecode renders tabular MM:SS.ms strings', () => {
  assert.equal(formatTimecode(0), '00:00.00');
  assert.equal(formatTimecode(65.43), '01:05.43');
  assert.equal(formatTimecode(-4), '00:00.00');
});

test('applyDirectionalMotionBlurPass blurs moving regions while keeping static pixels sharp', () => {
  const w = 16;
  const h = 8;
  const buf = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const idx = (y * w + x) * 4;
      // Sharp vertical stripe at x=4 (left block) and x=12 (right block)
      const val = x === 4 || x === 12 ? 240 : 20;
      buf[idx] = val;
      buf[idx + 1] = val;
      buf[idx + 2] = val;
      buf[idx + 3] = 255;
    }
  }
  const field = {
    cols: 2,
    rows: 1,
    blockSize: 8,
    vectors: [
      { dx: 0, dy: 0 }, // static left block
      { dx: 8, dy: 0 }, // fast horizontal motion in right block
    ],
  };

  applyDirectionalMotionBlurPass(buf, w, h, field, 80);

  // Left static stripe stays bright (240) and neighbor stays dark (20)
  assert.equal(buf[(4 * w + 4) * 4], 240);
  assert.equal(buf[(4 * w + 5) * 4], 20);

  // Right moving stripe spreads energy into horizontal neighbor (x=13) and softens peak
  assert.ok(buf[(4 * w + 12) * 4] < 240);
  assert.ok(buf[(4 * w + 13) * 4] > 20);
});

test('buildFfmpegMasteringFilter composes valid ffmpeg mastering graph without duration limits', () => {
  const filter = buildFfmpegMasteringFilter({
    settings: {
      ...DEFAULT_ENHANCEMENT_SETTINGS,
      frameInterpolation: '60fps',
      motionBlur: 40,
      denoise: 30,
      sharpness: 50,
    },
    targetFps: 60,
    width: 1920,
    height: 1080,
  });

  assert.ok(filter.includes('framerate=fps=60'));
  assert.ok(filter.includes('tmix=frames=3'));
  assert.ok(filter.includes('hqdn3d='));
  assert.ok(filter.includes('scale=1920:1080'));
  assert.ok(filter.includes('unsharp=5:5:'));
  assert.ok(filter.includes('eq=brightness='));
  assert.ok(!filter.includes('120'));
});

test('computeRetryDelayMs respects Retry-After seconds and caps exponential backoff', () => {
  assert.equal(computeRetryDelayMs(0, '4'), 4000);
  assert.equal(computeRetryDelayMs(2, '60', 1500, 15000), 15000);
  assert.equal(computeRetryDelayMs(0, null, 1500, 15000), 1500);
  assert.ok(computeRetryDelayMs(2, null, 1500, 15000) > 4000);
  assert.equal(computeRetryDelayMs(8, null, 1500, 15000), 15000);
});
