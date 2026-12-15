import React, { useState } from 'react';
import {
  Activity,
  Brain,
  CheckCircle2,
  Loader2,
  Sliders,
} from 'lucide-react';
import {
  EnhancementSettings,
  normalizeSettings,
  PresetId,
} from '../utils/videoMath';

export interface AuditResult {
  needsStabilization: { probability: number; confidence: number } | null;
  needsUpscale: { probability: number; confidence: number } | null;
  recommendedPreset: {
    choice: string;
    confidence: number;
    probabilities: Record<string, number>;
  } | null;
  rubrics: {
    motionFluidity: {
      score: number;
      max: number;
      confidence: number;
      legend: Record<string, string>;
    } | null;
    visualClarity: {
      score: number;
      max: number;
      confidence: number;
      legend: Record<string, string>;
    } | null;
    colorBalance: {
      score: number;
      max: number;
      confidence: number;
      legend: Record<string, string>;
    } | null;
  };
}

export interface DeepPlanResult {
  diagnosis?: string;
  motionStrategy?: string;
  recommendedPreset?: string;
  suggestedPrompt?: string;
  recommendedSettings?: Partial<EnhancementSettings>;
  pipelineSteps?: string[];
}

interface AuditAndPlanPanelProps {
  mode: 'audit' | 'plan';
  onRunAudit: () => Promise<void>;
  isAuditing: boolean;
  auditResult: AuditResult | null;
  onApplyPreset: (presetId: PresetId) => void;
  onRunDeepPlan: (goal: string) => Promise<void>;
  isPlanning: boolean;
  deepPlan: DeepPlanResult | null;
  onApplyDeepSettings: (settings: EnhancementSettings, prompt?: string) => void;
}

const PRESET_LABELS: Record<string, string> = {
  cinematic_smooth: 'Cinematic Smooth 60fps',
  sports_60fps: 'Action Motion Flow',
  lowlight_restore: 'Low-Light Denoise & Lift',
  crisp_4k_upscale: 'Master 4K Clarity',
};

