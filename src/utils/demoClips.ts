export interface DemoClipSpec {
  id: 'alpine_drone' | 'urban_night' | 'product_orbit';
  title: string;
  durationSec: number;
  nativeFps: number;
  aspectRatio: '16:9';
  summary: string;
}

export const DEMO_CLIPS: DemoClipSpec[] = [
  {
    id: 'alpine_drone',
    title: 'Alpine Ridge Flyover',
    durationSec: 6,
    nativeFps: 18,
    aspectRatio: '16:9',
    summary: 'Handheld ridge pan with subtle wind shake and crisp mountain light.',
  },
  {
    id: 'urban_night',
    title: 'Harbor Night Tracking',
    durationSec: 6,
    nativeFps: 15,
    aspectRatio: '16:9',
    summary: 'Low-light waterfront tracking shot with mild sensor grain and motion judder.',
  },
  {
    id: 'product_orbit',
    title: 'Studio Lens Orbit',
    durationSec: 6,
    nativeFps: 20,
    aspectRatio: '16:9',
    summary: 'Tabletop product turntable orbit with specular highlights.',
  },
];

/**
 * Renders a deterministic, realistic motion frame at time `t` (in seconds).
 * When `simulateRawFlaws` is true, introduces realistic camera jitter, slight
 * 18fps stepped quantization, and softer contrast so Before/After comparisons
 * demonstrate real stabilization and temporal smoothing.
 */
