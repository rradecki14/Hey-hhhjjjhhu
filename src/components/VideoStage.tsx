import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Pause,
  Play,
  RotateCcw,
  SlidersHorizontal,
  Upload,
} from 'lucide-react';
import { DEMO_CLIPS, DemoClipSpec, renderDemoSceneFrame } from '../utils/demoClips';
import {
  applyBilateralDenoisePass,
  applyColorOptimizePass,
  applySharpenPass,
  buildCanvasFilterString,
  computeDampedOffset,
  computeTemporalRetention,
  EnhancementSettings,
  formatTimecode,
  getTargetFpsNumber,
} from '../utils/videoMath';
import { shouldAutoResumeMedia } from '../utils/keepAlive';

export type CompareViewMode = 'split' | 'side-by-side' | 'enhanced' | 'original';

interface VideoStageProps {
  sourceType: 'demo' | 'video';
  demoClipId: DemoClipSpec['id'];
  onSelectDemoClip: (id: DemoClipSpec['id']) => void;
  uploadedVideoUrl: string | null;
  uploadedFileName: string | null;
  interpolatedVideoUrl: string | null;
  onClearInterpolatedMaster: () => void;
  onUploadVideo: (file: File) => void;
  onResetToDemo: () => void;
  settings: EnhancementSettings;
  sanitizedSvgOverlay: string;
  showSvgOverlay: boolean;
  isBusy?: boolean;
  videoElementRef: React.RefObject<HTMLVideoElement | null>;
  onCaptureFrameReady: (getter: () => string | null) => void;
}

