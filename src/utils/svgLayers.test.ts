import test from 'node:test';
import assert from 'node:assert/strict';
import {
  composeSvgFromLayers,
  parseSvgLayers,
  reorderLayer,
  STARTER_SVG_TEMPLATES,
  toggleLayerVisibility,
  updateLayerColor,
  updateLayerOpacity,
  updateLayerText,
} from './svgLayers';

test('parseSvgLayers extracts all top-level <g> layers and texts', () => {
  const doc = parseSvgLayers(STARTER_SVG_TEMPLATES[0].svg);
  assert.equal(doc.viewBox, '0 0 1280 720');
  assert.equal(doc.layers.length, 4);
  assert.equal(doc.layers[0].label, 'Backing Slate');
  assert.equal(doc.layers[2].texts[0]?.content, 'Motion Mastered Reel');
});

test('toggleLayerVisibility hides and restores a layer cleanly', () => {
  const doc = parseSvgLayers(STARTER_SVG_TEMPLATES[0].svg);
  const toggled = toggleLayerVisibility(doc.layers, 'layer-accent-rule');
  assert.equal(toggled[1].visible, false);

  const svgOut = composeSvgFromLayers({ ...doc, layers: toggled });
  assert.ok(svgOut.includes('display="none"'));

  const restored = toggleLayerVisibility(toggled, 'layer-accent-rule');
  assert.equal(restored[1].visible, true);
});

test('reorderLayer moves layers up and down without losing entries', () => {
  const doc = parseSvgLayers(STARTER_SVG_TEMPLATES[0].svg);
  const movedUp = reorderLayer(doc.layers, 'layer-title-text', 'up');
  assert.equal(movedUp[1].id, 'layer-title-text');
  assert.equal(movedUp.length, 4);

  const movedDown = reorderLayer(movedUp, 'layer-title-text', 'down');
  assert.equal(movedDown[2].id, 'layer-title-text');
});

test('updateLayerText edits <text> copy safely with XML escaping', () => {
  const doc = parseSvgLayers(STARTER_SVG_TEMPLATES[0].svg);
  const updated = updateLayerText(
    doc.layers,
    'layer-title-text',
    0,
    'Paris & Tokyo <4K>'
  );
  assert.equal(updated[2].texts[0].content, 'Paris & Tokyo <4K>');
  const svgOut = composeSvgFromLayers({ ...doc, layers: updated });
  assert.ok(svgOut.includes('Paris &amp; Tokyo &lt;4K&gt;'));
});

test('updateLayerColor and updateLayerOpacity restyle layer attributes', () => {
  const doc = parseSvgLayers(STARTER_SVG_TEMPLATES[0].svg);
  const recolored = updateLayerColor(doc.layers, 'layer-accent-rule', '#10B981');
  const faded = updateLayerOpacity(recolored, 'layer-accent-rule', 0.65);

  const svgOut = composeSvgFromLayers({ ...doc, layers: faded });
  assert.ok(svgOut.includes('#10B981'));
  assert.ok(svgOut.includes('opacity="0.65"'));
});
