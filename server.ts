import 'dotenv/config';
import express, { type Request, type Response } from 'express';
import http from 'node:http';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import crypto from 'node:crypto';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import multer from 'multer';
import {
  buildFfmpegMasteringFilter,
  getResolutionDimensions,
  normalizeSettings,
} from './src/utils/videoMath';

const execFileAsync = promisify(execFile);
import {
  GoogleGenAI,
  ImageTask,
  ThinkingLevel,
  Type,
} from '@google/genai';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.DEFAULT_APP_PORT) || 3000;

const JOB_ID_RE = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;

function getJobDir(jobId: string): string | null {
  if (!JOB_ID_RE.test(jobId)) return null;
  return path.join(os.tmpdir(), `motioncraft-job-${jobId}`);
}

interface MasterJobState {
  status: 'processing' | 'done' | 'error';
  progressPct: number;
  stage: string;
  size?: number;
  durationSec?: number;
  targetFps?: number;
  error?: string;
  child?: ReturnType<typeof spawn>;
}

const masterJobs = new Map<string, MasterJobState>();

function formatFfmpegError(err: unknown, fallback: string): string {
  if (err && typeof err === 'object') {
    const anyErr = err as { stderr?: string; message?: string };
    const stderrLines = (anyErr.stderr || '')
      .trim()
      .split('\n')
      .filter(Boolean);
    if (stderrLines.length > 0) {
      return stderrLines.slice(-2).join(' | ');
    }
    if (anyErr.message) return anyErr.message;
  }
  return fallback;
}

async function runFfmpegMp4Encode(
  inputPath: string,
  outputPath: string,
  targetFps: number,
  isMjpeg: boolean,
  fastPreset = false
): Promise<void> {
  const preset = fastPreset ? 'ultrafast' : 'veryfast';
  const ffmpegArgs = isMjpeg
    ? [
        '-y',
        '-nostdin',
        '-threads',
        '0',
        '-framerate',
        String(targetFps),
        '-f',
        'mjpeg',
        '-i',
        inputPath,
        '-vf',
        'scale=trunc(iw/2)*2:trunc(ih/2)*2',
        '-r',
        String(targetFps),
        '-c:v',
        'libx264',
        '-preset',
        preset,
        '-crf',
        '19',
        '-pix_fmt',
        'yuv420p',
        '-movflags',
        '+faststart',
        '-an',
        outputPath,
      ]
    : [
        '-y',
        '-nostdin',
        '-threads',
        '0',
        '-i',
        inputPath,
        '-vf',
        `fps=${targetFps},scale=trunc(iw/2)*2:trunc(ih/2)*2`,
        '-r',
        String(targetFps),
        '-vsync',
        'cfr',
        '-c:v',
        'libx264',
        '-preset',
        preset,
        '-crf',
        '19',
        '-pix_fmt',
        'yuv420p',
        '-movflags',
        '+faststart',
        '-an',
        outputPath,
      ];

  await execFileAsync('ffmpeg', ffmpegArgs, {
    timeout: 600_000,
    maxBuffer: 20 * 1024 * 1024,
  });
}

async function sweepStaleJobs(): Promise<void> {
  try {
    const entries = await fs.promises.readdir(os.tmpdir(), { withFileTypes: true });
    const cutoff = Date.now() - 4 * 60 * 60 * 1000;
    for (const entry of entries) {
      if (!entry.isDirectory() || !entry.name.startsWith('motioncraft-job-')) {
        continue;
      }
      const jobId = entry.name.replace(/^motioncraft-job-/, '');
      if (masterJobs.get(jobId)?.status === 'processing') {
        continue;
      }
      const fullPath = path.join(os.tmpdir(), entry.name);
      const stat = await fs.promises.stat(fullPath).catch(() => null);
      if (stat && stat.mtimeMs < cutoff) {
        await fs.promises.rm(fullPath, { recursive: true, force: true }).catch(() => {});
      }
    }
  } catch {
    // ignore cleanup failures
  }
}

function requireApiKey(): string {
  const key = process.env.GEMINI_API_KEY?.trim();
  if (!key || key === 'MY_GEMINI_API_KEY') {
    throw new Error(
      'GEMINI_API_KEY is not configured. Please add a valid key in Settings > Secrets.'
    );
  }
  return key;
}

function createClients() {
  const apiKey = requireApiKey();

  const ai = new GoogleGenAI({
    apiKey,
    httpOptions: {
      timeout: 300_000,
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });

  const imageBetaAi = new GoogleGenAI({
    apiKey,
    httpOptions: {
      apiVersion: 'v1beta',
      timeout: 300_000,
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });

  const decisionsAi = new GoogleGenAI({
    apiKey,
    apiVersion: 'v1beta',
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });

  return { ai, imageBetaAi, decisionsAi };
}

function extractApiError(err: unknown): { status: number; message: string } {
  if (err && typeof err === 'object') {
    const anyErr = err as {
      status?: number;
      statusCode?: number;
      message?: string;
      error?: { message?: string; code?: number };
    };
    const rawMsg =
      anyErr.error?.message || anyErr.message || 'Upstream AI request failed.';
    const status =
      anyErr.status ||
      anyErr.statusCode ||
      anyErr.error?.code ||
      (rawMsg.includes('GEMINI_API_KEY') ? 400 : 500);

    if (
      status === 403 ||
      rawMsg.includes('PERMISSION_DENIED') ||
      rawMsg.includes('API_KEY_INVALID')
    ) {
      return {
        status: 403,
        message:
          'API key rejected or lacks permissions. Verify your GEMINI_API_KEY in Settings > Secrets.',
      };
    }
    if (status === 429 || rawMsg.includes('RESOURCE_EXHAUSTED')) {
      return {
        status: 429,
        message:
          'Quota exceeded or paid API key required for this model. Select a billing-enabled API key in Settings > Secrets.',
      };
    }
    return {
      status: status >= 400 && status < 600 ? status : 500,
      message: rawMsg,
    };
  }
  return { status: 500, message: 'Unexpected server error.' };
}

function stripDataUrlPrefix(input: string): {
  base64: string;
  mimeType: string;
} {
  const match = input.match(/^data:([^;]+);base64,(.+)$/);
  if (match) {
    return { mimeType: match[1], base64: match[2] };
  }
  return { mimeType: 'image/png', base64: input };
}

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 250 * 1024 * 1024, // 250MB max upload for full-length frame streams
  },
});

