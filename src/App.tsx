import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import DOMPurify from 'dompurify';
import { AnimatePresence, motion } from 'motion/react';
import {
  AlertCircle,
  CheckCircle2,
  Download,
  Loader2,
  X,
} from 'lucide-react';
import { VideoStage } from './components/VideoStage';
import { EnhancePanel } from './components/EnhancePanel';
import { SvgLayersPanel } from './components/SvgLayersPanel';
import {
  AuditAndPlanPanel,
  AuditResult,
  DeepPlanResult,
} from './components/AuditAndPlanPanel';
import { DEMO_CLIPS, DemoClipSpec } from './utils/demoClips';
import {
  composeSvgFromLayers,
  EditableSvgLayer,
  ParsedSvgDocument,
  parseSvgLayers,
  reorderLayer,
  STARTER_SVG_TEMPLATES,
  toggleLayerVisibility,
  updateLayerColor,
  updateLayerOpacity,
  updateLayerText,
} from './utils/svgLayers';
import {
  DEFAULT_ENHANCEMENT_SETTINGS,
  ENHANCEMENT_PRESETS,
  EnhancementSettings,
  normalizeSettings,
  PresetId,
} from './utils/videoMath';
import {
  exportEnhancedVideo,
  triggerBlobDownload,
} from './utils/videoExporter';
import { sleepUnthrottled } from './utils/keepAlive';
import {
  InterpolationStats,
  interpolateVideoOnDevice,
} from './utils/motionInterpolator';
import {
  auditVideoFrameLocally,
  deriveSettingsFromInstructions,
  generateDeepPlanLocally,
  generateLayeredSvgLocally,
  refineEnhancementInstructions,
  suggestOverlayCopyLocally,
  upscaleKeyframeLocally,
} from './utils/freeStudioEngines';

type StudioTab = 'enhance' | 'layers' | 'audit' | 'plan';

const STORAGE_KEY_SETTINGS = 'motioncraft_settings_v1';

function loadSavedSettings(): EnhancementSettings {
  try {
    const raw = localStorage.getItem(STORAGE_KEY_SETTINGS);
    if (!raw) return DEFAULT_ENHANCEMENT_SETTINGS;
    return normalizeSettings(JSON.parse(raw));
  } catch {
    return DEFAULT_ENHANCEMENT_SETTINGS;
  }
}

