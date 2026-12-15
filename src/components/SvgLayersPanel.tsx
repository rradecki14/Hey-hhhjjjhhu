import React, { useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Download,
  Eye,
  EyeOff,
  Layers,
  Loader2,
  Wand2,
} from 'lucide-react';
import {
  EditableSvgLayer,
  STARTER_SVG_TEMPLATES,
} from '../utils/svgLayers';

interface SvgLayersPanelProps {
  layers: EditableSvgLayer[];
  activeTemplateId: string;
  onSelectTemplate: (templateId: string) => void;
  onToggleLayer: (layerId: string) => void;
  onReorderLayer: (layerId: string, dir: 'up' | 'down') => void;
  onUpdateText: (layerId: string, textIdx: number, val: string) => void;
  onUpdateColor: (layerId: string, color: string) => void;
  onUpdateOpacity: (layerId: string, opacity: number) => void;
  showOverlay: boolean;
  onToggleShowOverlay: (val: boolean) => void;
  includeOverlayInDownload: boolean;
  onToggleIncludeInDownload: (val: boolean) => void;
  onExportSvg: () => void;
  onGenerateLayeredSvg: (prompt: string) => void;
  isGeneratingSvg: boolean;
  onSuggestCopy: (scenePrompt: string) => { headline?: string; subhead?: string } | null;
}