export function renderDemoSceneFrame(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  clipId: DemoClipSpec['id'],
  timeSec: number,
  simulateRawFlaws: boolean
): { jitterX: number; jitterY: number } {
  const effectiveTime = simulateRawFlaws
    ? Math.floor(timeSec * 15) / 15 // choppy 15fps source judder
    : timeSec;

  // Deterministic handheld shake wave
  const rawJitterX =
    Math.sin(effectiveTime * 19.3) * 7.5 + Math.cos(effectiveTime * 31.7) * 3.8;
  const rawJitterY =
    Math.cos(effectiveTime * 16.1) * 6.0 + Math.sin(effectiveTime * 27.4) * 3.2;

  ctx.save();
  ctx.clearRect(0, 0, width, height);

  if (simulateRawFlaws) {
    ctx.translate(rawJitterX, rawJitterY);
  }

  const progress = (effectiveTime % 6) / 6;

  if (clipId === 'alpine_drone') {
    const sky = ctx.createLinearGradient(0, 0, 0, height * 0.68);
    sky.addColorStop(0, '#0F1E36');
    sky.addColorStop(0.55, '#2B4C7E');
    sky.addColorStop(1, '#E09F7D');
    ctx.fillStyle = sky;
    ctx.fillRect(-20, -20, width + 40, height + 40);

    // Sun glow
    const sunX = width * (0.28 + progress * 0.16);
    const sunY = height * (0.34 - Math.sin(progress * Math.PI) * 0.05);
    const sunGrad = ctx.createRadialGradient(sunX, sunY, 8, sunX, sunY, width * 0.25);
    sunGrad.addColorStop(0, 'rgba(255, 240, 210, 0.95)');
    sunGrad.addColorStop(0.25, 'rgba(248, 180, 120, 0.45)');
    sunGrad.addColorStop(1, 'rgba(248, 180, 120, 0)');
    ctx.fillStyle = sunGrad;
    ctx.fillRect(0, 0, width, height);

    // Distant mountain ridge (parallax 1)
    const pan1 = -progress * 90;
    ctx.fillStyle = '#1E293B';
    ctx.beginPath();
    ctx.moveTo(-40, height + 40);
    for (let i = 0; i <= 12; i++) {
      const px = pan1 + (i / 11) * (width + 180) - 40;
      const py =
        height * 0.46 +
        Math.sin(i * 1.4 + 0.5) * height * 0.11 +
        Math.cos(i * 2.7) * height * 0.04;
      ctx.lineTo(px, py);
    }
    ctx.lineTo(width + 140, height + 40);
    ctx.closePath();
    ctx.fill();

    // Midground sunlit peaks (parallax 2)
    const pan2 = -progress * 170;
    ctx.fillStyle = '#131C2B';
    ctx.beginPath();
    ctx.moveTo(-40, height + 40);
    for (let i = 0; i <= 10; i++) {
      const px = pan2 + (i / 9) * (width + 260) - 40;
      const py =
        height * 0.58 +
        Math.cos(i * 1.7) * height * 0.1 +
        Math.sin(i * 3.1) * height * 0.03;
      ctx.lineTo(px, py);
    }
    ctx.lineTo(width + 220, height + 40);
    ctx.closePath();
    ctx.fill();

    // Foreground gliding mist ribbon
    ctx.fillStyle = 'rgba(226, 232, 240, 0.12)';
    for (let b = 0; b < 4; b++) {
      const rx = ((progress * 320 + b * 290) % (width + 400)) - 200;
      const ry = height * (0.64 + b * 0.06);
      ctx.beginPath();
      ctx.ellipse(rx, ry, width * 0.22, height * 0.035, 0, 0, Math.PI * 2);
      ctx.fill();
    }

    // Crisp foreground pine silhouettes (parallax 3)
    const pan3 = -progress * 280;
    ctx.fillStyle = '#090D14';
    for (let t = 0; t < 26; t++) {
      const tx = ((pan3 + t * 72) % (width + 200) + width + 200) % (width + 200) - 80;
      const th = height * (0.16 + (t % 4) * 0.035);
      ctx.beginPath();
      ctx.moveTo(tx, height + 40);
      ctx.lineTo(tx + 22, height - th);
      ctx.lineTo(tx + 44, height + 40);
      ctx.closePath();
      ctx.fill();
    }
  } else if (clipId === 'urban_night') {
    const bg = ctx.createLinearGradient(0, 0, 0, height);
    bg.addColorStop(0, '#070B14');
    bg.addColorStop(0.58, '#101827');
    bg.addColorStop(1, '#05080F');
    ctx.fillStyle = bg;
    ctx.fillRect(-20, -20, width + 40, height + 40);

    // Skyline buildings moving smoothly across frame
    const pan = -progress * 210;
    for (let b = 0; b < 18; b++) {
      const bx = ((pan + b * 105) % (width + 320) + width + 320) % (width + 320) - 120;
      const bw = 64 + (b % 3) * 24;
      const bh = height * (0.24 + ((b * 37) % 10) * 0.025);
      const by = height * 0.58 - bh;
      ctx.fillStyle = b % 2 === 0 ? '#111827' : '#0F172A';
      ctx.fillRect(bx, by, bw, bh);

      // Lit window grid
      ctx.fillStyle = b % 3 === 0 ? 'rgba(96, 165, 250, 0.55)' : 'rgba(251, 191, 36, 0.45)';
      for (let wy = by + 12; wy < height * 0.56; wy += 18) {
        for (let wx = bx + 10; wx < bx + bw - 12; wx += 14) {
          if (((wx + wy + b) % 5) !== 0) {
            ctx.fillRect(wx, wy, 6, 8);
          }
        }
      }
    }

    // Waterfront reflection strip
    ctx.fillStyle = '#080D17';
    ctx.fillRect(-20, height * 0.58, width + 40, height * 0.44);

    // Passing harbor boat with headlight trail
    const boatX = width * (0.15 + progress * 0.72);
    const boatY = height * 0.67 + Math.sin(effectiveTime * 3.1) * 3;
    ctx.fillStyle = '#E2E8F0';
    ctx.beginPath();
    ctx.moveTo(boatX - 42, boatY);
    ctx.lineTo(boatX + 46, boatY);
    ctx.lineTo(boatX + 28, boatY + 14);
    ctx.lineTo(boatX - 28, boatY + 14);
    ctx.closePath();
    ctx.fill();

    // Water light reflections
    for (let r = 0; r < 14; r++) {
      const rx = ((pan * 1.15 + r * 115) % (width + 200) + width + 200) % (width + 200) - 80;
      const alpha = 0.22 + 0.14 * Math.sin(effectiveTime * 4 + r);
      ctx.fillStyle = r % 2 === 0 ? `rgba(59, 130, 246, ${alpha})` : `rgba(245, 158, 11, ${alpha})`;
      ctx.fillRect(rx, height * 0.61 + (r % 4) * 18, 42, 3);
    }
  } else {
    // product_orbit
    const studioBg = ctx.createRadialGradient(
      width * 0.5,
      height * 0.45,
      40,
      width * 0.5,
      height * 0.5,
      width * 0.65
    );
    studioBg.addColorStop(0, '#1E293B');
    studioBg.addColorStop(1, '#090C12');
    ctx.fillStyle = studioBg;
    ctx.fillRect(-20, -20, width + 40, height + 40);

    // Orbiting camera angle over sleek metallic cinema lens
    const angle = progress * Math.PI * 2;
    const cx = width * 0.5 + Math.sin(angle) * 65;
    const cy = height * 0.5 + Math.cos(angle * 0.5) * 14;

    // Pedestal disc
    ctx.fillStyle = '#0F172A';
    ctx.beginPath();
    ctx.ellipse(cx, cy + 122, 195, 38, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.35)';
    ctx.lineWidth = 2;
    ctx.stroke();

    // Rotating lens barrel rings
    const ringShift = Math.sin(angle) * 28;
    ctx.fillStyle = '#1E293B';
    ctx.fillRect(cx - 120 + ringShift * 0.2, cy - 82, 240, 175);
    ctx.strokeStyle = '#475569';
    ctx.strokeRect(cx - 120 + ringShift * 0.2, cy - 82, 240, 175);

    // Glass front element
    const glass = ctx.createRadialGradient(
      cx + ringShift * 0.55 - 18,
      cy - 18,
      12,
      cx + ringShift * 0.55,
      cy,
      96
    );
    glass.addColorStop(0, '#93C5FD');
    glass.addColorStop(0.45, '#1D4ED8');
    glass.addColorStop(0.85, '#0F172A');
    glass.addColorStop(1, '#020617');
    ctx.fillStyle = glass;
    ctx.beginPath();
    ctx.arc(cx + ringShift * 0.55, cy, 86, 0, Math.PI * 2);
    ctx.fill();

    // Specular sweep
    ctx.fillStyle = 'rgba(255, 255, 255, 0.35)';
    ctx.beginPath();
    ctx.ellipse(
      cx + ringShift * 0.55 - 28,
      cy - 30,
      26,
      10,
      -0.6,
      0,
      Math.PI * 2
    );
    ctx.fill();
  }

  // Subtle compression grain on raw simulated footage
  if (simulateRawFlaws) {
    ctx.fillStyle = 'rgba(255, 255, 255, 0.035)';
    for (let g = 0; g < 180; g++) {
      const gx = ((g * 173 + Math.floor(effectiveTime * 37) * 53) % width);
      const gy = ((g * 97 + Math.floor(effectiveTime * 29) * 41) % height);
      ctx.fillRect(gx, gy, 2, 2);
    }
  }

  ctx.restore();

  return { jitterX: rawJitterX, jitterY: rawJitterY };
}