export const VideoStage: React.FC<VideoStageProps> = ({
  sourceType,
  demoClipId,
  onSelectDemoClip,
  uploadedVideoUrl,
  uploadedFileName,
  interpolatedVideoUrl,
  onClearInterpolatedMaster,
  onUploadVideo,
  onResetToDemo,
  settings,
  sanitizedSvgOverlay,
  showSvgOverlay,
  isBusy = false,
  videoElementRef,
  onCaptureFrameReady,
}) => {
  const stageContainerRef = useRef<HTMLDivElement | null>(null);
  const displayCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const rawCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const enhCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const prevEnhCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const shutterBufferRef = useRef<HTMLCanvasElement[] | null>(null);
  const rawSideCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const enhSideCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const enhancedVideoRef = useRef<HTMLVideoElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [isPlaying, setIsPlaying] = useState(true);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(6);
  const [splitRatio, setSplitRatio] = useState(0.5);
  const [viewMode, setViewMode] = useState<CompareViewMode>('split');
  const [isDraggingSplit, setIsDraggingSplit] = useState(false);

  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const viewModeRef = useRef(viewMode);
  viewModeRef.current = viewMode;
  const splitRatioRef = useRef(splitRatio);
  splitRatioRef.current = splitRatio;
  const isPlayingRef = useRef(isPlaying);
  isPlayingRef.current = isPlaying;
  const sourceTypeRef = useRef(sourceType);
  sourceTypeRef.current = sourceType;
  const demoClipIdRef = useRef(demoClipId);
  demoClipIdRef.current = demoClipId;
  const hasInterpolatedMasterRef = useRef(false);
  hasInterpolatedMasterRef.current = Boolean(interpolatedVideoUrl);
  const isBusyRef = useRef(isBusy);
  isBusyRef.current = isBusy;

  useEffect(() => {
    onCaptureFrameReady(() => {
      const canvas =
        viewModeRef.current === 'side-by-side' && enhSideCanvasRef.current
          ? enhSideCanvasRef.current
          : displayCanvasRef.current;
      if (!canvas) return null;
      try {
        return canvas.toDataURL('image/jpeg', 0.88);
      } catch {
        return null;
      }
    });
  }, [onCaptureFrameReady]);

  // Sync HTMLVideoElement playback for uploaded source video
  useEffect(() => {
    const vid = videoElementRef.current;
    if (!vid || sourceType !== 'video' || !uploadedVideoUrl) return;

    const handleLoaded = () => {
      if (Number.isFinite(vid.duration) && vid.duration > 0) {
        setDuration(vid.duration);
      }
      if (isPlayingRef.current) {
        vid.play().catch(() => {});
      }
    };
    const handleEnded = () => {
      vid.currentTime = 0;
      if (isPlayingRef.current) {
        vid.play().catch(() => {});
      }
    };

    vid.addEventListener('loadedmetadata', handleLoaded);
    vid.addEventListener('ended', handleEnded);
    return () => {
      vid.removeEventListener('loadedmetadata', handleLoaded);
      vid.removeEventListener('ended', handleEnded);
    };
  }, [uploadedVideoUrl, sourceType, videoElementRef]);

  // Sync HTMLVideoElement playback for synthesized interpolated master
  useEffect(() => {
    const enhVid = enhancedVideoRef.current;
    if (!enhVid || !interpolatedVideoUrl) return;

    const handleLoaded = () => {
      if (Number.isFinite(enhVid.duration) && enhVid.duration > 0) {
        setDuration(enhVid.duration);
      }
      if (isPlayingRef.current) {
        enhVid.play().catch(() => {});
      }
    };
    const handleEnded = () => {
      enhVid.currentTime = 0;
      if (isPlayingRef.current) {
        enhVid.play().catch(() => {});
      }
    };

    enhVid.addEventListener('loadedmetadata', handleLoaded);
    enhVid.addEventListener('ended', handleEnded);
    return () => {
      enhVid.removeEventListener('loadedmetadata', handleLoaded);
      enhVid.removeEventListener('ended', handleEnded);
    };
  }, [interpolatedVideoUrl]);

  useEffect(() => {
    if (sourceType === 'demo' && !interpolatedVideoUrl) {
      const clip = DEMO_CLIPS.find((c) => c.id === demoClipId);
      setDuration(clip?.durationSec ?? 6);
    }
  }, [demoClipId, sourceType, interpolatedVideoUrl]);

  // Keep media playback alive across tab switches, inactivity, and post-export recovery
  useEffect(() => {
    const resumeActiveVideos = () => {
      const vid = videoElementRef.current;
      const enhVid = enhancedVideoRef.current;

      if (
        vid &&
        sourceTypeRef.current === 'video' &&
        shouldAutoResumeMedia({
          wantsPlaying: isPlayingRef.current,
          isBusy: isBusyRef.current,
          paused: vid.paused,
          ended: vid.ended,
        })
      ) {
        if (vid.ended) vid.currentTime = 0;
        vid.play().catch(() => {});
      }

      if (
        enhVid &&
        hasInterpolatedMasterRef.current &&
        shouldAutoResumeMedia({
          wantsPlaying: isPlayingRef.current,
          isBusy: isBusyRef.current,
          paused: enhVid.paused,
          ended: enhVid.ended,
        })
      ) {
        if (enhVid.ended) enhVid.currentTime = 0;
        enhVid.play().catch(() => {});
      }
    };

    const vid = videoElementRef.current;
    const enhVid = enhancedVideoRef.current;
    const handleBrowserPause = () => {
      setTimeout(resumeActiveVideos, 80);
    };

    vid?.addEventListener('pause', handleBrowserPause);
    enhVid?.addEventListener('pause', handleBrowserPause);
    document.addEventListener('visibilitychange', resumeActiveVideos);
    window.addEventListener('focus', resumeActiveVideos);
    window.addEventListener('pageshow', resumeActiveVideos);

    if (!isBusy && isPlaying) {
      resumeActiveVideos();
    }

    return () => {
      vid?.removeEventListener('pause', handleBrowserPause);
      enhVid?.removeEventListener('pause', handleBrowserPause);
      document.removeEventListener('visibilitychange', resumeActiveVideos);
      window.removeEventListener('focus', resumeActiveVideos);
      window.removeEventListener('pageshow', resumeActiveVideos);
    };
  }, [isBusy, isPlaying, sourceType, uploadedVideoUrl, interpolatedVideoUrl, videoElementRef]);

  // Hold Screen Wake Lock while actively playing or mastering so device/tab does not sleep
  useEffect(() => {
    if (!isPlaying && !isBusy) return;
    let cancelled = false;
    let sentinel: { release?: () => Promise<void> } | null = null;

    const acquireWakeLock = async () => {
      try {
        const nav = navigator as unknown as {
          wakeLock?: { request: (type: 'screen') => Promise<{ release?: () => Promise<void> }> };
        };
        if (
          nav?.wakeLock &&
          document.visibilityState === 'visible' &&
          !cancelled
        ) {
          sentinel = await nav.wakeLock.request('screen').catch(() => null);
        }
      } catch {
        sentinel = null;
      }
    };

    void acquireWakeLock();
    const onVis = () => {
      if (document.visibilityState === 'visible') {
        void acquireWakeLock();
      }
    };
    document.addEventListener('visibilitychange', onVis);

    return () => {
      cancelled = true;
      document.removeEventListener('visibilitychange', onVis);
      if (sentinel?.release) {
        void sentinel.release().catch(() => {});
      }
    };
  }, [isPlaying, isBusy]);

  // Smooth 60fps master render loop (480x270 internal buffer for low-CPU live preview)
  useEffect(() => {
    const width = 480;
    const height = 270;
    const outW = 960;
    const outH = 540;

    if (!rawCanvasRef.current) {
      rawCanvasRef.current = document.createElement('canvas');
      rawCanvasRef.current.width = width;
      rawCanvasRef.current.height = height;
    }
    if (!enhCanvasRef.current) {
      enhCanvasRef.current = document.createElement('canvas');
      enhCanvasRef.current.width = width;
      enhCanvasRef.current.height = height;
    }
    if (!prevEnhCanvasRef.current) {
      prevEnhCanvasRef.current = document.createElement('canvas');
      prevEnhCanvasRef.current.width = width;
      prevEnhCanvasRef.current.height = height;
    }
    if (!shutterBufferRef.current) {
      shutterBufferRef.current = [0, 1, 2].map(() => {
        const c = document.createElement('canvas');
        c.width = width;
        c.height = height;
        return c;
      });
    }

    let rafId = 0;
    let lastTimestamp = performance.now();
    let simTime = 0;
    let lastShutterSimTime = -1;
    let shutterCount = 0;
    let smoothedX = 0;
    let smoothedY = 0;
    let hasPrev = false;
    let lastTimeSync = 0;

    const renderFrame = (now: number) => {
      if (isBusyRef.current) {
        lastTimestamp = now;
        rafId = requestAnimationFrame(renderFrame);
        return;
      }
      const rawDt = Math.max(0, (now - lastTimestamp) / 1000);
      const dt = rawDt > 1 ? rawDt : Math.min(0.1, rawDt);
      lastTimestamp = now;

      const display = displayCanvasRef.current;
      const rawCanvas = rawCanvasRef.current;
      const enhCanvas = enhCanvasRef.current;
      const prevCanvas = prevEnhCanvasRef.current;

      if (!display || !rawCanvas || !enhCanvas || !prevCanvas) {
        rafId = requestAnimationFrame(renderFrame);
        return;
      }

      const dCtx = display.getContext('2d');
      const rCtx = rawCanvas.getContext('2d');
      const eCtx = enhCanvas.getContext('2d', { willReadFrequently: true });
      const pCtx = prevCanvas.getContext('2d');

      if (!dCtx || !rCtx || !eCtx || !pCtx) {
        rafId = requestAnimationFrame(renderFrame);
        return;
      }

      const curSettings = settingsRef.current;
      const vid = videoElementRef.current;
      const enhVid = enhancedVideoRef.current;
      const usingInterpolatedMaster =
        hasInterpolatedMasterRef.current &&
        enhVid !== null &&
        enhVid.readyState >= 2;

      if (usingInterpolatedMaster && enhVid) {
        simTime = enhVid.currentTime;
      } else if (sourceTypeRef.current === 'video' && vid) {
        simTime = vid.currentTime;
      } else if (isPlayingRef.current) {
        const clip = DEMO_CLIPS.find((c) => c.id === demoClipIdRef.current);
        const maxDur = clip?.durationSec ?? 6;
        simTime = (simTime + dt) % maxDur;
      }

      if (now - lastTimeSync > 90) {
        setCurrentTime(simTime);
        lastTimeSync = now;
      }

      // 1. Draw Original / Raw buffer
      let rawJitterX = 0;
      let rawJitterY = 0;
      if (sourceTypeRef.current === 'video' && vid && vid.readyState >= 2) {
        rCtx.clearRect(0, 0, width, height);
        const vw = vid.videoWidth || width;
        const vh = vid.videoHeight || height;
        const scale = Math.max(width / vw, height / vh);
        const dw = vw * scale;
        const dh = vh * scale;
        rCtx.drawImage(vid, (width - dw) / 2, (height - dh) / 2, dw, dh);
      } else {
        const jitter = renderDemoSceneFrame(
          rCtx,
          width,
          height,
          demoClipIdRef.current,
          simTime,
          true
        );
        rawJitterX = jitter.jitterX;
        rawJitterY = jitter.jitterY;
      }

      // 2. Draw Enhanced buffer (Stabilized + Filtered + Temporally Smoothed + Sharpened)
      eCtx.save();
      eCtx.clearRect(0, 0, width, height);

      if (usingInterpolatedMaster && enhVid) {
        eCtx.clearRect(0, 0, width, height);
        const vw = enhVid.videoWidth || width;
        const vh = enhVid.videoHeight || height;
        const scale = Math.max(width / vw, height / vh);
        const dw = vw * scale;
        const dh = vh * scale;
        eCtx.drawImage(enhVid, (width - dw) / 2, (height - dh) / 2, dw, dh);
        eCtx.restore();
      } else {
        const damped = computeDampedOffset(
          rawJitterX,
          rawJitterY,
          smoothedX,
          smoothedY,
          curSettings.stabilization
        );
        smoothedX = damped.x;
        smoothedY = damped.y;

        const effectiveSmoothing = Math.max(
          curSettings.temporalSmoothing,
          Math.round(curSettings.aiInterpolationStrength * 0.85)
        );
        const retention = computeTemporalRetention(
          effectiveSmoothing,
          curSettings.frameInterpolation
        );

        if (hasPrev && retention > 0.02) {
          eCtx.globalAlpha = retention;
          eCtx.drawImage(prevCanvas, 0, 0);
          eCtx.globalAlpha = 1 - retention * 0.42;
        }

        eCtx.filter = buildCanvasFilterString(curSettings);
        eCtx.translate(width / 2, height / 2);
        eCtx.scale(damped.zoomScale, damped.zoomScale);
        eCtx.translate(-width / 2, -height / 2);

        if (sourceTypeRef.current === 'video' && vid && vid.readyState >= 2) {
          const vw = vid.videoWidth || width;
          const vh = vid.videoHeight || height;
          const scale = Math.max(width / vw, height / vh);
          const dw = vw * scale;
          const dh = vh * scale;
          eCtx.drawImage(vid, (width - dw) / 2, (height - dh) / 2, dw, dh);
        } else {
          renderDemoSceneFrame(
            eCtx,
            width,
            height,
            demoClipIdRef.current,
            simTime,
            false
          );
        }
        eCtx.restore();

        // Apply live pixel-level quality passes (bilateral denoise, sharpen, auto color optimize)
        if (
          curSettings.denoise > 12 ||
          curSettings.sharpness > 10 ||
          curSettings.autoColorOptimize ||
          curSettings.vibrance !== 100
        ) {
          const imgData = eCtx.getImageData(0, 0, width, height);
          if (curSettings.denoise > 12) {
            applyBilateralDenoisePass(
              imgData.data,
              width,
              height,
              curSettings.denoise
            );
          }
          if (curSettings.sharpness > 10) {
            applySharpenPass(imgData.data, width, height, curSettings.sharpness);
          }
          if (curSettings.autoColorOptimize || curSettings.vibrance !== 100) {
            applyColorOptimizePass(
              imgData.data,
              curSettings.autoColorOptimize,
              curSettings.vibrance
            );
          }
          eCtx.putImageData(imgData, 0, 0);
        }

        pCtx.clearRect(0, 0, width, height);
        pCtx.drawImage(enhCanvas, 0, 0);
        hasPrev = true;
      }

      // 2b. Cinematic Shutter Motion Blur Accumulation (preserves static details, streaks moving subjects)
      const shutterBufs = shutterBufferRef.current;
      const motionBlurPct = curSettings.motionBlur ?? 0;
      if (shutterBufs && motionBlurPct > 2) {
        const timeDelta = Math.abs(simTime - lastShutterSimTime);
        if (timeDelta > 0.004) {
          // Shift shutter history frames only when playback advances
          const c2 = shutterBufs[2].getContext('2d');
          const c1 = shutterBufs[1].getContext('2d');
          const c0 = shutterBufs[0].getContext('2d');
          if (c2 && c1 && c0) {
            c2.clearRect(0, 0, width, height);
            c2.drawImage(shutterBufs[1], 0, 0);
            c1.clearRect(0, 0, width, height);
            c1.drawImage(shutterBufs[0], 0, 0);
            c0.clearRect(0, 0, width, height);
            c0.drawImage(enhCanvas, 0, 0);
            shutterCount = Math.min(3, shutterCount + 1);
            lastShutterSimTime = simTime;
          }
        }
        if (shutterCount >= 2) {
          const blurStrength = Math.min(1, motionBlurPct / 100) * 0.65;
          const weights = [0.46, 0.3, 0.24];
          eCtx.save();
          for (let sIdx = 0; sIdx < Math.min(shutterCount, 3); sIdx++) {
            eCtx.globalAlpha = blurStrength * weights[sIdx];
            eCtx.drawImage(shutterBufs[sIdx], 0, 0);
          }
          eCtx.restore();
        }
      } else {
        shutterCount = 0;
      }

      // 3. Composite Split / Side-by-Side / Full View onto stage canvas(es)
      const mode = viewModeRef.current;
      if (mode === 'side-by-side') {
        const rSide = rawSideCanvasRef.current;
        const eSide = enhSideCanvasRef.current;
        if (rSide) {
          const rsCtx = rSide.getContext('2d');
          if (rsCtx) {
            rsCtx.clearRect(0, 0, rSide.width, rSide.height);
            rsCtx.drawImage(rawCanvas, 0, 0, rSide.width, rSide.height);
          }
        }
        if (eSide) {
          const esCtx = eSide.getContext('2d');
          if (esCtx) {
            esCtx.clearRect(0, 0, eSide.width, eSide.height);
            esCtx.drawImage(enhCanvas, 0, 0, eSide.width, eSide.height);
          }
        }
      } else {
        dCtx.clearRect(0, 0, outW, outH);
        const splitX = Math.round(outW * splitRatioRef.current);

        if (mode === 'original') {
          dCtx.drawImage(rawCanvas, 0, 0, outW, outH);
        } else if (mode === 'enhanced') {
          dCtx.drawImage(enhCanvas, 0, 0, outW, outH);
        } else {
          // Left: Original
          dCtx.save();
          dCtx.beginPath();
          dCtx.rect(0, 0, splitX, outH);
          dCtx.clip();
          dCtx.drawImage(rawCanvas, 0, 0, outW, outH);
          dCtx.restore();

          // Right: Enhanced
          dCtx.save();
          dCtx.beginPath();
          dCtx.rect(splitX, 0, outW - splitX, outH);
          dCtx.clip();
          dCtx.drawImage(enhCanvas, 0, 0, outW, outH);
          dCtx.restore();

          // Crisp split hairline
          dCtx.fillStyle = 'rgba(248, 250, 252, 0.9)';
          dCtx.fillRect(splitX - 1, 0, 2, outH);
        }
      }

      rafId = requestAnimationFrame(renderFrame);
    };

    rafId = requestAnimationFrame(renderFrame);
    return () => cancelAnimationFrame(rafId);
  }, [videoElementRef]);

  const togglePlay = () => {
    const next = !isPlaying;
    isPlayingRef.current = next;
    setIsPlaying(next);
    const vid = videoElementRef.current;
    const enhVid = enhancedVideoRef.current;
    if (sourceType === 'video' && vid) {
      if (next) {
        vid.play().catch(() => {});
      } else {
        vid.pause();
      }
    }
    if (interpolatedVideoUrl && enhVid) {
      if (next) {
        enhVid.play().catch(() => {});
      } else {
        enhVid.pause();
      }
    }
  };

  const handleScrub = (val: number) => {
    setCurrentTime(val);
    const vid = videoElementRef.current;
    const enhVid = enhancedVideoRef.current;
    if (sourceType === 'video' && vid && Number.isFinite(val)) {
      vid.currentTime = val;
    }
    if (interpolatedVideoUrl && enhVid && Number.isFinite(val)) {
      enhVid.currentTime = val;
    }
  };

  const updateSplitFromPointer = (clientX: number) => {
    const container = stageContainerRef.current;
    if (!container) return;
    const rect = container.getBoundingClientRect();
    if (rect.width <= 0) return;
    const ratio = Math.min(0.95, Math.max(0.05, (clientX - rect.left) / rect.width));
    setSplitRatio(ratio);
  };

  const targetFps = getTargetFpsNumber(settings.frameInterpolation);
  const canPlayMp4 = useMemo(() => {
    if (typeof document === 'undefined') return true;
    const probe = document.createElement('video');
    return Boolean(probe.canPlayType('video/mp4; codecs="avc1.42E01E"'));
  }, []);

  return (
    <section
      aria-label="Video enhancement viewport"
      className="flex flex-col gap-4"
    >
      {/* Backing source video element (kept 1px off-flow instead of display:none to avoid background browser auto-pause) */}
      <video
        ref={videoElementRef}
        src={uploadedVideoUrl ?? undefined}
        className="pointer-events-none absolute -z-10 h-px w-px opacity-0 overflow-hidden"
        crossOrigin="anonymous"
        playsInline
        muted
        loop
      />

      {/* Backing interpolated master video element for Enhanced side */}
      <video
        ref={enhancedVideoRef}
        src={canPlayMp4 ? (interpolatedVideoUrl ?? undefined) : undefined}
        className="pointer-events-none absolute -z-10 h-px w-px opacity-0 overflow-hidden"
        crossOrigin="anonymous"
        playsInline
        muted
        loop
      />

      {/* Hidden file input */}
      <input
        ref={fileInputRef}
        type="file"
        accept="video/mp4,video/webm,video/quicktime,video/*"
        className="hidden"
        aria-label="Upload video file"
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) onUploadVideo(file);
          e.target.value = '';
        }}
      />

      {/* Top Stage Bar: Source & Compare Controls */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="inline-flex items-center gap-2 px-3.5 py-2 rounded-lg bg-[#161D2B] hover:bg-[#1E2738] border border-white/10 text-sm font-medium text-slate-100 transition-colors cursor-pointer whitespace-nowrap shrink-0"
          >
            <Upload className="w-4 h-4 text-blue-400" />
            Upload Video
          </button>

          {sourceType === 'demo' ? (
            <div className="flex flex-wrap items-center gap-1 p-1 rounded-lg bg-[#131822] border border-white/8 max-w-full">
              {DEMO_CLIPS.map((clip) => (
                <button
                  key={clip.id}
                  type="button"
                  onClick={() => onSelectDemoClip(clip.id)}
                  className={`px-2.5 sm:px-3 py-1.5 rounded-md text-xs font-medium transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                    demoClipId === clip.id
                      ? 'bg-blue-600 text-white'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  {clip.title}
                </button>
              ))}
            </div>
          ) : (
            <div className="flex flex-wrap items-center gap-3 text-xs text-slate-300 px-2">
              <span className="truncate max-w-[220px]">
                {uploadedFileName || 'Uploaded Clip'}
              </span>
              <span aria-hidden="true" className="text-slate-600">
                ·
              </span>
              <button
                type="button"
                onClick={onResetToDemo}
                className="inline-flex items-center gap-1 text-slate-400 hover:text-white transition-colors cursor-pointer whitespace-nowrap shrink-0"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                Switch to Demo Clip
              </button>
            </div>
          )}

          {interpolatedVideoUrl && (
            <button
              type="button"
              onClick={onClearInterpolatedMaster}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-emerald-950/50 border border-emerald-500/35 text-xs font-medium text-emerald-300 hover:text-white transition-colors cursor-pointer whitespace-nowrap shrink-0"
            >
              <RotateCcw className="w-3 h-3" />
              Reset Master
            </button>
          )}
        </div>

        {/* View Mode Switch */}
        <div
          role="group"
          aria-label="Comparison view mode"
          className="flex flex-wrap items-center gap-1 p-1 rounded-lg bg-[#131822] border border-white/8"
        >
          {(
            [
              { id: 'split', label: 'Split' },
              { id: 'side-by-side', label: 'Side-by-Side' },
              { id: 'enhanced', label: 'Enhanced' },
              { id: 'original', label: 'Original' },
            ] as const
          ).map((mode) => (
            <button
              key={mode.id}
              type="button"
              aria-pressed={viewMode === mode.id}
              data-testid={`view-mode-${mode.id}`}
              onClick={() => setViewMode(mode.id)}
              className={`px-3 py-1.5 rounded-md text-xs font-medium transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                viewMode === mode.id
                  ? 'bg-slate-800 text-white'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              {mode.label}
            </button>
          ))}
        </div>
      </div>

      {/* Side-by-Side Real-Time Split-Screen Preview */}
      {viewMode === 'side-by-side' && (
        <div
          data-testid="side-by-side-stage"
          className="grid grid-cols-1 sm:grid-cols-2 gap-3"
        >
          <div
            data-testid="side-by-side-raw"
            className="relative w-full aspect-video rounded-xl overflow-hidden bg-[#06080C] border border-white/10 select-none"
          >
            <canvas
              ref={rawSideCanvasRef}
              width={640}
              height={360}
              className="w-full h-full block object-cover"
            />
            <div className="pointer-events-none absolute top-2.5 left-2.5 px-2.5 py-1 rounded bg-black/70 text-xs font-medium text-slate-200">
              Raw Input
            </div>
          </div>

          <div
            data-testid="side-by-side-enhanced"
            className="relative w-full aspect-video rounded-xl overflow-hidden bg-[#06080C] border border-blue-500/35 select-none"
          >
            <canvas
              ref={enhSideCanvasRef}
              width={640}
              height={360}
              className="w-full h-full block object-cover"
            />
            {showSvgOverlay && sanitizedSvgOverlay && (
              <div
                data-testid="svg-overlay-preview-side"
                className="pointer-events-none absolute inset-0"
              >
                <div
                  className="w-full h-full [&>svg]:w-full [&>svg]:h-full [&>svg]:block"
                  dangerouslySetInnerHTML={{ __html: sanitizedSvgOverlay }}
                />
              </div>
            )}
            <div className="pointer-events-none absolute top-2.5 left-2.5 px-2.5 py-1 rounded bg-black/70 text-xs font-medium text-blue-300">
              Enhanced · {targetFps}fps · {settings.resolution.toUpperCase()}
              {settings.motionBlur > 0 ? ` · Blur ${settings.motionBlur}%` : ''}
            </div>
          </div>
        </div>
      )}

      {/* Main 16:9 Stage Canvas + Sanitized SVG Overlay + Split Handle */}
      <div
        ref={stageContainerRef}
        data-testid="video-stage"
        onPointerMove={(e) => {
          if (isDraggingSplit) updateSplitFromPointer(e.clientX);
        }}
        onPointerUp={() => setIsDraggingSplit(false)}
        onPointerLeave={() => setIsDraggingSplit(false)}
        className={
          viewMode === 'side-by-side'
            ? 'hidden'
            : 'relative w-full aspect-video rounded-xl overflow-hidden bg-[#06080C] border border-white/10 select-none'
        }
      >
        <canvas
          ref={displayCanvasRef}
          data-testid="video-stage-canvas"
          width={960}
          height={540}
          className="w-full h-full block object-cover"
        />

        {/* Sanitized Editable SVG Overlay */}
        {showSvgOverlay && sanitizedSvgOverlay && viewMode !== 'original' && (
          <div
            data-testid="svg-overlay-preview"
            className="pointer-events-none absolute inset-0"
          >
            <div
              className="w-full h-full [&>svg]:w-full [&>svg]:h-full [&>svg]:block"
              dangerouslySetInnerHTML={{ __html: sanitizedSvgOverlay }}
            />
          </div>
        )}

        {/* Measured Contrast Labels */}
        {viewMode === 'split' && (
          <>
            <div className="pointer-events-none absolute top-3 left-3 px-2.5 py-1 rounded bg-black/65 text-xs font-medium text-slate-200">
              Original
            </div>
            <div className="pointer-events-none absolute top-3 right-3 px-2.5 py-1 rounded bg-black/65 text-xs font-medium text-blue-300">
              Enhanced · {targetFps}fps · {settings.resolution.toUpperCase()}
              {settings.motionBlur > 0 ? ` · Blur ${settings.motionBlur}%` : ''}
            </div>
          </>
        )}

        {/* Draggable Split Comparison Slider */}
        {viewMode === 'split' && (
          <button
            type="button"
            aria-label="Drag comparison split slider"
            data-testid="split-slider-handle"
            onPointerDown={(e) => {
              e.currentTarget.setPointerCapture(e.pointerId);
              setIsDraggingSplit(true);
              updateSplitFromPointer(e.clientX);
            }}
            onKeyDown={(e) => {
              if (e.key === 'ArrowLeft') {
                setSplitRatio((r) => Math.max(0.05, r - 0.05));
              } else if (e.key === 'ArrowRight') {
                setSplitRatio((r) => Math.min(0.95, r + 0.05));
              }
            }}
            style={{ left: `${splitRatio * 100}%` }}
            className="absolute top-0 bottom-0 -translate-x-1/2 w-8 flex items-center justify-center cursor-ew-resize group focus-visible:outline-none"
          >
            <span className="w-8 h-8 rounded-full bg-slate-900/90 border border-white/40 flex items-center justify-center shadow-lg group-hover:scale-110 transition-transform">
              <SlidersHorizontal className="w-3.5 h-3.5 text-white" />
            </span>
          </button>
        )}
      </div>

      {/* Smooth Transport & Scrubber Bar */}
      <div className="flex flex-wrap items-center gap-4 px-4 py-3 rounded-xl bg-[#131822] border border-white/8">
        <button
          type="button"
          onClick={togglePlay}
          aria-label={isPlaying ? 'Pause video playback' : 'Play video playback'}
          className="w-10 h-10 rounded-lg bg-blue-600 hover:bg-blue-500 text-white flex items-center justify-center transition-colors cursor-pointer shrink-0"
        >
          {isPlaying ? (
            <Pause className="w-4 h-4" />
          ) : (
            <Play className="w-4 h-4 ml-0.5" />
          )}
        </button>

        <div className="flex-1 min-w-[180px] flex items-center gap-3">
          <label htmlFor="timeline-scrubber" className="sr-only">
            Timeline position
          </label>
          <input
            id="timeline-scrubber"
            type="range"
            min={0}
            max={duration || 6}
            step={0.02}
            value={Math.min(currentTime, duration || 6)}
            onChange={(e) => handleScrub(Number(e.target.value))}
            className="studio-slider w-full"
          />
        </div>

        <div className="flex items-center gap-3 text-xs text-slate-400 font-mono-tabular shrink-0">
          <span>
            {formatTimecode(currentTime)} / {formatTimecode(duration)}
          </span>
          <span aria-hidden="true" className="text-slate-600">
            ·
          </span>
          <span className="text-slate-200">{targetFps} FPS</span>
          <span aria-hidden="true" className="text-slate-600">
            ·
          </span>
          <span className="text-slate-200">
            {settings.resolution.toUpperCase()}
          </span>
        </div>
      </div>
    </section>
  );
};
