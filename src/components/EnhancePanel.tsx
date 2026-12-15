import React, { useState } from 'react';
import {
  Download,
  Film,
  Loader2,
  Maximize2,
  Sparkles,
  Wand2,
} from 'lucide-react';
import {
  ENHANCEMENT_PRESETS,
  EnhancementSettings,
  PresetId,
  TargetFpsMode,
  TargetResolution,
} from '../utils/videoMath';

import { InterpolationStats } from '../utils/motionInterpolator';

interface EnhancePanelProps {
  settings: EnhancementSettings;
  activePreset: PresetId | null;
  onChangeSettings: (next: EnhancementSettings) => void;
  onApplyPreset: (presetId: PresetId) => void;
  aiPrompt: string;
  onChangeAiPrompt: (val: string) => void;
  onRunInstructionMaster: () => Promise<void>;
  isMastering: boolean;
  onRunInterpolate: () => Promise<void>;
  isInterpolating: boolean;
  interpolationProgress: number;
  interpolationStage: string;
  interpolationStats: InterpolationStats | null;
  interpolatedVideoUrl: string | null;
  interpolatedFilename: string | null;
  onDownloadInterpolatedMaster: () => void;
  onRefinePrompt: () => void;
  onUpscaleKeyframe: (size: '2K' | '4K') => Promise<void>;
  isUpscalingFrame: boolean;
  upscaledFrameUrl: string | null;
}