async function startServer() {
  const app = express();
  const httpServer = http.createServer(app);
  httpServer.requestTimeout = 900_000;
  httpServer.keepAliveTimeout = 120_000;
  httpServer.headersTimeout = 125_000;
  app.use(express.json({ limit: '25mb' }));

  app.get('/api/health', (_req: Request, res: Response) => {
    res.json({ ok: true, service: 'MotionCraft Studio' });
  });

  // 1. AI Video Enhancement, Motion Smoothing & Quality Upscaling (gemini-omni-1.2-flash)
  app.post(
    '/api/video/enhance',
    upload.single('video'),
    async (req: Request, res: Response) => {
      try {
        const { ai } = createClients();

        const promptText =
          typeof req.body?.prompt === 'string' && req.body.prompt.trim()
            ? req.body.prompt.trim()
            : 'Enhance video quality, smooth all camera and subject motion to fluid 60fps optical flow, eliminate shake and micro-judder, sharpen fine details, reduce compression noise, and apply balanced cinematic color grading.';

        const aspectRatio =
          req.body?.aspectRatio === '9:16' ? '9:16' : '16:9';
        const resolution =
          req.body?.resolution === '4k' ||
          req.body?.resolution === '1080p' ||
          req.body?.resolution === '720p' ||
          req.body?.resolution === '360p'
            ? req.body.resolution
            : '1080p';

        const durationRaw = Number(req.body?.durationSec ?? 5);
        const durationNum = Number.isFinite(durationRaw)
          ? Math.min(15, Math.max(3, Math.round(durationRaw)))
          : 5;
        const duration = `${durationNum}s`;

        const previousInteractionId =
          typeof req.body?.previousInteractionId === 'string' &&
          req.body.previousInteractionId.trim()
            ? req.body.previousInteractionId.trim()
            : undefined;

        let input:
          | string
          | Array<
              | { type: 'text'; text: string }
              | { type: 'image'; mime_type: string; data: string }
              | { type: 'video'; uri: string }
            >;

        if (previousInteractionId) {
          input = promptText;
        } else if (req.file) {
          const mimeType = req.file.mimetype || 'video/mp4';
          const videoBlob = new Blob([new Uint8Array(req.file.buffer)], {
            type: mimeType,
          });
          let videoFile = await ai.files.upload({
            file: videoBlob,
            config: { mimeType },
          });

          const deadline = Date.now() + 180_000;
          while (videoFile.state === 'PROCESSING') {
            if (Date.now() > deadline) {
              throw new Error('Timed out waiting for uploaded video processing.');
            }
            await new Promise((resolve) => setTimeout(resolve, 4000));
            videoFile = await ai.files.get({ name: videoFile.name || '' });
          }

          if (videoFile.state === 'FAILED' || !videoFile.uri) {
            throw new Error('Uploaded video processing failed on Files API.');
          }

          input = [
            { type: 'video', uri: videoFile.uri },
            { type: 'text', text: promptText },
          ];
        } else if (
          typeof req.body?.startFrameDataUrl === 'string' &&
          typeof req.body?.endFrameDataUrl === 'string' &&
          req.body.startFrameDataUrl.length > 0 &&
          req.body.endFrameDataUrl.length > 0
        ) {
          const startFrame = stripDataUrlPrefix(req.body.startFrameDataUrl);
          const endFrame = stripDataUrlPrefix(req.body.endFrameDataUrl);
          input = [
            {
              type: 'image',
              mime_type: startFrame.mimeType,
              data: startFrame.base64,
            },
            {
              type: 'image',
              mime_type: endFrame.mimeType,
              data: endFrame.base64,
            },
            { type: 'text', text: promptText },
          ];
        } else if (
          typeof req.body?.frameDataUrl === 'string' &&
          req.body.frameDataUrl.length > 0
        ) {
          const { base64, mimeType } = stripDataUrlPrefix(
            req.body.frameDataUrl
          );
          input = [
            { type: 'image', mime_type: mimeType, data: base64 },
            { type: 'text', text: promptText },
          ];
        } else {
          input = promptText;
        }

        const interaction = await ai.interactions.create(
          {
            model: 'gemini-omni-1.2-flash',
            ...(previousInteractionId
              ? { previous_interaction_id: previousInteractionId }
              : {}),
            input,
            background: false,
            store: true,
            stream: false,
            response_format: {
              type: 'video',
              aspect_ratio: aspectRatio,
              duration,
              resolution,
            },
          },
          { timeout: 300_000 }
        );

        const videoPart = interaction.output_video;
        if (!videoPart || (!videoPart.data && !videoPart.uri)) {
          throw new Error(
            'No video output was returned by gemini-omni-1.2-flash.'
          );
        }

        const mimeType = videoPart.mime_type || 'video/mp4';
        const videoDataUrl = videoPart.data
          ? `data:${mimeType};base64,${videoPart.data}`
          : undefined;

        res.json({
          interactionId: interaction.id,
          mimeType,
          videoDataUrl,
          videoUri: videoPart.uri,
          resolution,
          duration,
        });
      } catch (err) {
        const { status, message } = extractApiError(err);
        res.status(status).json({ error: message });
      }
    }
  );

  // 1b. AI Optical-Flow Motion Interpolation & Quality Mastering (gemini-omni-1.2-flash)
  app.post(
    '/api/video/interpolate',
    upload.single('video'),
    async (req: Request, res: Response) => {
      try {
        const { ai } = createClients();

        const targetFps =
          req.body?.targetFps === '120fps'
            ? '120fps'
            : req.body?.targetFps === '30fps'
              ? '30fps'
              : '60fps';
        const sharpness = Number(req.body?.sharpness ?? 50);
        const denoise = Number(req.body?.denoise ?? 35);
        const autoColor = req.body?.autoColorOptimize !== 'false' && req.body?.autoColorOptimize !== false;
        const resolution =
          req.body?.resolution === '4k' ||
          req.body?.resolution === '1080p' ||
          req.body?.resolution === '720p'
            ? req.body.resolution
            : '1080p';
        const aspectRatio =
          req.body?.aspectRatio === '9:16' ? '9:16' : '16:9';
        const durationRaw = Number(req.body?.durationSec ?? 6);
        const durationNum = Number.isFinite(durationRaw)
          ? Math.min(10, Math.max(3, Math.round(durationRaw)))
          : 6;

        const interpolationPrompt = [
          `Perform AI optical-flow motion interpolation at fluid ${targetFps} so every camera pan and moving subject glides smoothly with zero judder, zero frame stepping, and locked temporal stabilization.`,
          sharpness > 20
            ? `Sharpen fine micro-details and edge clarity (level ${sharpness}/100) without haloing.`
            : '',
          denoise > 15
            ? `Suppress sensor noise and compression artifacts cleanly (level ${denoise}/100) while preserving texture.`
            : '',
          autoColor
            ? 'Optimize dynamic range, shadow/highlight balance, and natural color vibrance for broadcast delivery.'
            : '',
        ]
          .filter(Boolean)
          .join(' ');

        let input:
          | string
          | Array<
              | { type: 'text'; text: string }
              | { type: 'image'; mime_type: string; data: string }
              | { type: 'video'; uri: string }
            >;

        if (req.file) {
          const mimeType = req.file.mimetype || 'video/mp4';
          const videoBlob = new Blob([new Uint8Array(req.file.buffer)], {
            type: mimeType,
          });
          let videoFile = await ai.files.upload({
            file: videoBlob,
            config: { mimeType },
          });

          const deadline = Date.now() + 180_000;
          while (videoFile.state === 'PROCESSING') {
            if (Date.now() > deadline) {
              throw new Error('Timed out waiting for uploaded video processing.');
            }
            await new Promise((resolve) => setTimeout(resolve, 4000));
            videoFile = await ai.files.get({ name: videoFile.name || '' });
          }

          if (videoFile.state === 'FAILED' || !videoFile.uri) {
            throw new Error('Uploaded video processing failed on Files API.');
          }

          input = [
            { type: 'video', uri: videoFile.uri },
            { type: 'text', text: interpolationPrompt },
          ];
        } else if (
          typeof req.body?.startFrameDataUrl === 'string' &&
          typeof req.body?.endFrameDataUrl === 'string' &&
          req.body.startFrameDataUrl.length > 0 &&
          req.body.endFrameDataUrl.length > 0
        ) {
          const startFrame = stripDataUrlPrefix(req.body.startFrameDataUrl);
          const endFrame = stripDataUrlPrefix(req.body.endFrameDataUrl);
          input = [
            {
              type: 'image',
              mime_type: startFrame.mimeType,
              data: startFrame.base64,
            },
            {
              type: 'image',
              mime_type: endFrame.mimeType,
              data: endFrame.base64,
            },
            { type: 'text', text: interpolationPrompt },
          ];
        } else if (
          typeof req.body?.frameDataUrl === 'string' &&
          req.body.frameDataUrl.length > 0
        ) {
          const frame = stripDataUrlPrefix(req.body.frameDataUrl);
          input = [
            { type: 'image', mime_type: frame.mimeType, data: frame.base64 },
            { type: 'text', text: interpolationPrompt },
          ];
        } else {
          input = interpolationPrompt;
        }

        const interaction = await ai.interactions.create(
          {
            model: 'gemini-omni-1.2-flash',
            input,
            background: false,
            store: true,
            stream: false,
            response_format: {
              type: 'video',
              aspect_ratio: aspectRatio,
              duration: `${durationNum}s`,
              resolution,
            },
          },
          { timeout: 300_000 }
        );

        const videoPart = interaction.output_video;
        if (!videoPart || (!videoPart.data && !videoPart.uri)) {
          throw new Error(
            'No interpolated video output returned by gemini-omni-1.2-flash.'
          );
        }

        const mimeType = videoPart.mime_type || 'video/mp4';
        const videoDataUrl = videoPart.data
          ? `data:${mimeType};base64,${videoPart.data}`
          : undefined;

        res.json({
          interactionId: interaction.id,
          mimeType,
          videoDataUrl,
          videoUri: videoPart.uri,
          resolution,
          duration: `${durationNum}s`,
          targetFps,
        });
      } catch (err) {
        const { status, message } = extractApiError(err);
        res.status(status).json({ error: message });
      }
    }
  );

  // 2. Nano Banana 3 Editable Layered SVG Generation (v1beta)
  app.post('/api/layers/generate', async (req: Request, res: Response) => {
    try {
      const { imageBetaAi } = createClients();
      const prompt =
        typeof req.body?.prompt === 'string' && req.body.prompt.trim()
          ? req.body.prompt.trim()
          : 'Create a clean, modern broadcast lower-third video overlay with distinct <g> layers for backing panel, accent line, main title text, and subtitle text.';

      const aspectRatio =
        typeof req.body?.aspectRatio === 'string' && req.body.aspectRatio.trim()
          ? req.body.aspectRatio.trim()
          : '16:9';

      const response = await imageBetaAi.models.generateContent({
        model: 'gemini-nano-banana-3',
        contents: {
          parts: [
            {
              text: `${prompt}\nOrganize graphics into clean, semantic top-level <g id="..." data-name="..."> layers with crisp <text> elements and high-contrast vector shapes suited for video overlay compositing.`,
            },
          ],
        },
        config: {
          imageConfig: {
            task: ImageTask.SVG_LAYERING,
            aspectRatio,
          },
          thinkingConfig: {
            thinkingLevel: ThinkingLevel.MEDIUM,
          },
        },
      });

      let svgXml = '';
      let previewDataUrl = '';

      for (const part of response.candidates?.[0]?.content?.parts ?? []) {
        if (part.thought) continue;
        if (part.inlineData?.data) {
          const mime = part.inlineData.mimeType || 'image/png';
          if (mime === 'image/svg+xml') {
            svgXml = Buffer.from(part.inlineData.data, 'base64').toString(
              'utf-8'
            );
          } else if (mime.startsWith('image/')) {
            previewDataUrl = `data:${mime};base64,${part.inlineData.data}`;
          }
        }
      }

      if (!svgXml) {
        throw new Error(
          'Nano Banana 3 did not return an image/svg+xml layered vector part.'
        );
      }

      res.json({ svgXml, previewDataUrl });
    } catch (err) {
      const { status, message } = extractApiError(err);
      res.status(status).json({ error: message });
    }
  });

  // 3. Nano Banana 3 Keyframe Upscaler (2K / 4K)
  app.post('/api/frames/upscale', async (req: Request, res: Response) => {
    try {
      const { imageBetaAi } = createClients();
      const frameDataUrl = req.body?.frameDataUrl;
      if (typeof frameDataUrl !== 'string' || !frameDataUrl.trim()) {
        res.status(400).json({ error: 'frameDataUrl is required.' });
        return;
      }

      const imageSize = req.body?.imageSize === '4K' ? '4K' : '2K';
      const { base64, mimeType } = stripDataUrlPrefix(frameDataUrl);

      const response = await imageBetaAi.models.generateContent({
        model: 'gemini-nano-banana-3',
        contents: {
          parts: [
            {
              inlineData: {
                data: base64,
                mimeType,
              },
            },
          ],
        },
        config: {
          imageConfig: {
            task: ImageTask.UPSCALE,
            imageSize,
          },
        },
      });

      let upscaledDataUrl = '';
      for (const part of response.candidates?.[0]?.content?.parts ?? []) {
        if (part.thought) continue;
        if (part.inlineData?.data) {
          const mime = part.inlineData.mimeType || 'image/png';
          upscaledDataUrl = `data:${mime};base64,${part.inlineData.data}`;
          break;
        }
      }

      if (!upscaledDataUrl) {
        throw new Error('Upscale returned no image data.');
      }

      res.json({ upscaledDataUrl, imageSize });
    } catch (err) {
      const { status, message } = extractApiError(err);
      res.status(status).json({ error: message });
    }
  });

  // 4. Calibrated Video Quality & Motion Audit (gemini-decision-1 via Decisions API)
  app.post('/api/audit', async (req: Request, res: Response) => {
    try {
      const { decisionsAi } = createClients();
      const frameDataUrl = req.body?.frameDataUrl;
      const metadata = req.body?.metadata ?? {};

      const inputBlocks: Array<
        | { type: 'text'; text: string }
        | {
            type: 'image';
            data: string;
            mime_type: string;
            resolution: 'low' | 'medium' | 'high';
          }
      > = [
        {
          type: 'text',
          text: `Video mastering telemetry and settings:\n${JSON.stringify(metadata)}\n`,
        },
      ];

      if (typeof frameDataUrl === 'string' && frameDataUrl.trim()) {
        const { base64, mimeType } = stripDataUrlPrefix(frameDataUrl);
        inputBlocks.push({
          type: 'image',
          data: base64,
          mime_type: mimeType === 'image/png' ? 'image/png' : 'image/jpeg',
          resolution: 'medium',
        });
      }

      const fluidityCriteria = [
        'Severe judder or shaky handheld motion',
        'Noticeable frame choppiness or micro-shake',
        'Acceptable baseline motion with slight jitter',
        'Smooth stabilized motion suitable for web',
        'Silky cinema-grade fluid 60fps motion',
      ];
      const clarityCriteria = [
        'Heavily compressed, soft, or noisy image',
        'Visible macroblocking or soft edges',
        'Clean standard definition detail',
        'Crisp 1080p mastering sharpness',
        'Ultra-clean 4K razor-sharp clarity',
      ];
      const colorCriteria = [
        'Crushed shadows or blown highlights',
        'Flat or mismatched color balance',
        'Balanced natural exposure',
        'Rich broadcast contrast and vibrance',
        'Reference cinema dynamic range',
      ];

      const result = await decisionsAi.decisions.create({
        model: 'gemini-decision-1',
        input: inputBlocks,
        questions: {
          needs_stabilization: {
            type: 'noul',
            instructions:
              'Given the clip metadata, settings, and frame, does this video require stronger motion smoothing or stabilization?',
            criteria: {
              true_description:
                'Temporal smoothing or stabilization is low or clip shows motion jitter.',
              false_description:
                'Motion smoothing and stabilization are already well-tuned.',
            },
          },
          needs_upscale: {
            type: 'noul',
            instructions:
              'Would this frame benefit from higher sharpness, denoise, or 4K detail reconstruction?',
            criteria: {
              true_description:
                'Resolution is below 4K or frame shows softness/noise needing enhancement.',
              false_description:
                'Detail reconstruction and resolution are already optimal.',
            },
          },
          recommended_preset: {
            type: 'choice',
            instructions:
              'Which mastering preset best fits this video clip and current parameters?',
            criteria: {
              cinematic_smooth:
                'Smooth 60fps optical flow with balanced film contrast.',
              sports_60fps:
                'Fast motion lock with crisp edges and strong stabilization.',
              lowlight_restore:
                'Heavy denoise, exposure lift, and temporal grain smoothing.',
              crisp_4k_upscale:
                'High sharpness reconstruction and 4K mastering output.',
            },
          },
          motion_fluidity: {
            type: 'score',
            instructions:
              'Rate the expected motion fluidity given the FPS mode, temporal smoothing, and stabilization.',
            criteria: fluidityCriteria,
          },
          visual_clarity: {
            type: 'score',
            instructions:
              'Rate the visual clarity and edge crispness of this frame and settings.',
            criteria: clarityCriteria,
          },
          color_balance: {
            type: 'score',
            instructions:
              'Rate the exposure, contrast, and color vibrance balance.',
            criteria: colorCriteria,
          },
        },
      });

      if (!result.answers) {
        throw new Error(
          'Decisions API returned no answers (content may have been filtered).'
        );
      }

      const {
        needs_stabilization,
        needs_upscale,
        recommended_preset,
        motion_fluidity,
        visual_clarity,
        color_balance,
      } = result.answers;

      res.json({
        needsStabilization:
          needs_stabilization?.type === 'noul'
            ? {
                probability: needs_stabilization.noul,
                confidence: needs_stabilization.confidence,
              }
            : null,
        needsUpscale:
          needs_upscale?.type === 'noul'
            ? {
                probability: needs_upscale.noul,
                confidence: needs_upscale.confidence,
              }
            : null,
        recommendedPreset:
          recommended_preset?.type === 'choice'
            ? {
                choice: recommended_preset.choice,
                confidence: recommended_preset.confidence,
                probabilities: recommended_preset.probabilities,
              }
            : null,
        rubrics: {
          motionFluidity:
            motion_fluidity?.type === 'score'
              ? {
                  score: motion_fluidity.score,
                  max: fluidityCriteria.length - 1,
                  confidence: motion_fluidity.confidence,
                  legend: motion_fluidity.legend,
                }
              : null,
          visualClarity:
            visual_clarity?.type === 'score'
              ? {
                  score: visual_clarity.score,
                  max: clarityCriteria.length - 1,
                  confidence: visual_clarity.confidence,
                  legend: visual_clarity.legend,
                }
              : null,
          colorBalance:
            color_balance?.type === 'score'
              ? {
                  score: color_balance.score,
                  max: colorCriteria.length - 1,
                  confidence: color_balance.confidence,
                  legend: color_balance.legend,
                }
              : null,
        },
      });
    } catch (err) {
      const { status, message } = extractApiError(err);
      res.status(status).json({ error: message });
    }
  });

  // 5. Deep Restoration & Motion Engineering Plan (gemini-4-carbon + ThinkingLevel.HIGH)
  app.post('/api/analyze-deep', async (req: Request, res: Response) => {
    try {
      const { ai } = createClients();
      const goal =
        typeof req.body?.goal === 'string' && req.body.goal.trim()
          ? req.body.goal.trim()
          : 'Eliminate camera jitter, interpolate motion to 60fps smooth flow, and maximize crisp detail for export.';
      const currentSettings = req.body?.settings ?? {};
      const frameDataUrl = req.body?.frameDataUrl;

      const parts: Array<
        | { text: string }
        | { inlineData: { data: string; mimeType: string } }
      > = [];

      if (typeof frameDataUrl === 'string' && frameDataUrl.trim()) {
        const { base64, mimeType } = stripDataUrlPrefix(frameDataUrl);
        parts.push({
          inlineData: { data: base64, mimeType },
        });
      }

      parts.push({
        text: `User enhancement objective: "${goal}"\nCurrent studio settings: ${JSON.stringify(currentSettings)}\nAnalyze the frame and settings thoroughly, then return an optimal motion-smoothing and quality restoration engineering plan.`,
      });

      const response = await ai.models.generateContent({
        model: 'gemini-4-carbon',
        contents: { parts },
        config: {
          thinkingConfig: {
            thinkingLevel: ThinkingLevel.HIGH,
          },
          systemInstruction:
            'You are a senior motion picture finishing engineer and optical flow specialist. Diagnose motion artifacts, stabilization needs, sharpness/denoise trade-offs, and color grading, and output exact calibrated parameters.',
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              diagnosis: {
                type: Type.STRING,
                description:
                  'Concise technical diagnosis of motion smoothness, noise, and clarity.',
              },
              motionStrategy: {
                type: Type.STRING,
                description:
                  'Detailed explanation of how temporal smoothing, stabilization, and frame rate interpolation work together here.',
              },
              recommendedPreset: {
                type: Type.STRING,
                description:
                  'One of: cinematic_smooth, sports_60fps, lowlight_restore, crisp_4k_upscale',
              },
              suggestedPrompt: {
                type: Type.STRING,
                description:
                  'Precision prompt ready to pass to the video enhancement model.',
              },
              recommendedSettings: {
                type: Type.OBJECT,
                properties: {
                  temporalSmoothing: { type: Type.INTEGER },
                  stabilization: { type: Type.INTEGER },
                  frameInterpolation: { type: Type.STRING },
                  sharpness: { type: Type.INTEGER },
                  denoise: { type: Type.INTEGER },
                  contrast: { type: Type.INTEGER },
                  vibrance: { type: Type.INTEGER },
                  exposure: { type: Type.INTEGER },
                  resolution: { type: Type.STRING },
                },
              },
              pipelineSteps: {
                type: Type.ARRAY,
                items: { type: Type.STRING },
              },
            },
          },
        },
      });

      const text = (response.text ?? '{}').trim();
      const parsed = JSON.parse(text);
      res.json(parsed);
    } catch (err) {
      const { status, message } = extractApiError(err);
      res.status(status).json({ error: message });
    }
  });

  // 6. Fast Prompt & Overlay Copy Intelligence (gemini-3.5-flash-lite / gemini-4-hydrogen)
  app.post('/api/prompt-enhance', async (req: Request, res: Response) => {
    try {
      const { ai } = createClients();
      const mode = req.body?.mode === 'overlay' ? 'overlay' : 'video';
      const userPrompt =
        typeof req.body?.prompt === 'string' && req.body.prompt.trim()
          ? req.body.prompt.trim()
          : 'Smooth cinematic camera motion and crisp 1080p detail.';

      if (mode === 'overlay') {
        const response = await ai.models.generateContent({
          model: 'gemini-3.5-flash-lite',
          contents: `Write a crisp 2-line broadcast video overlay title and subtitle for this scene description: "${userPrompt}".`,
          config: {
            responseMimeType: 'application/json',
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                headline: { type: Type.STRING },
                subhead: { type: Type.STRING },
              },
            },
          },
        });
        res.json(JSON.parse((response.text ?? '{}').trim()));
        return;
      }

      const response = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: `Rewrite this user video enhancement goal into a concise, technically precise motion-smoothing and quality restoration prompt for a video generation/editing model (2-3 sentences max):\n"${userPrompt}"`,
      });

      res.json({ refinedPrompt: (response.text ?? '').trim() });
    } catch (err) {
      const { status, message } = extractApiError(err);
      res.status(status).json({ error: message });
    }
  });

  // 6b. Fast Sequential Uploaded-Video Frame Extractor (ffmpeg -> binary JPEG pack)
  app.post(
    '/api/video/extract-frames',
    upload.single('video'),
    async (req: Request, res: Response) => {
      const tempId = crypto.randomUUID();
      const inputExt = req.file?.mimetype?.includes('mp4')
        ? 'mp4'
        : req.file?.mimetype?.includes('quicktime')
          ? 'mov'
          : 'webm';
      const inputPath = path.join(
        os.tmpdir(),
        `motioncraft-extract-in-${tempId}.${inputExt}`
      );
      const framesDir = path.join(
        os.tmpdir(),
        `motioncraft-extract-frames-${tempId}`
      );

      try {
        if (!req.file || !req.file.buffer?.length) {
          res.status(400).json({ error: 'Uploaded video file is required.' });
          return;
        }

        const rawSampleFps = Number(req.body?.sampleFps ?? 15);
        const sampleFps = Number.isFinite(rawSampleFps)
          ? Math.min(60, Math.max(6, Math.round(rawSampleFps)))
          : 15;
        const rawWidth = Number(req.body?.width ?? 640);
        const width = Number.isFinite(rawWidth)
          ? Math.min(1280, Math.max(160, Math.round(rawWidth / 2) * 2))
          : 640;
        const rawHeight = Number(req.body?.height ?? 360);
        const height = Number.isFinite(rawHeight)
          ? Math.min(1280, Math.max(160, Math.round(rawHeight / 2) * 2))
          : 360;
        const rawMaxDur = Number(req.body?.maxDurationSec ?? 7200);
        const maxDur =
          Number.isFinite(rawMaxDur) && rawMaxDur > 0
            ? Math.min(7200, Math.max(1, rawMaxDur))
            : 7200;

        await fs.promises.writeFile(inputPath, req.file.buffer);
        await fs.promises.mkdir(framesDir, { recursive: true });

        let probedDuration = 0;
        try {
          const { stdout } = await execFileAsync(
            'ffprobe',
            [
              '-v',
              'error',
              '-show_entries',
              'format=duration',
              '-of',
              'default=noprint_wrappers=1:nokey=1',
              inputPath,
            ],
            { timeout: 15_000 }
          );
          const parsed = Number.parseFloat(stdout.trim());
          if (Number.isFinite(parsed) && parsed > 0.1) {
            probedDuration = Math.min(maxDur, parsed);
          }
        } catch {
          // Fall back to counting extracted frames if container omits duration header
        }

        const ffmpegArgs = [
          '-y',
          '-nostdin',
          '-threads',
          '0',
          '-i',
          inputPath,
          '-t',
          String(probedDuration > 0 ? probedDuration : maxDur),
          '-an',
          '-sn',
          '-dn',
          '-vf',
          `fps=${sampleFps},scale=${width}:${height}:force_original_aspect_ratio=increase,crop=${width}:${height}`,
          '-f',
          'image2',
          '-q:v',
          '4',
          path.join(framesDir, 'f_%06d.jpg'),
        ];

        await execFileAsync('ffmpeg', ffmpegArgs, {
          timeout: 600_000,
          maxBuffer: 20 * 1024 * 1024,
        });

        const fileNames = (await fs.promises.readdir(framesDir))
          .filter((f) => f.endsWith('.jpg'))
          .sort();

        const frameBuffers = await Promise.all(
          fileNames.map((name) =>
            fs.promises.readFile(path.join(framesDir, name))
          )
        );

        const actualDuration =
          probedDuration > 0
            ? probedDuration
            : Math.max(1, frameBuffers.length / sampleFps);

        let totalBytes = 12; // uint32 count + float64 durationSec
        for (const buf of frameBuffers) {
          totalBytes += 4 + buf.length;
        }

        const packet = Buffer.allocUnsafe(totalBytes);
        packet.writeUInt32LE(frameBuffers.length, 0);
        packet.writeDoubleLE(actualDuration, 4);
        let offset = 12;
        for (const buf of frameBuffers) {
          packet.writeUInt32LE(buf.length, offset);
          offset += 4;
          buf.copy(packet, offset);
          offset += buf.length;
        }

        res.setHeader('Content-Type', 'application/octet-stream');
        res.send(packet);
      } catch (err) {
        const message =
          err instanceof Error ? err.message : 'Frame extraction failed.';
        res.status(500).json({ error: message });
      } finally {
        await fs.promises.unlink(inputPath).catch(() => {});
        await fs.promises
          .rm(framesDir, { recursive: true, force: true })
          .catch(() => {});
      }
    }
  );

  // 7. Free Constant-FPS MP4 Mastering Exporter (ffmpeg libx264)
  app.post(
    '/api/video/export-mp4',
    upload.single('video'),
    async (req: Request, res: Response) => {
      const tempId = crypto.randomUUID();
      const isMjpeg =
        req.body?.mode === 'mjpeg' ||
        req.file?.mimetype?.includes('motion-jpeg') ||
        req.file?.originalname?.endsWith('.mjpeg');
      const inputExt = isMjpeg
        ? 'mjpeg'
        : req.file?.mimetype?.includes('mp4')
          ? 'mp4'
          : 'webm';
      const inputPath = path.join(
        os.tmpdir(),
        `motioncraft-in-${tempId}.${inputExt}`
      );
      const outputPath = path.join(
        os.tmpdir(),
        `motioncraft-out-${tempId}.mp4`
      );

      try {
        if (!req.file || !req.file.buffer?.length) {
          res
            .status(400)
            .json({ error: 'Video payload is required for MP4 export.' });
          return;
        }

        const rawFps = Number(req.body?.targetFps ?? 60);
        const targetFps = Number.isFinite(rawFps)
          ? Math.min(120, Math.max(12, Math.round(rawFps)))
          : 60;

        await fs.promises.writeFile(inputPath, req.file.buffer);

        const ffmpegArgs = isMjpeg
          ? [
              '-y',
              '-framerate',
              String(targetFps),
              '-f',
              'mjpeg',
              '-i',
              inputPath,
              '-vf',
              'scale=trunc(iw/2)*2:trunc(ih/2)*2',
              '-r',
              String(targetFps),
              '-c:v',
              'libx264',
              '-preset',
              'veryfast',
              '-crf',
              '18',
              '-pix_fmt',
              'yuv420p',
              '-movflags',
              '+faststart',
              '-an',
              outputPath,
            ]
          : [
              '-y',
              '-i',
              inputPath,
              '-vf',
              `fps=${targetFps},scale=trunc(iw/2)*2:trunc(ih/2)*2`,
              '-r',
              String(targetFps),
              '-vsync',
              'cfr',
              '-c:v',
              'libx264',
              '-preset',
              'veryfast',
              '-crf',
              '18',
              '-pix_fmt',
              'yuv420p',
              '-movflags',
              '+faststart',
              '-an',
              outputPath,
            ];

        await runFfmpegMp4Encode(
          inputPath,
          outputPath,
          targetFps,
          Boolean(isMjpeg),
          req.file.buffer.length > 20 * 1024 * 1024
        );

        const mp4Buffer = await fs.promises.readFile(outputPath);
        res.setHeader('Content-Type', 'video/mp4');
        res.setHeader('X-Export-Fps', String(targetFps));
        res.send(mp4Buffer);
      } catch (err) {
        res
          .status(500)
          .json({ error: formatFfmpegError(err, 'MP4 conversion failed.') });
      } finally {
        await fs.promises.unlink(inputPath).catch(() => {});
        await fs.promises.unlink(outputPath).catch(() => {});
      }
    }
  );

  // 7b. Chunked Disk-Backed Video Jobs (avoids 32MB proxy payload caps and RAM spikes)
  app.post('/api/video/job/start', async (req: Request, res: Response) => {
    void sweepStaleJobs();
    const jobId = crypto.randomUUID();
    const jobDir = getJobDir(jobId);
    if (!jobDir) {
      res.status(500).json({ error: 'Failed to allocate job directory.' });
      return;
    }
    const rawExt = String(req.body?.ext ?? 'mjpeg').toLowerCase();
    const ext =
      rawExt === 'mp4' || rawExt === 'mov' || rawExt === 'webm' ? rawExt : 'mjpeg';
    try {
      await fs.promises.mkdir(jobDir, { recursive: true });
      await fs.promises.writeFile(
        path.join(jobDir, 'meta.json'),
        JSON.stringify({ ext })
      );
      await fs.promises.writeFile(path.join(jobDir, `input.${ext}`), Buffer.alloc(0));
      res.json({ jobId });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to start job.';
      res.status(500).json({ error: message });
    }
  });

  app.post(
    '/api/video/job/:jobId/chunk',
    express.raw({ type: 'application/octet-stream', limit: '16mb' }),
    async (req: Request, res: Response) => {
      const jobDir = getJobDir(String(req.params.jobId ?? ''));
      if (!jobDir) {
        res.status(400).json({ error: 'Invalid job ID.' });
        return;
      }
      try {
        const metaRaw = await fs.promises.readFile(
          path.join(jobDir, 'meta.json'),
          'utf-8'
        );
        const meta = JSON.parse(metaRaw) as { ext: string };
        const chunk = Buffer.isBuffer(req.body) ? req.body : Buffer.from(req.body ?? '');
        if (chunk.length > 0) {
          await fs.promises.appendFile(
            path.join(jobDir, `input.${meta.ext}`),
            chunk
          );
        }
        res.json({ ok: true, bytesAppended: chunk.length });
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Chunk upload failed.';
        res.status(500).json({ error: message });
      }
    }
  );

  app.post('/api/video/job/:jobId/finalize-mp4', async (req: Request, res: Response) => {
    const jobDir = getJobDir(String(req.params.jobId ?? ''));
    if (!jobDir) {
      res.status(400).json({ error: 'Invalid job ID.' });
      return;
    }
    try {
      const metaRaw = await fs.promises.readFile(
        path.join(jobDir, 'meta.json'),
        'utf-8'
      );
      const meta = JSON.parse(metaRaw) as { ext: string };
      const inputPath = path.join(jobDir, `input.${meta.ext}`);
      const outputPath = path.join(jobDir, 'output.mp4');
      const inputStat = await fs.promises.stat(inputPath);
      if (!inputStat.size) {
        res.status(400).json({ error: 'Uploaded video stream was empty.' });
        return;
      }

      const rawFps = Number(req.body?.targetFps ?? 60);
      const targetFps = Number.isFinite(rawFps)
        ? Math.min(120, Math.max(12, Math.round(rawFps)))
        : 60;
      const isMjpeg = req.body?.mode === 'mjpeg' || meta.ext === 'mjpeg';

      await runFfmpegMp4Encode(
        inputPath,
        outputPath,
        targetFps,
        isMjpeg,
        inputStat.size > 16 * 1024 * 1024
      );

      // Remove intermediate input right away to free disk
      await fs.promises.unlink(inputPath).catch(() => {});
      const outStat = await fs.promises.stat(outputPath);
      res.json({ ok: true, size: outStat.size, targetFps });
    } catch (err) {
      res
        .status(500)
        .json({ error: formatFfmpegError(err, 'MP4 conversion failed.') });
    }
  });

  app.get('/api/video/job/:jobId/download', async (req: Request, res: Response) => {
    const jobDir = getJobDir(String(req.params.jobId ?? ''));
    if (!jobDir) {
      res.status(400).json({ error: 'Invalid job ID.' });
      return;
    }
    const outputPath = path.join(jobDir, 'output.mp4');
    try {
      const stat = await fs.promises.stat(outputPath);
      const startParam = req.query.start !== undefined ? Number(req.query.start) : null;
      const endParam = req.query.end !== undefined ? Number(req.query.end) : null;
      if (
        startParam !== null &&
        endParam !== null &&
        Number.isFinite(startParam) &&
        Number.isFinite(endParam) &&
        endParam > startParam &&
        startParam >= 0
      ) {
        const clampedEnd = Math.min(stat.size, endParam);
        const len = Math.max(0, clampedEnd - startParam);
        const handle = await fs.promises.open(outputPath, 'r');
        try {
          const slice = Buffer.allocUnsafe(len);
          await handle.read(slice, 0, len, startParam);
          res.setHeader('Content-Type', 'application/octet-stream');
          res.send(slice);
        } finally {
          await handle.close();
        }
        return;
      }

      res.setHeader('Content-Type', 'video/mp4');
      res.sendFile(outputPath);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Download failed.';
      res.status(404).json({ error: message });
    }
  });

  app.post('/api/video/job/:jobId/extract-frames', async (req: Request, res: Response) => {
    const jobDir = getJobDir(String(req.params.jobId ?? ''));
    if (!jobDir) {
      res.status(400).json({ error: 'Invalid job ID.' });
      return;
    }
    try {
      const metaRaw = await fs.promises.readFile(
        path.join(jobDir, 'meta.json'),
        'utf-8'
      );
      const meta = JSON.parse(metaRaw) as { ext: string };
      const inputPath = path.join(jobDir, `input.${meta.ext}`);
      const framesDir = path.join(jobDir, 'frames');
      await fs.promises.mkdir(framesDir, { recursive: true });

      const rawSampleFps = Number(req.body?.sampleFps ?? 15);
      const sampleFps = Number.isFinite(rawSampleFps)
        ? Math.min(60, Math.max(6, Math.round(rawSampleFps)))
        : 15;
      const rawWidth = Number(req.body?.width ?? 640);
      const width = Number.isFinite(rawWidth)
        ? Math.min(1280, Math.max(160, Math.round(rawWidth / 2) * 2))
        : 640;
      const rawHeight = Number(req.body?.height ?? 360);
      const height = Number.isFinite(rawHeight)
        ? Math.min(1280, Math.max(160, Math.round(rawHeight / 2) * 2))
        : 360;
      const rawMaxDur = Number(req.body?.maxDurationSec ?? 7200);
      const maxDur =
        Number.isFinite(rawMaxDur) && rawMaxDur > 0
          ? Math.min(7200, Math.max(1, rawMaxDur))
          : 7200;

      let probedDuration = 0;
      try {
        const { stdout } = await execFileAsync(
          'ffprobe',
          [
            '-v',
            'error',
            '-show_entries',
            'format=duration',
            '-of',
            'default=noprint_wrappers=1:nokey=1',
            inputPath,
          ],
          { timeout: 15_000 }
        );
        const parsed = Number.parseFloat(stdout.trim());
        if (Number.isFinite(parsed) && parsed > 0.1) {
          probedDuration = Math.min(maxDur, parsed);
        }
      } catch {
        // Fallback to frame count
      }

      await execFileAsync(
        'ffmpeg',
        [
          '-y',
          '-nostdin',
          '-threads',
          '0',
          '-i',
          inputPath,
          '-t',
          String(probedDuration > 0 ? probedDuration : maxDur),
          '-an',
          '-sn',
          '-dn',
          '-vf',
          `fps=${sampleFps},scale=${width}:${height}:force_original_aspect_ratio=increase,crop=${width}:${height}`,
          '-f',
          'image2',
          '-q:v',
          '4',
          path.join(framesDir, 'f_%06d.jpg'),
        ],
        { timeout: 600_000, maxBuffer: 20 * 1024 * 1024 }
      );

      await fs.promises.unlink(inputPath).catch(() => {});
      const fileNames = (await fs.promises.readdir(framesDir))
        .filter((f) => f.endsWith('.jpg'))
        .sort();
      const actualDuration =
        probedDuration > 0
          ? probedDuration
          : Math.max(1, fileNames.length / sampleFps);

      res.json({
        durationSec: actualDuration,
        frameCount: fileNames.length,
      });
    } catch (err) {
      res
        .status(500)
        .json({ error: formatFfmpegError(err, 'Frame extraction failed.') });
    }
  });

  app.get('/api/video/job/:jobId/frames', async (req: Request, res: Response) => {
    const jobDir = getJobDir(String(req.params.jobId ?? ''));
    if (!jobDir) {
      res.status(400).json({ error: 'Invalid job ID.' });
      return;
    }
    const framesDir = path.join(jobDir, 'frames');
    try {
      const start = Math.max(0, Number(req.query.start ?? 0) | 0);
      const count = Math.min(200, Math.max(1, Number(req.query.count ?? 80) | 0));
      const fileNames = (await fs.promises.readdir(framesDir))
        .filter((f) => f.endsWith('.jpg'))
        .sort()
        .slice(start, start + count);

      const frameBuffers = await Promise.all(
        fileNames.map((name) => fs.promises.readFile(path.join(framesDir, name)))
      );
      let totalBytes = 4;
      for (const buf of frameBuffers) totalBytes += 4 + buf.length;
      const packet = Buffer.allocUnsafe(totalBytes);
      packet.writeUInt32LE(frameBuffers.length, 0);
      let offset = 4;
      for (const buf of frameBuffers) {
        packet.writeUInt32LE(buf.length, offset);
        offset += 4;
        buf.copy(packet, offset);
        offset += buf.length;
      }
      res.setHeader('Content-Type', 'application/octet-stream');
      res.send(packet);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to read frames.';
      res.status(500).json({ error: message });
    }
  });

  app.post(
    '/api/video/job/:jobId/overlay',
    express.raw({ type: 'image/png', limit: '8mb' }),
    async (req: Request, res: Response) => {
      const jobDir = getJobDir(String(req.params.jobId ?? ''));
      if (!jobDir) {
        res.status(400).json({ error: 'Invalid job ID.' });
        return;
      }
      try {
        const buf = Buffer.isBuffer(req.body) ? req.body : Buffer.from(req.body ?? '');
        if (!buf.length) {
          res.status(400).json({ error: 'Overlay PNG payload is empty.' });
          return;
        }
        await fs.promises.writeFile(path.join(jobDir, 'overlay.png'), buf);
        res.json({ ok: true });
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Failed to save overlay.';
        res.status(500).json({ error: message });
      }
    }
  );

  app.post('/api/video/job/:jobId/master-mp4', async (req: Request, res: Response) => {
    const jobId = String(req.params.jobId ?? '');
    const jobDir = getJobDir(jobId);
    if (!jobDir) {
      res.status(400).json({ error: 'Invalid job ID.' });
      return;
    }
    try {
      const metaRaw = await fs.promises.readFile(path.join(jobDir, 'meta.json'), 'utf-8');
      const meta = JSON.parse(metaRaw) as { ext: string };
      const inputPath = path.join(jobDir, `input.${meta.ext}`);
      const outputPath = path.join(jobDir, 'output.mp4');
      const overlayPath = path.join(jobDir, 'overlay.png');
      const inputStat = await fs.promises.stat(inputPath);
      if (!inputStat.size) {
        res.status(400).json({ error: 'Uploaded video stream was empty.' });
        return;
      }

      const normSettings = normalizeSettings(req.body?.settings ?? {});
      const rawFps = Number(req.body?.targetFps ?? 30);
      const targetFps = Number.isFinite(rawFps)
        ? Math.min(120, Math.max(12, Math.round(rawFps)))
        : 30;

      const dims = getResolutionDimensions(normSettings.resolution, '16:9');
      const hasOverlay = fs.existsSync(overlayPath);

      let durationSec = Number(req.body?.fallbackDurationSec ?? 6);
      if (!Number.isFinite(durationSec) || durationSec <= 0) durationSec = 6;
      let hasAudio = false;

      try {
        const { stdout } = await execFileAsync(
          'ffprobe',
          [
            '-v',
            'error',
            '-show_entries',
            'format=duration:stream=codec_type',
            '-of',
            'json',
            inputPath,
          ],
          { timeout: 15_000 }
        );
        const probe = JSON.parse(stdout) as {
          format?: { duration?: string };
          streams?: Array<{ codec_type?: string }>;
        };
        const parsedDur = Number.parseFloat(probe.format?.duration ?? '');
        if (Number.isFinite(parsedDur) && parsedDur > 0.1) {
          durationSec = parsedDur;
        }
        hasAudio = Boolean(probe.streams?.some((s) => s.codec_type === 'audio'));
      } catch {
        // Use fallback duration & no-audio safe assumption
      }

      const videoFilter = buildFfmpegMasteringFilter({
        settings: normSettings,
        targetFps,
        width: dims.width,
        height: dims.height,
      });

      const preset =
        durationSec > 45 || targetFps >= 60 || normSettings.resolution === '4k'
          ? 'ultrafast'
          : 'veryfast';

      const args: string[] = ['-y', '-nostdin', '-threads', '0', '-i', inputPath];
      if (hasOverlay) {
        args.push('-i', overlayPath);
        args.push(
          '-filter_complex',
          `[0:v]${videoFilter}[base];[1:v]scale=${dims.width}:${dims.height},format=rgba[ovr];[base][ovr]overlay=0:0[outv]`,
          '-map',
          '[outv]'
        );
      } else {
        args.push('-vf', videoFilter, '-map', '0:v:0');
      }

      if (hasAudio) {
        args.push('-map', '0:a:0', '-c:a', 'aac', '-ac', '2', '-b:a', '192k');
      } else {
        args.push('-an');
      }

      args.push(
        '-c:v',
        'libx264',
        '-preset',
        preset,
        '-crf',
        '19',
        '-pix_fmt',
        'yuv420p',
        '-movflags',
        '+faststart',
        '-progress',
        'pipe:1',
        '-nostats',
        outputPath
      );

      const state: MasterJobState = {
        status: 'processing',
        progressPct: 12,
        stage: `Mastering full ${normSettings.resolution.toUpperCase()} ${targetFps}fps video`,
        durationSec,
        targetFps,
      };
      masterJobs.set(jobId, state);

      const child = spawn('ffmpeg', args, { stdio: ['ignore', 'pipe', 'pipe'] });
      state.child = child;
      let stderrTail = '';

      child.stdout?.on('data', (chunk: Buffer) => {
        const text = chunk.toString('utf-8');
        const usMatch = text.match(/out_time_us=(\d+)/);
        if (usMatch && durationSec > 0) {
          const outSec = Number(usMatch[1]) / 1_000_000;
          const pct = Math.min(98, Math.max(14, Math.round((outSec / durationSec) * 100)));
          state.progressPct = pct;
        }
      });

      child.stderr?.on('data', (chunk: Buffer) => {
        stderrTail = (stderrTail + chunk.toString('utf-8')).slice(-2000);
      });

      child.on('error', (err) => {
        state.status = 'error';
        state.error = err.message || 'Failed to launch ffmpeg.';
        state.child = undefined;
      });

      child.on('close', async (code) => {
        state.child = undefined;
        await fs.promises.unlink(inputPath).catch(() => {});
        await fs.promises.unlink(overlayPath).catch(() => {});
        if (code === 0) {
          try {
            const outStat = await fs.promises.stat(outputPath);
            state.size = outStat.size;
            state.progressPct = 100;
            state.stage = 'MP4 ready';
            state.status = 'done';
          } catch (err) {
            state.status = 'error';
            state.error = err instanceof Error ? err.message : 'Master MP4 missing.';
          }
        } else {
          const lastLines = stderrTail.trim().split('\n').filter(Boolean).slice(-2).join(' | ');
          state.status = 'error';
          state.error = lastLines || `FFmpeg mastering exited with code ${code}.`;
        }
      });

      res.status(202).json({
        status: 'processing',
        durationSec,
        targetFps,
      });
    } catch (err) {
      res
        .status(500)
        .json({ error: formatFfmpegError(err, 'Failed to start MP4 mastering.') });
    }
  });

  app.get('/api/video/job/:jobId/status', async (req: Request, res: Response) => {
    const jobId = String(req.params.jobId ?? '');
    if (!getJobDir(jobId)) {
      res.status(400).json({ error: 'Invalid job ID.' });
      return;
    }
    const state = masterJobs.get(jobId);
    if (!state) {
      res.status(404).json({ error: 'Job status not found.' });
      return;
    }

    const waitMs = Math.min(20_000, Math.max(0, Number(req.query.waitMs ?? 0) | 0));
    const sincePct = Number(req.query.since ?? -1);

    if (
      waitMs > 0 &&
      state.status === 'processing' &&
      Number.isFinite(sincePct) &&
      state.progressPct < sincePct + 10
    ) {
      await new Promise<void>((resolve) => {
        let settled = false;
        const done = () => {
          if (settled) return;
          settled = true;
          clearInterval(checkTimer);
          clearTimeout(maxTimer);
          req.off('close', done);
          resolve();
        };
        const checkTimer = setInterval(() => {
          const cur = masterJobs.get(jobId);
          if (
            !cur ||
            cur.status !== 'processing' ||
            cur.progressPct >= sincePct + 10
          ) {
            done();
          }
        }, 300);
        const maxTimer = setTimeout(done, waitMs);
        req.on('close', done);
      });
    }

    const latest = masterJobs.get(jobId);
    if (!latest) {
      res.status(404).json({ error: 'Job status not found.' });
      return;
    }
    res.json({
      status: latest.status,
      progressPct: latest.progressPct,
      stage: latest.stage,
      size: latest.size,
      durationSec: latest.durationSec,
      targetFps: latest.targetFps,
      error: latest.error,
    });
  });

  app.delete('/api/video/job/:jobId', async (req: Request, res: Response) => {
    const jobId = String(req.params.jobId ?? '');
    const jobDir = getJobDir(jobId);
    if (!jobDir) {
      res.status(400).json({ error: 'Invalid job ID.' });
      return;
    }
    const state = masterJobs.get(jobId);
    if (state?.child) {
      try {
        state.child.kill('SIGKILL');
      } catch {
        // ignore kill error
      }
    }
    masterJobs.delete(jobId);
    await fs.promises.rm(jobDir, { recursive: true, force: true }).catch(() => {});
    res.json({ ok: true });
  });

  // Vite dev middleware or static dist serving
  const isProd = process.env.NODE_ENV === 'production';
  if (!isProd) {
    // HMR is disabled in this environment; serve a clean no-WebSocket @vite/client
    // shim so modules (CSS/React Refresh) load without failing WS upgrades on :24678.
    app.get('/@vite/client', (_req: Request, res: Response) => {
      res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
      res.send(`
const sheetsMap = new Map();
export function updateStyle(id, content) {
  let style = sheetsMap.get(id);
  if (!style) {
    style = document.createElement('style');
    style.setAttribute('type', 'text/css');
    style.setAttribute('data-vite-dev-id', id);
    style.textContent = content;
    document.head.appendChild(style);
    sheetsMap.set(id, style);
  } else if (style.textContent !== content) {
    style.textContent = content;
  }
}
export function removeStyle(id) {
  const style = sheetsMap.get(id);
  if (style) {
    style.remove();
    sheetsMap.delete(id);
  }
}
export function createHotContext() {
  return {
    data: {},
    accept() {},
    acceptExports() {},
    dispose() {},
    prune() {},
    decline() {},
    invalidate() {},
    on() {},
    off() {},
    send() {},
  };
}
export function injectQuery(url, queryToInject) {
  if (!url || (url[0] !== '.' && url[0] !== '/')) return url;
  const pathname = url.replace(/[?#].*$/, '');
  const parsed = new URL(url, 'http://vite.dev');
  return pathname + '?' + queryToInject + (parsed.search ? '&' + parsed.search.slice(1) : '') + (parsed.hash || '');
}
export class ErrorOverlay {
  constructor() {}
  close() {}
}
`);
    });

    const vitePromise = import('vite').then(({ createServer: createViteServer }) =>
      createViteServer({
        server: {
          middlewareMode: true,
          allowedHosts: true,
          hmr: false,
          ws: false,
        },
        appType: 'spa',
      })
    );
    vitePromise.catch((err) => {
      console.error('Failed to initialize Vite dev middleware:', err);
    });
    app.use((req: Request, res: Response, next) => {
      vitePromise
        .then((vite) => vite.middlewares(req, res, next))
        .catch(next);
    });
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    if (fs.existsSync(distDir)) {
      app.use(express.static(distDir));
      app.get('/{*splat}', (_req: Request, res: Response) => {
        res.sendFile(path.resolve(distDir, 'index.html'));
      });
    }
  }

  httpServer.on('error', (err) => {
    console.error('HTTP server listen error:', err);
    process.exit(1);
  });

  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`MotionCraft Studio listening on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start MotionCraft Studio server:', err);
  process.exit(1);
});
