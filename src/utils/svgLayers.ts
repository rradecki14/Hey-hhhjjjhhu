export interface SvgTextNode {
  index: number;
  content: string;
}

export interface EditableSvgLayer {
  id: string;
  label: string;
  visible: boolean;
  opacity: number;
  primaryColor: string;
  texts: SvgTextNode[];
  innerContent: string;
  rawAttributes: string;
}

export interface ParsedSvgDocument {
  viewBox: string;
  preamble: string;
  layers: EditableSvgLayer[];
}

export interface SvgTemplate {
  id: string;
  name: string;
  description: string;
  svg: string;
}

export const STARTER_SVG_TEMPLATES: SvgTemplate[] = [
  {
    id: 'broadcast_lower_third',
    name: 'Broadcast Lower Third',
    description: 'Clean studio lower-third title bar with accent rule and metadata line.',
    svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1280 720">
  <g id="layer-backdrop" data-name="Backing Slate">
    <rect x="64" y="560" width="460" height="96" rx="8" fill="#0F172A" fill-opacity="0.88" />
    <rect x="64" y="560" width="460" height="96" rx="8" fill="none" stroke="#334155" stroke-width="1.5" />
  </g>
  <g id="layer-accent-rule" data-name="Accent Marker">
    <rect x="84" y="582" width="4" height="52" rx="2" fill="#3B82F6" />
  </g>
  <g id="layer-title-text" data-name="Headline Copy">
    <text x="106" y="606" fill="#F8FAFC" font-family="Plus Jakarta Sans, sans-serif" font-size="24" font-weight="700">Motion Mastered Reel</text>
  </g>
  <g id="layer-subtitle-text" data-name="Subhead Metadata">
    <text x="106" y="634" fill="#94A3B8" font-family="DM Sans, sans-serif" font-size="15" font-weight="500">60fps Stabilized · 1080p Studio Grade</text>
  </g>
</svg>`,
  },
  {
    id: 'cinematic_frame_hud',
    name: 'Director Frame Guides',
    description: 'Corner crop marks and crisp corner label for showreels and client proofs.',
    svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1280 720">
  <g id="layer-corner-guides" data-name="Safe Area Reticles">
    <path d="M48 88 L48 48 L88 48" fill="none" stroke="#E2E8F0" stroke-width="2" stroke-opacity="0.7" />
    <path d="M1192 48 L1232 48 L1232 88" fill="none" stroke="#E2E8F0" stroke-width="2" stroke-opacity="0.7" />
    <path d="M48 632 L48 672 L88 672" fill="none" stroke="#E2E8F0" stroke-width="2" stroke-opacity="0.7" />
    <path d="M1192 672 L1232 672 L1232 632" fill="none" stroke="#E2E8F0" stroke-width="2" stroke-opacity="0.7" />
  </g>
  <g id="layer-reel-label" data-name="Top Left Label">
    <text x="72" y="84" fill="#F8FAFC" font-family="JetBrains Mono, monospace" font-size="16" font-weight="600">DIRECTOR CUT · SCENE 04</text>
  </g>
  <g id="layer-grade-stamp" data-name="Bottom Right Stamp">
    <text x="1030" y="656" fill="#60A5FA" font-family="JetBrains Mono, monospace" font-size="15" font-weight="600">REC 60FPS · MASTER</text>
  </g>
</svg>`,
  },
  {
    id: 'studio_watermark',
    name: 'Editorial End Tag',
    description: 'Minimal upper-right editorial title tag with editable brand color.',
    svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1280 720">
  <g id="layer-badge-box" data-name="Tag Surface">
    <rect x="976" y="44" width="256" height="58" rx="6" fill="#0B0E14" fill-opacity="0.82" stroke="#3B82F6" stroke-width="1.5" />
  </g>
  <g id="layer-brand-mark" data-name="Brand Wordmark">
    <text x="1000" y="79" fill="#F8FAFC" font-family="Plus Jakarta Sans, sans-serif" font-size="19" font-weight="700">MOTIONCRAFT STUDIO</text>
  </g>
</svg>`,
  },
];

function decodeXmlEntities(text: string): string {
  return text
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}

function encodeXmlEntities(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function extractAttr(attrString: string, name: string): string | null {
  const regex = new RegExp(`\\b${name}\\s*=\\s*["']([^"']*)["']`, 'i');
  const match = attrString.match(regex);
  return match ? match[1] : null;
}

function extractPrimaryColor(xmlChunk: string): string {
  const fillMatch = xmlChunk.match(/\bfill\s*=\s*["'](#[0-9a-fA-F]{3,8})["']/i);
  if (fillMatch) return fillMatch[1];
  const strokeMatch = xmlChunk.match(/\bstroke\s*=\s*["'](#[0-9a-fA-F]{3,8})["']/i);
  if (strokeMatch) return strokeMatch[1];
  return '#3B82F6';
}

function extractTexts(innerXml: string): SvgTextNode[] {
  const results: SvgTextNode[] = [];
  const textRegex = /<text\b[^>]*>([\s\S]*?)<\/text>/gi;
  let match: RegExpExecArray | null;
  let idx = 0;
  while ((match = textRegex.exec(innerXml)) !== null) {
    const stripped = match[1].replace(/<[^>]+>/g, '').trim();
    results.push({
      index: idx++,
      content: decodeXmlEntities(stripped),
    });
  }
  return results;
}

/**
 * Extracts top-level <g> layers from an SVG string so users can inspect,
 * toggle, reorder, edit text copy, and restyle layer colors cleanly.
 */
export function parseSvgLayers(svgXml: string): ParsedSvgDocument {
  const cleaned = svgXml.trim();
  const svgOpenMatch = cleaned.match(/<svg\b([^>]*)>/i);
  const svgAttrs = svgOpenMatch ? svgOpenMatch[1] : '';
  const viewBox = extractAttr(svgAttrs, 'viewBox') ?? '0 0 1280 720';

  const openEnd = svgOpenMatch
    ? cleaned.indexOf(svgOpenMatch[0]) + svgOpenMatch[0].length
    : 0;
  const closeIdx = cleaned.lastIndexOf('</svg>');
  const body =
    closeIdx > openEnd ? cleaned.slice(openEnd, closeIdx) : cleaned.slice(openEnd);

  // Find balanced top-level <g>...</g> blocks
  const layers: EditableSvgLayer[] = [];
  const preambleParts: string[] = [];

  let cursor = 0;
  let layerIdx = 0;

  while (cursor < body.length) {
    const nextG = body.indexOf('<g', cursor);
    if (nextG === -1) {
      const tail = body.slice(cursor).trim();
      if (tail) preambleParts.push(tail);
      break;
    }

    // Ensure it's an actual <g> or <g ...> tag
    const afterG = body[nextG + 2];
    if (afterG && !/[\s>]/.test(afterG)) {
      cursor = nextG + 2;
      continue;
    }

    const leading = body.slice(cursor, nextG).trim();
    if (leading) {
      preambleParts.push(leading);
    }

    const openTagEnd = body.indexOf('>', nextG);
    if (openTagEnd === -1) break;

    const rawOpenTag = body.slice(nextG, openTagEnd + 1);
    const rawAttributes = body.slice(nextG + 2, openTagEnd).trim();

    // Self-closing <g ... />
    if (rawOpenTag.endsWith('/>')) {
      cursor = openTagEnd + 1;
      continue;
    }

    // Walk nested <g> tags to find the matching </g>
    let depth = 1;
    let scan = openTagEnd + 1;
    let endBlock = body.length;

    while (scan < body.length && depth > 0) {
      const nextOpen = body.indexOf('<g', scan);
      const nextClose = body.indexOf('</g>', scan);

      if (nextClose === -1) {
        break;
      }

      if (
        nextOpen !== -1 &&
        nextOpen < nextClose &&
        (!body[nextOpen + 2] || /[\s>]/.test(body[nextOpen + 2]))
      ) {
        const nestedTagEnd = body.indexOf('>', nextOpen);
        if (nestedTagEnd !== -1 && !body.slice(nextOpen, nestedTagEnd + 1).endsWith('/>')) {
          depth++;
        }
        scan = (nestedTagEnd !== -1 ? nestedTagEnd : nextOpen) + 1;
      } else {
        depth--;
        if (depth === 0) {
          endBlock = nextClose;
          scan = nextClose + 4;
          break;
        }
        scan = nextClose + 4;
      }
    }

    const innerContent = body.slice(openTagEnd + 1, endBlock);
    const id =
      extractAttr(rawAttributes, 'id') ?? `layer-${layerIdx + 1}`;
    const dataName =
      extractAttr(rawAttributes, 'data-name') ??
      extractAttr(rawAttributes, 'inkscape:label') ??
      extractAttr(rawAttributes, 'aria-label');
    const label =
      dataName ||
      id
        .replace(/^layer[-_]?/i, '')
        .replace(/[-_]+/g, ' ')
        .replace(/\b\w/g, (c) => c.toUpperCase()) ||
      `Layer ${layerIdx + 1}`;

    const displayAttr = extractAttr(rawAttributes, 'display');
    const opacityAttr = extractAttr(rawAttributes, 'opacity');
    const opacity = opacityAttr ? Math.min(1, Math.max(0, Number(opacityAttr))) : 1;

    layers.push({
      id,
      label,
      visible: displayAttr !== 'none',
      opacity: Number.isFinite(opacity) ? opacity : 1,
      primaryColor: extractPrimaryColor(innerContent),
      texts: extractTexts(innerContent),
      innerContent,
      rawAttributes,
    });

    layerIdx++;
    cursor = scan;
  }

  // Fallback: if the SVG had shapes outside any <g>, wrap body as a single layer
  if (layers.length === 0 && body.trim().length > 0) {
    layers.push({
      id: 'layer-1',
      label: 'Graphic Layer',
      visible: true,
      opacity: 1,
      primaryColor: extractPrimaryColor(body),
      texts: extractTexts(body),
      innerContent: body.trim(),
      rawAttributes: 'id="layer-1"',
    });
    preambleParts.length = 0;
  }

  return {
    viewBox,
    preamble: preambleParts.join('\n  '),
    layers,
  };
}

export function toggleLayerVisibility(
  layers: EditableSvgLayer[],
  layerId: string
): EditableSvgLayer[] {
  return layers.map((layer) =>
    layer.id === layerId ? { ...layer, visible: !layer.visible } : layer
  );
}

export function reorderLayer(
  layers: EditableSvgLayer[],
  layerId: string,
  direction: 'up' | 'down'
): EditableSvgLayer[] {
  const idx = layers.findIndex((l) => l.id === layerId);
  if (idx === -1) return layers;
  const targetIdx = direction === 'up' ? idx - 1 : idx + 1;
  if (targetIdx < 0 || targetIdx >= layers.length) return layers;

  const next = [...layers];
  const [moved] = next.splice(idx, 1);
  next.splice(targetIdx, 0, moved);
  return next;
}

export function updateLayerText(
  layers: EditableSvgLayer[],
  layerId: string,
  textIndex: number,
  newText: string
): EditableSvgLayer[] {
  return layers.map((layer) => {
    if (layer.id !== layerId) return layer;
    let currentIdx = 0;
    const updatedInner = layer.innerContent.replace(
      /(<text\b[^>]*>)([\s\S]*?)(<\/text>)/gi,
      (full, openTag: string, _inner: string, closeTag: string) => {
        if (currentIdx === textIndex) {
          currentIdx++;
          return `${openTag}${encodeXmlEntities(newText)}${closeTag}`;
        }
        currentIdx++;
        return full;
      }
    );

    return {
      ...layer,
      innerContent: updatedInner,
      texts: layer.texts.map((t) =>
        t.index === textIndex ? { ...t, content: newText } : t
      ),
    };
  });
}

export function updateLayerColor(
  layers: EditableSvgLayer[],
  layerId: string,
  newColor: string
): EditableSvgLayer[] {
  const safeColor = /^#[0-9a-fA-F]{3,8}$/.test(newColor) ? newColor : '#3B82F6';
  return layers.map((layer) => {
    if (layer.id !== layerId) return layer;
    const oldColor = layer.primaryColor;
    let updatedInner = layer.innerContent;

    if (oldColor && updatedInner.toLowerCase().includes(oldColor.toLowerCase())) {
      const escaped = oldColor.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      updatedInner = updatedInner.replace(new RegExp(escaped, 'gi'), safeColor);
    } else if (/\bfill\s*=\s*["']#[0-9a-fA-F]{3,8}["']/i.test(updatedInner)) {
      updatedInner = updatedInner.replace(
        /(\bfill\s*=\s*["'])#[0-9a-fA-F]{3,8}(["'])/i,
        `$1${safeColor}$2`
      );
    } else if (/\bstroke\s*=\s*["']#[0-9a-fA-F]{3,8}["']/i.test(updatedInner)) {
      updatedInner = updatedInner.replace(
        /(\bstroke\s*=\s*["'])#[0-9a-fA-F]{3,8}(["'])/i,
        `$1${safeColor}$2`
      );
    }

    return {
      ...layer,
      primaryColor: safeColor,
      innerContent: updatedInner,
    };
  });
}

export function updateLayerOpacity(
  layers: EditableSvgLayer[],
  layerId: string,
  opacity: number
): EditableSvgLayer[] {
  const clamped = Math.min(1, Math.max(0, Number.isFinite(opacity) ? opacity : 1));
  return layers.map((layer) =>
    layer.id === layerId ? { ...layer, opacity: clamped } : layer
  );
}

export function composeSvgFromLayers(doc: ParsedSvgDocument): string {
  const layerXml = doc.layers
    .map((layer) => {
      const cleanedAttrs = layer.rawAttributes
        .replace(/\bdisplay\s*=\s*["'][^"']*["']/gi, '')
        .replace(/\bopacity\s*=\s*["'][^"']*["']/gi, '')
        .trim();

      const attrs = [
        cleanedAttrs || `id="${layer.id}"`,
        !layer.visible ? 'display="none"' : '',
        layer.opacity < 0.999 ? `opacity="${layer.opacity.toFixed(2)}"` : '',
      ]
        .filter(Boolean)
        .join(' ');

      return `  <g ${attrs}>\n${layer.innerContent.trim()}\n  </g>`;
    })
    .join('\n');

  const preamble = doc.preamble ? `  ${doc.preamble}\n` : '';
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${doc.viewBox}">\n${preamble}${layerXml}\n</svg>`;
}