export default function App() {
  const [activeTab, setActiveTab] = useState<StudioTab>('enhance');
  const [settings, setSettings] = useState<EnhancementSettings>(loadSavedSettings);
  const [activePreset, setActivePreset] = useState<PresetId | null>(
    'cinematic_smooth'
  );

  // Video source state
  const [sourceType, setSourceType] = useState<'demo' | 'video'>('demo');
  const [demoClipId, setDemoClipId] = useState<DemoClipSpec['id']>('alpine_drone');
  const [uploadedFile, setUploadedFile] = useState<File | null>(null);
  const [uploadedVideoUrl, setUploadedVideoUrl] = useState<string | null>(null);

  // Free on-device interpolated master state
  const [interpolatedVideoUrl, setInterpolatedVideoUrl] = useState<string | null>(
    null
  );
  const [interpolatedBlob, setInterpolatedBlob] = useState<Blob | null>(null);
  const [interpolatedFilename, setInterpolatedFilename] = useState<string | null>(
    null
  );
  const [interpolationStats, setInterpolationStats] =
    useState<InterpolationStats | null>(null);

  const videoElementRef = useRef<HTMLVideoElement | null>(null);
  const captureFrameRef = useRef<() => string | null>(() => null);

  // Free On-Device Mastering & Upscale states
  const [aiPrompt, setAiPrompt] = useState(
    'Smooth all camera and subject motion to fluid 60fps optical flow, remove handheld shake, sharpen fine edges, and balance cinematic highlights.'
  );
  const [isMastering, setIsMastering] = useState(false);
  const [isInterpolating, setIsInterpolating] = useState(false);
  const [interpolationProgress, setInterpolationProgress] = useState(0);
  const [interpolationStage, setInterpolationStage] = useState('');
  const [isUpscalingFrame, setIsUpscalingFrame] = useState(false);
  const [upscaledFrameUrl, setUpscaledFrameUrl] = useState<string | null>(null);

  // Editable SVG Layers states
  const [activeTemplateId, setActiveTemplateId] = useState<string>(
    STARTER_SVG_TEMPLATES[0].id
  );
  const [svgDoc, setSvgDoc] = useState<ParsedSvgDocument>(() =>
    parseSvgLayers(STARTER_SVG_TEMPLATES[0].svg)
  );
  const [showSvgOverlay, setShowSvgOverlay] = useState(true);
  const [includeOverlayInDownload, setIncludeOverlayInDownload] = useState(true);
  const [isGeneratingSvg, setIsGeneratingSvg] = useState(false);

  // Free Telemetry Audit & Deep Restoration Plan states
  const [isAuditing, setIsAuditing] = useState(false);
  const [auditResult, setAuditResult] = useState<AuditResult | null>(null);
  const [isPlanning, setIsPlanning] = useState(false);
  const [deepPlan, setDeepPlan] = useState<DeepPlanResult | null>(null);

  // Export & Download states
  const [isExporting, setIsExporting] = useState(false);
  const [exportProgress, setExportProgress] = useState(0);
  const [exportStage, setExportStage] = useState('');
  const [lastDownload, setLastDownload] = useState<{
    url: string;
    filename: string;
  } | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY_SETTINGS, JSON.stringify(settings));
    } catch {
      // Ignore quota errors
    }
  }, [settings]);

  useEffect(() => {
    return () => {
      if (uploadedVideoUrl) URL.revokeObjectURL(uploadedVideoUrl);
    };
  }, [uploadedVideoUrl]);

  useEffect(() => {
    return () => {
      if (interpolatedVideoUrl) URL.revokeObjectURL(interpolatedVideoUrl);
    };
  }, [interpolatedVideoUrl]);

  useEffect(() => {
    return () => {
      if (lastDownload?.url) URL.revokeObjectURL(lastDownload.url);
    };
  }, [lastDownload]);

  // Keep studio session warm across extended periods of user inactivity
  useEffect(() => {
    let active = true;
    const keepSessionWarm = async () => {
      while (active) {
        await sleepUnthrottled(180_000);
        if (!active) break;
        await fetch('/api/health', { cache: 'no-store' }).catch(() => {});
      }
    };
    void keepSessionWarm();
    return () => {
      active = false;
    };
  }, []);

  const clearInterpolatedMaster = useCallback(() => {
    setInterpolatedVideoUrl(null);
    setInterpolatedBlob(null);
    setInterpolatedFilename(null);
    setInterpolationStats(null);
  }, []);

  const sanitizedSvgOverlay = useMemo(() => {
    const raw = composeSvgFromLayers(svgDoc);
    return DOMPurify.sanitize(raw, { USE_PROFILES: { svg: true } });
  }, [svgDoc]);

  const handleApplyPreset = (presetId: PresetId) => {
    const preset = ENHANCEMENT_PRESETS.find((p) => p.id === presetId);
    if (!preset) return;
    setActivePreset(presetId);
    setSettings(preset.settings);
  };

  const handleSettingsChange = (next: EnhancementSettings) => {
    setActivePreset(null);
    setSettings(next);
  };

  const handleUploadVideo = (file: File) => {
    if (uploadedVideoUrl) URL.revokeObjectURL(uploadedVideoUrl);
    const nextUrl = URL.createObjectURL(file);
    setUploadedFile(file);
    setUploadedVideoUrl(nextUrl);
    clearInterpolatedMaster();
    setSourceType('video');
    setErrorMessage(null);
  };

  const handleResetToDemo = () => {
    if (uploadedVideoUrl) URL.revokeObjectURL(uploadedVideoUrl);
    setUploadedFile(null);
    setUploadedVideoUrl(null);
    clearInterpolatedMaster();
    setSourceType('demo');
  };

  const handleCaptureFrameReady = useCallback(
    (getter: () => string | null) => {
      captureFrameRef.current = getter;
    },
    []
  );

  // Download mastered smooth video (100% free client-side pipeline)
  const handleDownloadMasterVideo = async () => {
    if (isExporting) return;
    setErrorMessage(null);
    setIsExporting(true);
    setExportProgress(0);
    setExportStage('Preparing mastering pipeline');

    try {
      const clipSpec = DEMO_CLIPS.find((c) => c.id === demoClipId);
      const vidEl = videoElementRef.current;
      const exportDuration =
        sourceType === 'video' &&
        vidEl &&
        Number.isFinite(vidEl.duration) &&
        vidEl.duration > 0.2
          ? vidEl.duration
          : clipSpec?.durationSec ?? 6;

      const { blob, filename } = await exportEnhancedVideo({
        sourceType,
        demoClipId,
        videoElement: vidEl,
        uploadedFile,
        uploadedFileUrl: uploadedVideoUrl,
        durationSec: exportDuration,
        settings,
        sanitizedSvgOverlay,
        includeSvgOverlay: showSvgOverlay && includeOverlayInDownload,
        onProgress: (pct, stage) => {
          setExportProgress(pct);
          if (stage) setExportStage(stage);
        },
      });

      triggerBlobDownload(blob, filename);

      if (lastDownload?.url) URL.revokeObjectURL(lastDownload.url);
      const persistentUrl = URL.createObjectURL(blob);
      setLastDownload({ url: persistentUrl, filename });
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : 'Failed to export video.'
      );
    } finally {
      setIsExporting(false);
      setExportStage('');
    }
  };

  const handleDownloadInterpolatedMaster = () => {
    if (!interpolatedBlob || !interpolatedFilename) return;
    triggerBlobDownload(interpolatedBlob, interpolatedFilename);
    if (lastDownload?.url) URL.revokeObjectURL(lastDownload.url);
    setLastDownload({
      url: URL.createObjectURL(interpolatedBlob),
      filename: interpolatedFilename,
    });
  };

  // Free On-Device Optical-Flow Motion Interpolation Pipeline
  const executeInterpolation = async (activeSettings: EnhancementSettings) => {
    setErrorMessage(null);
    setIsInterpolating(true);
    setInterpolationProgress(0);
    setInterpolationStage('Initializing optical flow');

    try {
      const clipSpec = DEMO_CLIPS.find((c) => c.id === demoClipId);
      const vidEl = videoElementRef.current;
      const clipDur =
        sourceType === 'video' &&
        vidEl &&
        Number.isFinite(vidEl.duration) &&
        vidEl.duration > 0.2
          ? vidEl.duration
          : clipSpec?.durationSec ?? 6;

      const result = await interpolateVideoOnDevice({
        sourceType,
        demoClipId,
        uploadedFile,
        uploadedFileUrl: uploadedVideoUrl,
        durationSec: clipDur,
        settings: activeSettings,
        onProgress: (pct, stage) => {
          setInterpolationProgress(pct);
          setInterpolationStage(stage);
        },
      });

      setInterpolatedVideoUrl(result.url);
      setInterpolatedBlob(result.blob);
      setInterpolatedFilename(result.filename);
      setInterpolationStats(result.stats);
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : 'Motion interpolation failed.'
      );
    } finally {
      setIsInterpolating(false);
      setInterpolationStage('');
    }
  };

  const handleRunInterpolate = async () => {
    await executeInterpolation(settings);
  };

  // Parse instructions into calibrated settings & execute free interpolation
  const handleRunInstructionMaster = async () => {
    setIsMastering(true);
    try {
      const tuned = deriveSettingsFromInstructions(aiPrompt, settings);
      setActivePreset(null);
      setSettings(tuned);
      await executeInterpolation(tuned);
    } finally {
      setIsMastering(false);
    }
  };

  const handleRefinePrompt = () => {
    setErrorMessage(null);
    setAiPrompt((prev) => refineEnhancementInstructions(prev, settings));
  };

  const handleUpscaleKeyframe = async (imageSize: '2K' | '4K') => {
    setErrorMessage(null);
    setIsUpscalingFrame(true);
    try {
      const frameDataUrl = captureFrameRef.current();
      if (!frameDataUrl) {
        throw new Error('Could not capture frame from video stage.');
      }
      const upscaled = await upscaleKeyframeLocally(
        frameDataUrl,
        imageSize,
        settings
      );
      setUpscaledFrameUrl(upscaled);
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : 'Frame upscale failed.'
      );
    } finally {
      setIsUpscalingFrame(false);
    }
  };

  // SVG Layer handlers
  const handleSelectSvgTemplate = (templateId: string) => {
    const tpl = STARTER_SVG_TEMPLATES.find((t) => t.id === templateId);
    if (!tpl) return;
    setActiveTemplateId(templateId);
    setSvgDoc(parseSvgLayers(tpl.svg));
  };

  const updateLayers = (
    updater: (prev: EditableSvgLayer[]) => EditableSvgLayer[]
  ) => {
    setSvgDoc((prev) => ({ ...prev, layers: updater(prev.layers) }));
  };

  const handleGenerateLayeredSvg = (prompt: string) => {
    setErrorMessage(null);
    setIsGeneratingSvg(true);
    try {
      const generated = generateLayeredSvgLocally(prompt, '16:9');
      const safeSvg = DOMPurify.sanitize(generated, {
        USE_PROFILES: { svg: true },
      });
      setActiveTemplateId('custom-vector');
      setSvgDoc(parseSvgLayers(safeSvg));
      setShowSvgOverlay(true);
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : 'SVG layer generation failed.'
      );
    } finally {
      setIsGeneratingSvg(false);
    }
  };

  const handleSuggestOverlayCopy = (scenePrompt: string) => {
    setErrorMessage(null);
    return suggestOverlayCopyLocally(scenePrompt);
  };

  const handleExportSvg = () => {
    const blob = new Blob([sanitizedSvgOverlay], {
      type: 'image/svg+xml;charset=utf-8',
    });
    triggerBlobDownload(blob, `motioncraft-overlay-${activeTemplateId}.svg`);
  };

  // Free Pixel-Measured Quality & Motion Audit
  const handleRunAudit = async () => {
    setErrorMessage(null);
    setIsAuditing(true);
    try {
      const frameDataUrl = captureFrameRef.current();
      const result = await auditVideoFrameLocally(frameDataUrl, settings);
      setAuditResult(result);
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : 'Quality audit failed.'
      );
    } finally {
      setIsAuditing(false);
    }
  };

  // Free Deep Restoration & Motion Engineering Plan
  const handleRunDeepPlan = async (goal: string) => {
    setErrorMessage(null);
    setIsPlanning(true);
    try {
      const frameDataUrl = captureFrameRef.current();
      const plan = await generateDeepPlanLocally(goal, frameDataUrl, settings);
      setDeepPlan(plan);
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : 'Deep analysis failed.'
      );
    } finally {
      setIsPlanning(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#0B0E14] text-slate-100 flex flex-col">
      {/* 3-Zone Top Bar Contract */}
      <header className="border-b border-white/8 bg-[#0B0E14]/95 backdrop-blur-sm sticky top-0 z-30">
        <div className="max-w-[1440px] mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-4 sm:gap-8">
          {/* Zone 1: Single-line Brand Wordmark */}
          <a
            href="/"
            className="font-display text-base sm:text-lg font-bold tracking-tight text-white whitespace-nowrap shrink-0"
          >
            MotionCraft Studio
          </a>

          {/* Zone 2: Concise single-line navigation tabs */}
          <nav
            aria-label="Studio workspace sections"
            className="hidden md:flex items-center gap-6 text-sm font-medium"
          >
            {(
              [
                { id: 'enhance', label: 'Motion & Quality' },
                { id: 'layers', label: 'SVG Layers' },
                { id: 'audit', label: 'Quality Audit' },
                { id: 'plan', label: 'Deep Plan' },
              ] as const
            ).map((tab) => {
              const active = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setActiveTab(tab.id)}
                  className={`py-1 transition-colors cursor-pointer whitespace-nowrap shrink-0 border-b-2 ${
                    active
                      ? 'text-white border-blue-500'
                      : 'text-slate-400 border-transparent hover:text-slate-200'
                  }`}
                >
                  {tab.label}
                </button>
              );
            })}
          </nav>

          {/* Zone 3: 1 Primary CTA */}
          <div className="flex items-center shrink-0">
            <button
              type="button"
              onClick={handleDownloadMasterVideo}
              disabled={isExporting}
              data-testid="download-video-btn"
              className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 text-xs sm:text-sm font-semibold text-white transition-colors cursor-pointer disabled:opacity-60 whitespace-nowrap shrink-0"
            >
              {isExporting ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span className="font-mono-tabular">
                    {exportStage
                      ? `${exportStage} · ${exportProgress}%`
                      : `Rendering ${exportProgress}%`}
                  </span>
                </>
              ) : (
                <>
                  <Download className="w-4 h-4" />
                  <span>Download Video</span>
                </>
              )}
            </button>
          </div>
        </div>

        {/* Mobile Workspace Tab Row */}
        <div className="md:hidden border-t border-white/8 px-3 py-1.5 flex items-center gap-1 overflow-x-auto">
          {(
            [
              { id: 'enhance', label: 'Motion' },
              { id: 'layers', label: 'SVG Layers' },
              { id: 'audit', label: 'Audit' },
              { id: 'plan', label: 'Deep Plan' },
            ] as const
          ).map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTab(tab.id)}
              className={`px-3 py-1.5 rounded-md text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer ${
                activeTab === tab.id
                  ? 'bg-blue-600 text-white'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </header>

      {/* Main Studio Workspace */}
      <main className="flex-1 max-w-[1440px] w-full mx-auto px-4 sm:px-6 py-6 flex flex-col gap-5">
        {/* Error or Download Notification Strip */}
        {errorMessage && (
          <div
            role="alert"
            className="flex items-center justify-between gap-3 px-4 py-3 rounded-lg bg-red-950/50 border border-red-500/40 text-xs text-red-200"
          >
            <div className="flex items-center gap-2.5 min-w-0">
              <AlertCircle className="w-4 h-4 text-red-400 shrink-0" />
              <span className="truncate">{errorMessage}</span>
            </div>
            <button
              type="button"
              aria-label="Dismiss error message"
              onClick={() => setErrorMessage(null)}
              className="p-1 text-red-300 hover:text-white cursor-pointer shrink-0"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        {lastDownload && (
          <div
            data-testid="download-ready-banner"
            className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5 rounded-lg bg-emerald-950/40 border border-emerald-500/35 text-xs text-emerald-200"
          >
            <div className="flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
              <span>
                Mastered smooth video ready:{' '}
                <strong className="font-mono-tabular text-white">
                  {lastDownload.filename}
                </strong>
              </span>
            </div>
            <div className="flex items-center gap-3">
              <a
                href={lastDownload.url}
                download={lastDownload.filename}
                className="font-semibold text-emerald-300 hover:text-white underline underline-offset-2"
              >
                Save Again
              </a>
              <button
                type="button"
                aria-label="Dismiss download confirmation"
                onClick={() => setLastDownload(null)}
                className="text-emerald-400 hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>
        )}

        {/* Primary Split: Video Stage (Left/Center) + Inspector Rail (Right) */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          <div className="lg:col-span-8 flex flex-col gap-5">
            <VideoStage
              sourceType={sourceType}
              demoClipId={demoClipId}
              onSelectDemoClip={(id) => {
                setDemoClipId(id);
                setSourceType('demo');
                clearInterpolatedMaster();
              }}
              uploadedVideoUrl={uploadedVideoUrl}
              uploadedFileName={uploadedFile?.name ?? null}
              interpolatedVideoUrl={interpolatedVideoUrl}
              onClearInterpolatedMaster={clearInterpolatedMaster}
              onUploadVideo={handleUploadVideo}
              onResetToDemo={handleResetToDemo}
              settings={settings}
              sanitizedSvgOverlay={sanitizedSvgOverlay}
              showSvgOverlay={showSvgOverlay}
              isBusy={isInterpolating || isExporting || isMastering}
              videoElementRef={videoElementRef}
              onCaptureFrameReady={handleCaptureFrameReady}
            />

            {/* Clean Metadata & Mastering Summary Row */}
            <div className="flex flex-wrap items-center justify-between gap-4 px-4 py-3 rounded-xl bg-[#131822] border border-white/8 text-xs text-slate-400">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-slate-200 font-medium">
                  Active Pipeline
                </span>
                <span aria-hidden="true">·</span>
                <span className="font-mono-tabular">
                  Smoothing {settings.temporalSmoothing}%
                </span>
                <span aria-hidden="true">·</span>
                <span className="font-mono-tabular">
                  Stabilizer {settings.stabilization}%
                </span>
                <span aria-hidden="true">·</span>
                <span className="font-mono-tabular">
                  Sharpness {settings.sharpness}%
                </span>
                {settings.motionBlur > 0 && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono-tabular text-blue-300">
                      Motion Blur {settings.motionBlur}%
                    </span>
                  </>
                )}
              </div>
              <div className="flex items-center gap-2">
                <span>SVG Overlay</span>
                <span aria-hidden="true">·</span>
                <span className="text-slate-200">
                  {showSvgOverlay
                    ? `${svgDoc.layers.filter((l) => l.visible).length} visible layers`
                    : 'Hidden'}
                </span>
              </div>
            </div>
          </div>

          {/* Right Inspector Rail */}
          <aside
            aria-label="Mastering controls"
            className="lg:col-span-4 rounded-xl bg-[#131822] border border-white/8 p-5"
          >
            <AnimatePresence mode="wait">
              <motion.div
                key={activeTab}
                initial={{ opacity: 0, y: 6 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -4 }}
                transition={{ duration: 0.16, ease: [0.16, 1, 0.3, 1] }}
              >
                {activeTab === 'enhance' && (
                  <EnhancePanel
                    settings={settings}
                    activePreset={activePreset}
                    onChangeSettings={handleSettingsChange}
                    onApplyPreset={handleApplyPreset}
                    aiPrompt={aiPrompt}
                    onChangeAiPrompt={setAiPrompt}
                    onRunInstructionMaster={handleRunInstructionMaster}
                    isMastering={isMastering}
                    onRunInterpolate={handleRunInterpolate}
                    isInterpolating={isInterpolating}
                    interpolationProgress={interpolationProgress}
                    interpolationStage={interpolationStage}
                    interpolationStats={interpolationStats}
                    interpolatedVideoUrl={interpolatedVideoUrl}
                    interpolatedFilename={interpolatedFilename}
                    onDownloadInterpolatedMaster={
                      handleDownloadInterpolatedMaster
                    }
                    onRefinePrompt={handleRefinePrompt}
                    onUpscaleKeyframe={handleUpscaleKeyframe}
                    isUpscalingFrame={isUpscalingFrame}
                    upscaledFrameUrl={upscaledFrameUrl}
                  />
                )}

                {activeTab === 'layers' && (
                  <SvgLayersPanel
                    layers={svgDoc.layers}
                    activeTemplateId={activeTemplateId}
                    onSelectTemplate={handleSelectSvgTemplate}
                    onToggleLayer={(id) =>
                      updateLayers((prev) => toggleLayerVisibility(prev, id))
                    }
                    onReorderLayer={(id, dir) =>
                      updateLayers((prev) => reorderLayer(prev, id, dir))
                    }
                    onUpdateText={(id, idx, val) =>
                      updateLayers((prev) => updateLayerText(prev, id, idx, val))
                    }
                    onUpdateColor={(id, color) =>
                      updateLayers((prev) => updateLayerColor(prev, id, color))
                    }
                    onUpdateOpacity={(id, op) =>
                      updateLayers((prev) => updateLayerOpacity(prev, id, op))
                    }
                    showOverlay={showSvgOverlay}
                    onToggleShowOverlay={setShowSvgOverlay}
                    includeOverlayInDownload={includeOverlayInDownload}
                    onToggleIncludeInDownload={setIncludeOverlayInDownload}
                    onExportSvg={handleExportSvg}
                    onGenerateLayeredSvg={handleGenerateLayeredSvg}
                    isGeneratingSvg={isGeneratingSvg}
                    onSuggestCopy={handleSuggestOverlayCopy}
                  />
                )}

                {activeTab === 'audit' && (
                  <AuditAndPlanPanel
                    mode="audit"
                    onRunAudit={handleRunAudit}
                    isAuditing={isAuditing}
                    auditResult={auditResult}
                    onApplyPreset={(presetId) => {
                      handleApplyPreset(presetId);
                      setActiveTab('enhance');
                    }}
                    onRunDeepPlan={handleRunDeepPlan}
                    isPlanning={isPlanning}
                    deepPlan={deepPlan}
                    onApplyDeepSettings={(newSettings, prompt) => {
                      setSettings(newSettings);
                      if (prompt) setAiPrompt(prompt);
                      setActiveTab('enhance');
                    }}
                  />
                )}

                {activeTab === 'plan' && (
                  <AuditAndPlanPanel
                    mode="plan"
                    onRunAudit={handleRunAudit}
                    isAuditing={isAuditing}
                    auditResult={auditResult}
                    onApplyPreset={(presetId) => {
                      handleApplyPreset(presetId);
                      setActiveTab('enhance');
                    }}
                    onRunDeepPlan={handleRunDeepPlan}
                    isPlanning={isPlanning}
                    deepPlan={deepPlan}
                    onApplyDeepSettings={(newSettings, prompt) => {
                      setSettings(newSettings);
                      if (prompt) setAiPrompt(prompt);
                      setActiveTab('enhance');
                    }}
                  />
                )}
              </motion.div>
            </AnimatePresence>
          </aside>
        </div>
      </main>
    </div>
  );
}