export const AuditAndPlanPanel: React.FC<AuditAndPlanPanelProps> = ({
  mode,
  onRunAudit,
  isAuditing,
  auditResult,
  onApplyPreset,
  onRunDeepPlan,
  isPlanning,
  deepPlan,
  onApplyDeepSettings,
}) => {
  const [goal, setGoal] = useState(
    'Make handheld camera movement completely fluid at 60fps, eliminate jitter, and maximize 1080p edge sharpness without introducing halo artifacts.'
  );

  if (mode === 'audit') {
    return (
      <div className="flex flex-col gap-5">
        <div className="flex flex-col gap-2">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-slate-100">
              Calibrated Quality & Motion Audit
            </h2>
            <span className="text-xs text-emerald-400">Free Telemetry</span>
          </div>
          <p className="text-xs text-slate-400">
            Scores the current video frame and mastering settings on calibrated
            motion fluidity, visual clarity, and color rubrics.
          </p>
        </div>

        <button
          type="button"
          onClick={onRunAudit}
          disabled={isAuditing}
          className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-xs font-semibold text-white transition-colors cursor-pointer disabled:opacity-50"
        >
          {isAuditing ? (
            <Loader2 className="w-4 h-4 animate-spin" />
          ) : (
            <Activity className="w-4 h-4" />
          )}
          Run Frame & Motion Audit
        </button>

        {!auditResult ? (
          <div className="p-4 rounded-lg bg-[#0B0E14] border border-white/8 text-xs text-slate-400">
            Run an audit to receive calibrated yes/no stabilization gates,
            rubric scores, and preset routing.
          </div>
        ) : (
          <div data-testid="audit-results" className="flex flex-col gap-4">
            {/* Binary Noul Gates */}
            <div className="grid grid-cols-2 gap-2.5">
              {auditResult.needsStabilization && (
                <GateReadout
                  label="Stabilization Gate"
                  probability={auditResult.needsStabilization.probability}
                  yesText="Boost Recommended"
                  noText="Motion Nominal"
                />
              )}
              {auditResult.needsUpscale && (
                <GateReadout
                  label="Upscale Gate"
                  probability={auditResult.needsUpscale.probability}
                  yesText="Sharpen / Upscale"
                  noText="Detail Nominal"
                />
              )}
            </div>

            {/* Recommended Preset Choice */}
            {auditResult.recommendedPreset && (
              <div className="p-3.5 rounded-lg bg-[#0B0E14] border border-white/10 flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <div className="text-[11px] text-slate-400">
                    Recommended Preset ·{' '}
                    <span className="font-mono-tabular">
                      {Math.round(auditResult.recommendedPreset.confidence * 100)}%
                      confidence
                    </span>
                  </div>
                  <div className="text-xs font-semibold text-slate-100 mt-0.5 truncate">
                    {PRESET_LABELS[auditResult.recommendedPreset.choice] ||
                      auditResult.recommendedPreset.choice}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    const ch = auditResult.recommendedPreset?.choice;
                    if (
                      ch === 'cinematic_smooth' ||
                      ch === 'sports_60fps' ||
                      ch === 'lowlight_restore' ||
                      ch === 'crisp_4k_upscale'
                    ) {
                      onApplyPreset(ch);
                    }
                  }}
                  className="px-3 py-1.5 rounded-md bg-blue-600 hover:bg-blue-500 text-xs font-medium text-white cursor-pointer whitespace-nowrap shrink-0"
                >
                  Apply Preset
                </button>
              </div>
            )}

            {/* Rubric Scores */}
            <div className="flex flex-col gap-3 pt-2 border-t border-white/8">
              <RubricRow
                title="Motion Fluidity"
                metric={auditResult.rubrics.motionFluidity}
              />
              <RubricRow
                title="Visual Clarity"
                metric={auditResult.rubrics.visualClarity}
              />
              <RubricRow
                title="Color Balance"
                metric={auditResult.rubrics.colorBalance}
              />
            </div>
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-col gap-2">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-semibold text-slate-100">
            Deep Motion & Restoration Plan
          </h2>
          <span className="text-xs text-emerald-400">Free Diagnostics</span>
        </div>
        <p className="text-xs text-slate-400">
          Inspects the current keyframe and settings with deep engineering
          reasoning to calibrate temporal smoothing, stabilization, and clarity.
        </p>
      </div>

      <div className="flex flex-col gap-2">
        <label htmlFor="deep-plan-goal" className="text-xs text-slate-300">
          Mastering Objective
        </label>
        <textarea
          id="deep-plan-goal"
          rows={3}
          value={goal}
          onChange={(e) => setGoal(e.target.value)}
          className="w-full rounded-lg bg-[#0B0E14] border border-white/10 px-3 py-2 text-xs text-slate-100 focus:outline-none focus:border-blue-500"
        />
      </div>

      <button
        type="button"
        onClick={() => onRunDeepPlan(goal)}
        disabled={isPlanning}
        className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-xs font-semibold text-white transition-colors cursor-pointer disabled:opacity-50"
      >
        {isPlanning ? (
          <Loader2 className="w-4 h-4 animate-spin" />
        ) : (
          <Brain className="w-4 h-4" />
        )}
        Generate Deep Restoration Plan
      </button>

      {!deepPlan ? (
        <div className="p-4 rounded-lg bg-[#0B0E14] border border-white/8 text-xs text-slate-400">
          Generate a plan to inspect frame diagnostics and apply calibrated
          smoothing parameters automatically.
        </div>
      ) : (
        <div data-testid="deep-plan-results" className="flex flex-col gap-4">
          {deepPlan.diagnosis && (
            <div className="p-3.5 rounded-lg bg-[#0B0E14] border border-white/10">
              <div className="text-[11px] font-medium text-slate-400 mb-1">
                Technical Diagnosis
              </div>
              <p className="text-xs text-slate-200 leading-relaxed">
                {deepPlan.diagnosis}
              </p>
            </div>
          )}

          {deepPlan.motionStrategy && (
            <div className="p-3.5 rounded-lg bg-[#0B0E14] border border-white/10">
              <div className="text-[11px] font-medium text-slate-400 mb-1">
                Motion Smoothing Strategy
              </div>
              <p className="text-xs text-slate-200 leading-relaxed">
                {deepPlan.motionStrategy}
              </p>
            </div>
          )}

          {deepPlan.pipelineSteps && deepPlan.pipelineSteps.length > 0 && (
            <div className="flex flex-col gap-2">
              <div className="text-xs font-medium text-slate-300">
                Recommended Pipeline Steps
              </div>
              <ol className="flex flex-col gap-1.5 text-xs text-slate-300">
                {deepPlan.pipelineSteps.map((step, i) => (
                  <li key={i} className="flex items-start gap-2">
                    <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0 mt-0.5" />
                    <span>{step}</span>
                  </li>
                ))}
              </ol>
            </div>
          )}

          {deepPlan.recommendedSettings && (
            <button
              type="button"
              onClick={() =>
                onApplyDeepSettings(
                  normalizeSettings(deepPlan.recommendedSettings ?? {}),
                  deepPlan.suggestedPrompt
                )
              }
              className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-xs font-semibold text-white transition-colors cursor-pointer"
            >
              <Sliders className="w-3.5 h-3.5" />
              Apply Calibrated Settings & Prompt
            </button>
          )}
        </div>
      )}
    </div>
  );
};

const GateReadout: React.FC<{
  label: string;
  probability: number;
  yesText: string;
  noText: string;
}> = ({ label, probability, yesText, noText }) => {
  const triggered = probability >= 0.5;
  const pct = Math.round(probability * 100);
  return (
    <div className="p-3 rounded-lg bg-[#0B0E14] border border-white/10">
      <div className="text-[11px] text-slate-400">{label}</div>
      <div className="flex items-baseline justify-between mt-1">
        <span
          className={`text-xs font-semibold ${
            triggered ? 'text-amber-400' : 'text-emerald-400'
          }`}
        >
          {triggered ? yesText : noText}
        </span>
        <span className="text-xs font-mono-tabular text-slate-300">{pct}%</span>
      </div>
    </div>
  );
};

const RubricRow: React.FC<{
  title: string;
  metric: {
    score: number;
    max: number;
    confidence: number;
    legend: Record<string, string>;
  } | null;
}> = ({ title, metric }) => {
  if (!metric) return null;
  const pct = Math.round((metric.score / Math.max(1, metric.max)) * 100);
  const nearestIdx = String(Math.round(metric.score));
  const descriptor = metric.legend[nearestIdx] || '';

  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center justify-between text-xs">
        <span className="text-slate-200 font-medium">{title}</span>
        <span className="font-mono-tabular text-slate-300">
          {metric.score.toFixed(1)} / {metric.max} ({pct}%)
        </span>
      </div>
      <div className="h-2 rounded-full bg-[#0B0E14] border border-white/8 overflow-hidden">
        <div
          className={`h-full rounded-full transition-all duration-300 ${
            pct >= 70
              ? 'bg-emerald-500'
              : pct >= 45
                ? 'bg-blue-500'
                : 'bg-amber-500'
          }`}
          style={{ width: `${pct}%` }}
        />
      </div>
      {descriptor && (
        <div className="text-[11px] text-slate-400">{descriptor}</div>
      )}
    </div>
  );
};