export const EnhancePanel: React.FC<EnhancePanelProps> = ({
  settings,
  activePreset,
  onChangeSettings,
  onApplyPreset,
  aiPrompt,
  onChangeAiPrompt,
  onRunInstructionMaster,
  isMastering,
  onRunInterpolate,
  isInterpolating,
  interpolationProgress,
  interpolationStage,
  interpolationStats,
  interpolatedVideoUrl,
  interpolatedFilename,
  onDownloadInterpolatedMaster,
  onRefinePrompt,
  onUpscaleKeyframe,
  isUpscalingFrame,
  upscaledFrameUrl,
}) => {
  const [upscaleSize, setUpscaleSize] = useState<'2K' | '4K'>('2K');

  const updateField = <K extends keyof EnhancementSettings>(
    key: K,
    value: EnhancementSettings[K]
  ) => {
    onChangeSettings({ ...settings, [key]: value });
  };

  const targetInterpFps =
    settings.frameInterpolation === 'native'
      ? '60FPS'
      : settings.frameInterpolation.toUpperCase();

  return (
    <div className="flex flex-col gap-6">
      {/* Presets */}
      <div className="flex flex-col gap-3">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-semibold text-slate-100">
            Mastering Presets
          </h2>
          <span className="text-xs text-slate-400">One-click profiles</span>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
          {ENHANCEMENT_PRESETS.map((preset) => {
            const selected = activePreset === preset.id;
            return (
              <button
                key={preset.id}
                type="button"
                onClick={() => onApplyPreset(preset.id)}
                className={`text-left p-3 rounded-lg border transition-colors cursor-pointer ${
                  selected
                    ? 'bg-blue-600/15 border-blue-500 text-white'
                    : 'bg-[#161D2B]/60 border-white/8 text-slate-300 hover:border-white/20'
                }`}
              >
                <div className="text-xs font-semibold">{preset.name}</div>
                <div className="text-[11px] text-slate-400 mt-1 leading-snug">
                  {preset.summary}
                </div>
              </button>
            );
          })}
        </div>
      </div>

      {/* Smooth Motion Pipeline */}
      <div className="pt-5 border-t border-white/8 flex flex-col gap-4">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-semibold text-slate-100">
            Motion Smoothing & Stabilization
          </h2>
          <span className="text-xs text-slate-400 font-mono-tabular">
            {settings.frameInterpolation === 'native'
              ? '24fps'
              : settings.frameInterpolation}
          </span>
        </div>

        {/* Target Interpolation Frame Rate Selector */}
        <div className="flex flex-col gap-1.5">
          <div className="flex items-center justify-between">
            <span className="text-xs text-slate-400">
              Target Interpolation Frame Rate
            </span>
            <span className="text-[11px] text-slate-500 font-mono-tabular">
              {settings.frameInterpolation === 'native'
                ? '24fps source'
                : `${settings.frameInterpolation.toUpperCase()} master`}
            </span>
          </div>
          <div
            role="group"
            aria-label="Target interpolation frame rate"
            data-testid="fps-target-selector"
            className="grid grid-cols-4 gap-1 p-1 rounded-lg bg-[#0B0E14] border border-white/8"
          >
            {(['native', '30fps', '60fps', '120fps'] as TargetFpsMode[]).map(
              (fps) => (
                <button
                  key={fps}
                  type="button"
                  aria-pressed={settings.frameInterpolation === fps}
                  data-testid={`fps-option-${fps}`}
                  onClick={() => updateField('frameInterpolation', fps)}
                  className={`py-1.5 rounded-md text-xs font-medium transition-colors cursor-pointer ${
                    settings.frameInterpolation === fps
                      ? 'bg-blue-600 text-white'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  {fps === 'native' ? 'Native' : fps.toUpperCase()}
                </button>
              )
            )}
          </div>
        </div>

        <SliderControl
          id="temporal-smoothing"
          label="Temporal Motion Smoothing"
          value={settings.temporalSmoothing}
          min={0}
          max={100}
          unit="%"
          onChange={(v) => updateField('temporalSmoothing', v)}
        />

        <SliderControl
          id="camera-stabilization"
          label="Camera Shake Stabilization"
          value={settings.stabilization}
          min={0}
          max={100}
          unit="%"
          onChange={(v) => updateField('stabilization', v)}
        />

        <SliderControl
          id="ai-interpolation-strength"
          label="Motion Interpolation Flow"
          value={settings.aiInterpolationStrength}
          min={0}
          max={100}
          unit="%"
          onChange={(v) => updateField('aiInterpolationStrength', v)}
        />

        <div className="flex flex-col gap-2.5 p-2.5 rounded-lg bg-[#0B0E14] border border-white/8">
          <label className="flex items-center justify-between gap-2 text-xs text-slate-200 cursor-pointer select-none">
            <span className="flex items-center gap-2">
              <input
                type="checkbox"
                data-testid="motion-blur-toggle"
                checked={settings.motionBlur > 0}
                onChange={(e) =>
                  updateField('motionBlur', e.target.checked ? 45 : 0)
                }
                className="rounded border-white/20 bg-[#131822] text-blue-600 focus:ring-blue-500"
              />
              <span>Add Motion Blur (Cinematic Shutter)</span>
            </span>
            <span className="text-[11px] font-mono-tabular text-slate-400">
              {settings.motionBlur > 0 ? `${settings.motionBlur}%` : 'Off'}
            </span>
          </label>
          {settings.motionBlur > 0 && (
            <SliderControl
              id="motion-blur-amount"
              label="Motion Blur Intensity"
              value={settings.motionBlur}
              min={5}
              max={100}
              unit="%"
              onChange={(v) => updateField('motionBlur', v)}
            />
          )}
        </div>

        <button
          type="button"
          onClick={onRunInterpolate}
          disabled={isInterpolating || isMastering}
          data-testid="run-interpolation-btn"
          className="w-full inline-flex items-center justify-center gap-2 px-3.5 py-2.5 rounded-lg bg-[#161D2B] hover:bg-[#1E2738] border border-blue-500/40 text-xs font-semibold text-blue-300 transition-colors cursor-pointer disabled:opacity-50"
        >
          {isInterpolating ? (
            <Loader2 className="w-3.5 h-3.5 animate-spin" />
          ) : (
            <Sparkles className="w-3.5 h-3.5 text-blue-400" />
          )}
          {isInterpolating
            ? `${interpolationStage || 'Interpolating'} · ${interpolationProgress}%`
            : `Run Free Motion Interpolation (${targetInterpFps})`}
        </button>

        {isInterpolating && (
          <div className="h-1.5 rounded-full bg-[#0B0E14] border border-white/8 overflow-hidden">
            <div
              className="h-full bg-blue-500 transition-all duration-200"
              style={{ width: `${interpolationProgress}%` }}
            />
          </div>
        )}

        {interpolationStats && interpolatedVideoUrl && (
          <div
            data-testid="interpolation-stats-card"
            className="p-3 rounded-lg bg-[#0B0E14] border border-emerald-500/30 flex flex-col gap-2"
          >
            <div className="flex items-center justify-between text-[11px] text-emerald-300 font-medium">
              <span>Optical-Flow Master Ready</span>
              <span className="font-mono-tabular">
                {interpolationStats.targetFps}fps · {interpolationStats.synthesizedFrames} new frames
              </span>
            </div>
            <div className="text-[11px] text-slate-400 font-mono-tabular">
              {interpolationStats.sourceFrames} source keyframes → {interpolationStats.totalFrames} total frames · {interpolationStats.avgMotionPx}px avg vector flow
            </div>
            <button
              type="button"
              onClick={onDownloadInterpolatedMaster}
              data-testid="download-interpolated-btn"
              className="w-full inline-flex items-center justify-center gap-2 px-3 py-1.5 rounded-md bg-emerald-600/20 hover:bg-emerald-600/30 border border-emerald-500/40 text-xs font-semibold text-emerald-300 transition-colors cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              Save {interpolationStats.targetFps}fps Video (.{interpolatedFilename?.split('.').pop() || 'mp4'})
            </button>
          </div>
        )}
      </div>

      {/* Image Quality & Clarity */}
      <div className="pt-5 border-t border-white/8 flex flex-col gap-4">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-semibold text-slate-100">
            Clarity, Denoise & Export Resolution
          </h2>
          <span className="text-xs text-slate-400 font-mono-tabular">
            {settings.resolution.toUpperCase()}
          </span>
        </div>

        <div className="grid grid-cols-3 gap-1 p-1 rounded-lg bg-[#0B0E14] border border-white/8">
          {(['720p', '1080p', '4k'] as TargetResolution[]).map((res) => (
            <button
              key={res}
              type="button"
              onClick={() => updateField('resolution', res)}
              className={`py-1.5 rounded-md text-xs font-medium transition-colors cursor-pointer ${
                settings.resolution === res
                  ? 'bg-blue-600 text-white'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              {res.toUpperCase()}
            </button>
          ))}
        </div>

        <SliderControl
          id="edge-sharpness"
          label="Detail Sharpness"
          value={settings.sharpness}
          min={0}
          max={100}
          unit="%"
          onChange={(v) => updateField('sharpness', v)}
        />

        <SliderControl
          id="spatial-denoise"
          label="Noise & Grain Reduction"
          value={settings.denoise}
          min={0}
          max={100}
          unit="%"
          onChange={(v) => updateField('denoise', v)}
        />

        <SliderControl
          id="grade-contrast"
          label="Contrast"
          value={settings.contrast}
          min={70}
          max={140}
          unit="%"
          onChange={(v) => updateField('contrast', v)}
        />

        <SliderControl
          id="grade-vibrance"
          label="Color Vibrance"
          value={settings.vibrance}
          min={60}
          max={150}
          unit="%"
          onChange={(v) => updateField('vibrance', v)}
        />

        <SliderControl
          id="grade-exposure"
          label="Exposure Lift"
          value={settings.exposure}
          min={-30}
          max={30}
          unit=""
          onChange={(v) => updateField('exposure', v)}
        />

        <label className="flex items-center gap-2.5 pt-1 text-xs text-slate-200 cursor-pointer select-none">
          <input
            type="checkbox"
            checked={settings.autoColorOptimize}
            onChange={(e) => updateField('autoColorOptimize', e.target.checked)}
            className="rounded border-white/20 bg-[#0B0E14] text-blue-600 focus:ring-blue-500"
          />
          <span>Auto-optimize contrast &amp; color balance before download</span>
        </label>
      </div>

      {/* Directed Mastering Instructions */}
      <div className="pt-5 border-t border-white/8 flex flex-col gap-3">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-semibold text-slate-100">
            Directed Video Mastering
          </h2>
          <span className="text-xs text-emerald-400">Free On-Device</span>
        </div>

        <label htmlFor="ai-video-prompt" className="sr-only">
          Video enhancement instructions
        </label>
        <textarea
          id="ai-video-prompt"
          rows={3}
          value={aiPrompt}
          onChange={(e) => onChangeAiPrompt(e.target.value)}
          placeholder="Describe how to smooth motion, stabilize camera shake, and enhance video quality..."
          className="w-full rounded-lg bg-[#0B0E14] border border-white/10 px-3 py-2.5 text-xs text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-blue-500"
        />

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={onRefinePrompt}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-[#161D2B] hover:bg-[#1E2738] border border-white/10 text-xs font-medium text-slate-200 transition-colors cursor-pointer whitespace-nowrap shrink-0"
          >
            <Wand2 className="w-3.5 h-3.5 text-blue-400" />
            Optimize Text
          </button>

          <button
            type="button"
            onClick={onRunInstructionMaster}
            disabled={isMastering || isInterpolating}
            className="flex-1 inline-flex items-center justify-center gap-2 px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 text-xs font-semibold text-white transition-colors cursor-pointer disabled:opacity-50 whitespace-nowrap shrink-0"
          >
            {isMastering ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Film className="w-3.5 h-3.5" />
            )}
            Apply &amp; Interpolate Video
          </button>
        </div>
      </div>

      {/* Keyframe 2K/4K Upscaler */}
      <div className="pt-5 border-t border-white/8 flex flex-col gap-3">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-semibold text-slate-100">
            Keyframe Still Upscaler
          </h2>
          <div className="flex items-center gap-1">
            {(['2K', '4K'] as const).map((sz) => (
              <button
                key={sz}
                type="button"
                onClick={() => setUpscaleSize(sz)}
                className={`px-2 py-1 rounded text-xs font-medium cursor-pointer ${
                  upscaleSize === sz
                    ? 'bg-slate-700 text-white'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                {sz}
              </button>
            ))}
          </div>
        </div>

        <button
          type="button"
          onClick={() => onUpscaleKeyframe(upscaleSize)}
          disabled={isUpscalingFrame}
          className="inline-flex items-center justify-center gap-2 px-3.5 py-2 rounded-lg bg-[#161D2B] hover:bg-[#1E2738] border border-white/10 text-xs font-medium text-slate-100 transition-colors cursor-pointer disabled:opacity-50"
        >
          {isUpscalingFrame ? (
            <Loader2 className="w-3.5 h-3.5 animate-spin" />
          ) : (
            <Maximize2 className="w-3.5 h-3.5 text-blue-400" />
          )}
          Upscale Current Frame to {upscaleSize}
        </button>

        {upscaledFrameUrl && (
          <div className="flex flex-col gap-2 p-2.5 rounded-lg bg-[#0B0E14] border border-white/10">
            <img
              src={upscaledFrameUrl}
              alt="Upscaled keyframe preview"
              referrerPolicy="no-referrer"
              className="w-full rounded aspect-video object-cover"
            />
            <a
              href={upscaledFrameUrl}
              download={`keyframe-${upscaleSize.toLowerCase()}.png`}
              className="inline-flex items-center justify-center gap-1.5 text-xs font-medium text-blue-400 hover:text-blue-300 py-1"
            >
              <Sparkles className="w-3.5 h-3.5" />
              Save {upscaleSize} Still (.png)
            </a>
          </div>
        )}
      </div>
    </div>
  );
};

interface SliderControlProps {
  id: string;
  label: string;
  value: number;
  min: number;
  max: number;
  unit: string;
  onChange: (val: number) => void;
}

const SliderControl: React.FC<SliderControlProps> = ({
  id,
  label,
  value,
  min,
  max,
  unit,
  onChange,
}) => (
  <div className="flex flex-col gap-1.5">
    <div className="flex items-center justify-between text-xs">
      <label htmlFor={id} className="text-slate-300">
        {label}
      </label>
      <span className="font-mono-tabular text-slate-200">
        {value > 0 && min < 0 ? `+${value}` : value}
        {unit}
      </span>
    </div>
    <input
      id={id}
      type="range"
      min={min}
      max={max}
      value={value}
      onChange={(e) => onChange(Number(e.target.value))}
      className="studio-slider w-full"
    />
  </div>
);