export const SvgLayersPanel: React.FC<SvgLayersPanelProps> = ({
  layers,
  activeTemplateId,
  onSelectTemplate,
  onToggleLayer,
  onReorderLayer,
  onUpdateText,
  onUpdateColor,
  onUpdateOpacity,
  showOverlay,
  onToggleShowOverlay,
  includeOverlayInDownload,
  onToggleIncludeInDownload,
  onExportSvg,
  onGenerateLayeredSvg,
  isGeneratingSvg,
  onSuggestCopy,
}) => {
  const [svgPrompt, setSvgPrompt] = useState(
    'Minimalist broadcast lower-third graphics with title badge, accent stripe, and live 60fps metadata line.'
  );
  const [isSuggestingCopy, setIsSuggestingCopy] = useState(false);

  const handleSuggestCopy = () => {
    setIsSuggestingCopy(true);
    try {
      const result = onSuggestCopy(svgPrompt);
      if (result?.headline) {
        const firstTextLayer = layers.find((l) => l.texts.length > 0);
        if (firstTextLayer) {
          onUpdateText(firstTextLayer.id, 0, result.headline);
        }
      }
      if (result?.subhead) {
        const secondTextLayer = layers.filter((l) => l.texts.length > 0)[1];
        if (secondTextLayer) {
          onUpdateText(secondTextLayer.id, 0, result.subhead);
        }
      }
    } finally {
      setIsSuggestingCopy(false);
    }
  };

  return (
    <div className="flex flex-col gap-6">
      {/* Overlay Visibility & Export Controls */}
      <div className="flex flex-col gap-3">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-semibold text-slate-100">
            Video SVG Overlay
          </h2>
          <button
            type="button"
            onClick={onExportSvg}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#161D2B] hover:bg-[#1E2738] border border-white/10 text-xs font-medium text-slate-200 transition-colors cursor-pointer"
          >
            <Download className="w-3.5 h-3.5 text-blue-400" />
            Export .SVG
          </button>
        </div>

        <div className="flex flex-col gap-2 text-xs text-slate-300">
          <label className="flex items-center gap-2.5 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={showOverlay}
              onChange={(e) => onToggleShowOverlay(e.target.checked)}
              className="rounded border-white/20 bg-[#0B0E14] text-blue-600 focus:ring-blue-500"
            />
            <span>Preview SVG layers over enhanced video</span>
          </label>
          <label className="flex items-center gap-2.5 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={includeOverlayInDownload}
              onChange={(e) => onToggleIncludeInDownload(e.target.checked)}
              className="rounded border-white/20 bg-[#0B0E14] text-blue-600 focus:ring-blue-500"
            />
            <span>Composite active SVG layers into video download</span>
          </label>
        </div>
      </div>

      {/* Starter Overlay Templates */}
      <div className="pt-5 border-t border-white/8 flex flex-col gap-2.5">
        <span className="text-xs font-medium text-slate-300">
          Overlay Presets
        </span>
        <div className="grid grid-cols-1 gap-2">
          {STARTER_SVG_TEMPLATES.map((tpl) => {
            const active = activeTemplateId === tpl.id;
            return (
              <button
                key={tpl.id}
                type="button"
                onClick={() => onSelectTemplate(tpl.id)}
                className={`text-left p-2.5 rounded-lg border transition-colors cursor-pointer ${
                  active
                    ? 'bg-blue-600/15 border-blue-500 text-white'
                    : 'bg-[#161D2B]/60 border-white/8 text-slate-300 hover:border-white/20'
                }`}
              >
                <div className="text-xs font-semibold">{tpl.name}</div>
                <div className="text-[11px] text-slate-400 mt-0.5">
                  {tpl.description}
                </div>
              </button>
            );
          })}
        </div>
      </div>

      {/* Generate Layered SVG Free On-Device */}
      <div className="pt-5 border-t border-white/8 flex flex-col gap-3">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-semibold text-slate-100">
            Generate Layered SVG
          </h3>
          <span className="text-xs text-emerald-400">Free Vector</span>
        </div>

        <label htmlFor="svg-layer-prompt" className="sr-only">
          Prompt for generating editable SVG overlay layers
        </label>
        <textarea
          id="svg-layer-prompt"
          rows={2}
          value={svgPrompt}
          onChange={(e) => setSvgPrompt(e.target.value)}
          placeholder="Describe the layered vector overlay to generate..."
          className="w-full rounded-lg bg-[#0B0E14] border border-white/10 px-3 py-2 text-xs text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-blue-500"
        />

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={handleSuggestCopy}
            disabled={isSuggestingCopy || layers.length === 0}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-[#161D2B] hover:bg-[#1E2738] border border-white/10 text-xs font-medium text-slate-200 transition-colors cursor-pointer disabled:opacity-50 whitespace-nowrap shrink-0"
          >
            {isSuggestingCopy ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Wand2 className="w-3.5 h-3.5 text-blue-400" />
            )}
            Suggest Copy
          </button>

          <button
            type="button"
            onClick={() => onGenerateLayeredSvg(svgPrompt)}
            disabled={isGeneratingSvg}
            className="flex-1 inline-flex items-center justify-center gap-2 px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 text-xs font-semibold text-white transition-colors cursor-pointer disabled:opacity-50 whitespace-nowrap shrink-0"
          >
            {isGeneratingSvg ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Layers className="w-3.5 h-3.5" />
            )}
            Generate SVG Layers
          </button>
        </div>
      </div>

      {/* Editable <g> Layer Stack */}
      <div className="pt-5 border-t border-white/8 flex flex-col gap-3">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-semibold text-slate-100">
            Editable &lt;g&gt; Layer Stack
          </h3>
          <span className="text-xs text-slate-400 font-mono-tabular">
            {layers.length} layers
          </span>
        </div>

        {layers.length === 0 ? (
          <p className="text-xs text-slate-400 py-4 text-center border border-dashed border-white/10 rounded-lg">
            Select a preset or generate a layered SVG to edit individual groups.
          </p>
        ) : (
          <div data-testid="svg-layer-list" className="flex flex-col gap-2.5">
            {layers.map((layer, index) => (
              <div
                key={layer.id}
                data-testid={`svg-layer-item-${layer.id}`}
                className="p-3 rounded-lg bg-[#0B0E14] border border-white/10 flex flex-col gap-2.5"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <button
                      type="button"
                      onClick={() => onToggleLayer(layer.id)}
                      aria-label={`Toggle visibility: ${layer.label}`}
                      className="p-1.5 rounded bg-[#161D2B] hover:bg-[#1E2738] text-slate-200 cursor-pointer shrink-0"
                    >
                      {layer.visible ? (
                        <Eye className="w-3.5 h-3.5 text-blue-400" />
                      ) : (
                        <EyeOff className="w-3.5 h-3.5 text-slate-500" />
                      )}
                    </button>
                    <span className="text-xs font-medium text-slate-100 truncate">
                      {layer.label}
                    </span>
                  </div>

                  <div className="flex items-center gap-1 shrink-0">
                    <label className="sr-only" htmlFor={`color-${layer.id}`}>
                      Color for {layer.label}
                    </label>
                    <input
                      id={`color-${layer.id}`}
                      type="color"
                      value={layer.primaryColor}
                      onChange={(e) => onUpdateColor(layer.id, e.target.value)}
                      aria-label={`Layer color: ${layer.label}`}
                      className="w-6 h-6 rounded border border-white/15 bg-transparent cursor-pointer"
                    />
                    <button
                      type="button"
                      disabled={index === 0}
                      onClick={() => onReorderLayer(layer.id, 'up')}
                      aria-label={`Move layer up: ${layer.label}`}
                      className="p-1.5 rounded bg-[#161D2B] hover:bg-[#1E2738] text-slate-300 disabled:opacity-30 cursor-pointer"
                    >
                      <ArrowUp className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      disabled={index === layers.length - 1}
                      onClick={() => onReorderLayer(layer.id, 'down')}
                      aria-label={`Move layer down: ${layer.label}`}
                      className="p-1.5 rounded bg-[#161D2B] hover:bg-[#1E2738] text-slate-300 disabled:opacity-30 cursor-pointer"
                    >
                      <ArrowDown className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>

                {/* Live <text> editors */}
                {layer.texts.map((t) => (
                  <div key={`${layer.id}-txt-${t.index}`} className="flex flex-col gap-1">
                    <label
                      htmlFor={`text-${layer.id}-${t.index}`}
                      className="text-[11px] text-slate-400"
                    >
                      Text Copy {layer.texts.length > 1 ? `#${t.index + 1}` : ''}
                    </label>
                    <input
                      id={`text-${layer.id}-${t.index}`}
                      type="text"
                      value={t.content}
                      onChange={(e) =>
                        onUpdateText(layer.id, t.index, e.target.value)
                      }
                      className="w-full rounded bg-[#131822] border border-white/10 px-2.5 py-1.5 text-xs text-slate-100 focus:outline-none focus:border-blue-500"
                    />
                  </div>
                ))}

                {/* Opacity */}
                <div className="flex items-center gap-2 text-[11px] text-slate-400">
                  <label htmlFor={`opacity-${layer.id}`} className="shrink-0">
                    Opacity
                  </label>
                  <input
                    id={`opacity-${layer.id}`}
                    type="range"
                    min={0}
                    max={100}
                    value={Math.round(layer.opacity * 100)}
                    onChange={(e) =>
                      onUpdateOpacity(layer.id, Number(e.target.value) / 100)
                    }
                    className="studio-slider flex-1"
                  />
                  <span className="font-mono-tabular w-9 text-right">
                    {Math.round(layer.opacity * 100)}%
                  </span>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};
