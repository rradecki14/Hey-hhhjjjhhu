import test from 'node:test';
import assert from 'node:assert/strict';
import {
  estimateMotionField,
  extractLumaBuffer,
  synthesizeInterpolatedFrame,
} from './motionInterpolator.ts';
import {
  analyzePixelMetrics,
  auditFrameMetrics,
  deriveSettingsFromInstructions,
  generateLayeredSvgLocally,
  refineEnhancementInstructions,
} from './freeStudioEngines.ts';
import { DEFAULT_ENHANCEMENT_SETTINGS } from './videoMath.ts';
import { parseSvgLayers } from './svgLayers.ts';

function makeBoxFrame(
  width: number,
  height: number,
  boxX: number,
  boxY: number,
  boxSize = 12
): Uint8ClampedArray {
  const buf = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 4;
      const inBox =
        x >= boxX && x < boxX + boxSize && y >= boxY && y < boxY + boxSize;
      const val = inBox ? 240 : 20;
      buf[idx] = val;
      buf[idx + 1] = val;
      buf[idx + 2] = val;
      buf[idx + 3] = 255;
    }
  }
  return buf;
}

test('estimateMotionField detects horizontal object translation accurately', () => {
  const w = 64;
  const h = 48;
  const frameA = makeBoxFrame(w, h, 16, 16, 16);
  const frameB = makeBoxFrame(w, h, 22, 16, 16); // shifted +6px right

  const lumaA = extractLumaBuffer(frameA, w, h);
  const lumaB = extractLumaBuffer(frameB, w, h);
  const field = estimateMotionField(lumaA, lumaB, w, h, {
    blockSize: 16,
    searchRadius: 10,
  });

  // Block covering (16..32, 16..32) is (bx=1, by=1)
  const movingBlock = field.vectors.find((v) => v.bx === 1 && v.by === 1);
  assert.ok(movingBlock);
  assert.equal(movingBlock.dx, 6);
  assert.equal(movingBlock.dy, 0);
});

test('synthesizeInterpolatedFrame places moving object cleanly at midpoint', () => {
  const w = 64;
  const h = 48;
  const frameA = makeBoxFrame(w, h, 16, 16, 16);
  const frameB = makeBoxFrame(w, h, 22, 16, 16);

  const lumaA = extractLumaBuffer(frameA, w, h);
  const lumaB = extractLumaBuffer(frameB, w, h);
  const field = estimateMotionField(lumaA, lumaB, w, h, {
    blockSize: 16,
    searchRadius: 10,
  });

  const mid = synthesizeInterpolatedFrame(frameA, frameB, w, h, field, 0.5, 100);
  // Midpoint box should be centered around x = 19..35, so pixel (27, 24) should be bright
  const midCenterIdx = (24 * w + 27) * 4;
  assert.ok(mid[midCenterIdx] > 200);
});

test('analyzePixelMetrics and auditFrameMetrics score contrast and clarity deterministically', () => {
  const w = 32;
  const h = 32;
  const frame = makeBoxFrame(w, h, 8, 8, 16);
  const metrics = analyzePixelMetrics(frame, w, h);

  assert.ok(metrics.dynamicRange >= 200);
  assert.ok(metrics.edgeSharpness > 0);

  const audit = auditFrameMetrics(metrics, DEFAULT_ENHANCEMENT_SETTINGS);
  assert.ok(audit.rubrics.motionFluidity !== null);
  assert.ok(audit.rubrics.visualClarity !== null);
  assert.ok(audit.rubrics.colorBalance !== null);
  assert.ok(audit.recommendedPreset !== null);
});

test('deriveSettingsFromInstructions and refineEnhancementInstructions respond to keywords', () => {
  const tuned = deriveSettingsFromInstructions(
    'Make 60fps fluid, remove low light noise, and sharpen for 4K',
    DEFAULT_ENHANCEMENT_SETTINGS
  );
  assert.equal(tuned.frameInterpolation, '60fps');
  assert.equal(tuned.resolution, '4k');
  assert.ok(tuned.denoise >= 52);
  assert.ok(tuned.sharpness >= 58);

  const refined = refineEnhancementInstructions('Stabilize handheld pan', tuned);
  assert.ok(refined.includes('60fps'));
  assert.ok(refined.includes('4K'));

  const ultra = deriveSettingsFromInstructions(
    'Ultra smooth 120fps optical flow for sports',
    DEFAULT_ENHANCEMENT_SETTINGS
  );
  assert.equal(ultra.frameInterpolation, '120fps');
});

test('generateLayeredSvgLocally outputs valid multi-group editable SVG layers', () => {
  const svg = generateLayeredSvgLocally('Telemetry HUD frame in emerald', '16:9');
  const parsed = parseSvgLayers(svg);
  assert.ok(parsed.layers.length >= 3);
  assert.ok(svg.includes('#10B981'));
});
