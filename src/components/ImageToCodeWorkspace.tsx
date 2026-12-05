import React, { useEffect, useState } from 'react';
import {
  Check,
  Code2,
  Copy,
  Download,
  Eye,
  Image as ImageIcon,
  PanelLeft,
  Play,
  RotateCcw,
  Sparkles,
  Square,
  SquareX,
} from 'lucide-react';
import type {
  CodeSceneSpec,
  ExtractedLayer,
  MotionStyleTheme,
  SourceImageAsset,
} from '../types/layers';
import type { CodeOutputFormat } from '../utils/imageToCode';

interface ImageToCodeWorkspaceProps {
  leftOpen: boolean;
  onToggleLeft: () => void;
  sourceAsset: SourceImageAsset | null;
  layers: ExtractedLayer[];
  selectedLayerId: string | null;
  onSelectLayer: (id: string) => void;
  codeSpec: CodeSceneSpec | null;
  generatedCode: string;
  aiGeneratedCode: string | null;
  onClearAiCode: () => void;
  theme: MotionStyleTheme;
  onThemeChange: (theme: MotionStyleTheme) => void;
  outputFormat: CodeOutputFormat;
  onFormatChange: (fmt: CodeOutputFormat) => void;
  aiEnabled: boolean;
  isGeneratingAiCode: boolean;
  onGenerateAiCode: () => void;
  onStopAi: () => void;
  onUploadClick: () => void;
}

const THEMES: Array<{ id: MotionStyleTheme; label: string }> = [
  { id: 'clean-ui', label: 'Clean UI' },
  { id: 'swiss-motion', label: 'Swiss Motion' },
  { id: 'paper-cut', label: 'Paper Cut' },
  { id: 'blueprint', label: 'Blueprint' },
];

export const ImageToCodeWorkspace: React.FC<ImageToCodeWorkspaceProps> = ({
  leftOpen,
  onToggleLeft,
  sourceAsset,
  layers,
  selectedLayerId,
  onSelectLayer,
  codeSpec,
  generatedCode,
  aiGeneratedCode,
  onClearAiCode,
  theme,
  onThemeChange,
  outputFormat,
  onFormatChange,
  aiEnabled,
  isGeneratingAiCode,
  onGenerateAiCode,
  onStopAi,
  onUploadClick,
}) => {
  const [paneMode, setPaneMode] = useState<'split' | 'preview' | 'code'>('split');
  const [showOverlayBoxes, setShowOverlayBoxes] = useState(true);
  const [copied, setCopied] = useState(false);
  const [isAnimatingPreview, setIsAnimatingPreview] = useState(false);
  const [animProgress, setAnimProgress] = useState(1);

  const displayCode = aiGeneratedCode ?? generatedCode;

  useEffect(() => {
    if (!isAnimatingPreview) {
      setAnimProgress(1);
      return;
    }
    let rafId = 0;
    const start = performance.now();
    const durationMs = 1800;

    const tick = (now: number) => {
      const elapsed = (now - start) % (durationMs + 900);
      const t = Math.min(1, elapsed / durationMs);
      setAnimProgress(t);
      rafId = requestAnimationFrame(tick);
    };
    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [isAnimatingPreview, theme, sourceAsset?.id]);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(displayCode);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // ignore clipboard errors
    }
  };

  const handleDownloadTsx = () => {
    const blob = new Blob([displayCode], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download =
      outputFormat === 'css-keyframes'
        ? 'ConvertedScene.html'
        : outputFormat === 'react-tailwind'
        ? 'ConvertedGraphicView.tsx'
        : 'ConvertedImageScene.tsx';
    link.style.display = 'none';
    document.body.appendChild(link);
    link.click();
    setTimeout(() => link.remove(), 250);
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  };

  if (!sourceAsset) {
    return (
      <div className="flex-1 flex flex-col items-center justify-center p-8 bg-zinc-50 dark:bg-[#090A0D] text-center">
        <div className="max-w-md border border-zinc-200 dark:border-white/[0.08] bg-white dark:bg-[#101217] rounded-xl p-8">
          <Code2 className="w-8 h-8 text-orange-500 dark:text-orange-400 mx-auto mb-3" />
          <h2 className="text-base font-semibold text-zinc-900 dark:text-zinc-100 mb-2">
            Upload an image to convert to code
          </h2>
          <p className="text-xs text-zinc-500 dark:text-zinc-400 mb-6 leading-relaxed">
            Automatically traces shapes, cards, colors, and objects into live React, Tailwind, and Remotion TSX code.
          </p>
          <button
            type="button"
            onClick={onUploadClick}
            className="px-4 py-2 rounded-lg bg-orange-500 hover:bg-orange-400 text-zinc-950 font-semibold text-xs cursor-pointer"
          >
            Upload Image
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="flex-1 flex flex-col min-w-0 bg-zinc-50 dark:bg-[#090A0D] overflow-hidden">
      {/* Minimalist Code Toolbar */}
      <div className="h-11 px-3 border-b border-zinc-200 dark:border-white/[0.06] bg-white dark:bg-[#0E1014] flex items-center justify-between gap-2 shrink-0 overflow-x-auto">
        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={onToggleLeft}
            aria-expanded={leftOpen}
            aria-label={leftOpen ? 'Hide Layers & Scan sidebar' : 'Show Layers & Scan sidebar'}
            title={leftOpen ? 'Hide Layers & Scan sidebar' : 'Show Layers & Scan sidebar'}
            className={`flex items-center gap-1.5 px-2 py-1.5 rounded-lg text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer ${
              leftOpen
                ? 'bg-zinc-200/80 text-zinc-900 dark:bg-white/[0.08] dark:text-zinc-100'
                : 'text-zinc-500 hover:text-zinc-900 hover:bg-zinc-100 dark:text-zinc-400 dark:hover:text-zinc-100 dark:hover:bg-white/[0.05]'
            }`}
          >
            <PanelLeft className="w-3.5 h-3.5" />
            <span className="hidden xl:inline">Layers</span>
          </button>

          <div
            className="h-4 w-px bg-zinc-200 dark:bg-white/[0.08] mx-0.5 shrink-0"
            aria-hidden="true"
          />

          {/* Motion Style Selector */}
          <div
            role="group"
            aria-label="Code motion style"
            className="flex items-center gap-0.5 p-0.5 bg-zinc-100 dark:bg-[#151820] rounded-lg"
          >
            {THEMES.map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => onThemeChange(t.id)}
                className={`px-2 py-1 rounded-md text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer ${
                  theme === t.id
                    ? 'bg-orange-500 text-zinc-950 font-semibold'
                    : 'text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100'
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-0.5 p-0.5 bg-zinc-100 dark:bg-[#151820] rounded-lg">
            <button
              type="button"
              onClick={() => onFormatChange('remotion-tsx')}
              className={`px-2 py-1 rounded-md text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer ${
                outputFormat === 'remotion-tsx'
                  ? 'bg-white text-zinc-900 shadow-xs dark:shadow-none dark:bg-[#252A36] dark:text-white'
                  : 'text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-200'
              }`}
            >
              Remotion TSX
            </button>
            <button
              type="button"
              onClick={() => onFormatChange('react-tailwind')}
              className={`px-2 py-1 rounded-md text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer ${
                outputFormat === 'react-tailwind'
                  ? 'bg-white text-zinc-900 shadow-xs dark:shadow-none dark:bg-[#252A36] dark:text-white'
                  : 'text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-200'
              }`}
            >
              React + Tailwind
            </button>
            <button
              type="button"
              onClick={() => onFormatChange('css-keyframes')}
              className={`px-2 py-1 rounded-md text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer ${
                outputFormat === 'css-keyframes'
                  ? 'bg-white text-zinc-900 shadow-xs dark:shadow-none dark:bg-[#252A36] dark:text-white'
                  : 'text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-200'
              }`}
            >
              HTML + CSS
            </button>
          </div>
        </div>

        <div className="flex items-center gap-1.5 ml-auto shrink-0">
          <div className="hidden sm:flex items-center gap-0.5 p-0.5 bg-zinc-100 dark:bg-[#151820] rounded-lg">
            {(['split', 'preview', 'code'] as const).map((mode) => (
              <button
                key={mode}
                type="button"
                onClick={() => setPaneMode(mode)}
                className={`px-2 py-1 rounded-md text-xs font-medium capitalize whitespace-nowrap shrink-0 cursor-pointer ${
                  paneMode === mode
                    ? 'bg-white text-zinc-900 shadow-xs dark:shadow-none dark:bg-[#252A36] dark:text-white'
                    : 'text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-200'
                }`}
              >
                {mode === 'preview' ? 'Live View' : mode}
              </button>
            ))}
          </div>

          {isGeneratingAiCode ? (
            <button
              type="button"
              onClick={onStopAi}
              className="flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-rose-600 hover:bg-rose-500 text-white text-xs font-semibold whitespace-nowrap shrink-0 cursor-pointer"
            >
              <SquareX className="w-3.5 h-3.5" />
              Stop AI
            </button>
          ) : (
            <button
              type="button"
              disabled={!aiEnabled}
              onClick={onGenerateAiCode}
              className="flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-zinc-100 hover:bg-zinc-200 dark:bg-[#151820] dark:hover:bg-[#1E222D] disabled:opacity-45 text-orange-600 dark:text-orange-400 disabled:text-zinc-400 dark:disabled:text-zinc-500 text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer disabled:cursor-not-allowed"
            >
              <Sparkles className="w-3.5 h-3.5" />
              <span>{aiEnabled ? 'AI Semantic Code' : 'AI Off'}</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => void handleCopy()}
            className="flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-zinc-100 hover:bg-zinc-200 text-zinc-700 dark:bg-[#151820] dark:hover:bg-[#1E222D] dark:text-zinc-200 text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer"
          >
            {copied ? (
              <>
                <Check className="w-3.5 h-3.5 text-emerald-500 dark:text-emerald-400" />
                Copied
              </>
            ) : (
              <>
                <Copy className="w-3.5 h-3.5" />
                Copy
              </>
            )}
          </button>

          <button
            type="button"
            onClick={handleDownloadTsx}
            className="flex items-center gap-1.5 px-3 py-1 rounded-lg bg-zinc-900 hover:bg-zinc-800 text-white dark:bg-zinc-100 dark:hover:bg-white dark:text-zinc-950 font-semibold text-xs whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            <span>{outputFormat === 'css-keyframes' ? '.html' : '.tsx'}</span>
          </button>
        </div>
      </div>

      {/* Main Real-Image vs Live-Code Split Area */}
      <div className="flex-1 min-h-0 grid grid-cols-1 lg:grid-cols-2 divide-y lg:divide-y-0 lg:divide-x divide-zinc-200 dark:divide-white/[0.07] overflow-hidden">
        {/* Left Pane: Real Uploaded Image + Live Vector Render Comparison */}
        {paneMode !== 'code' && (
          <div className="flex flex-col min-h-0 bg-zinc-50 dark:bg-[#08090C] overflow-y-auto p-4 gap-4">
            {/* Real Source Image View */}
            <div className="space-y-2">
              <div className="flex items-center justify-between text-xs">
                <div className="flex items-center gap-2 font-medium text-zinc-800 dark:text-zinc-200">
                  <ImageIcon className="w-3.5 h-3.5 text-orange-500 dark:text-orange-400" />
                  <span>Real Image View</span>
                  <span className="font-mono text-[11px] text-zinc-500">
                    {sourceAsset.width}×{sourceAsset.height}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => setShowOverlayBoxes((v) => !v)}
                  className={`flex items-center gap-1 px-2 py-0.5 rounded border text-[11px] cursor-pointer ${
                    showOverlayBoxes
                      ? 'border-orange-500/40 bg-orange-500/10 text-orange-600 dark:text-orange-300'
                      : 'border-zinc-300 dark:border-white/[0.08] text-zinc-500 dark:text-zinc-400'
                  }`}
                >
                  <Eye className="w-3 h-3" />
                  Object Bounds
                </button>
              </div>

              <div className="rounded-lg border border-zinc-200 dark:border-white/[0.08] bg-white dark:bg-[#0D0F14] p-3 flex items-center justify-center">
                <div
                  className="relative w-full max-w-[540px] overflow-hidden rounded"
                  style={{ aspectRatio: `${sourceAsset.width} / ${sourceAsset.height}` }}
                >
                  <img
                    src={sourceAsset.url}
                    alt={sourceAsset.name}
                    className="w-full h-full object-contain block"
                  />
                  {showOverlayBoxes &&
                    layers
                      .filter((l) => l.visible)
                      .map((layer) => {
                        const isSel = layer.id === selectedLayerId;
                        return (
                          <button
                            key={layer.id}
                            type="button"
                            onClick={() => onSelectLayer(layer.id)}
                            aria-label={`Inspect ${layer.name} in code`}
                            style={{
                              left: `${(layer.bbox.x / sourceAsset.width) * 100}%`,
                              top: `${(layer.bbox.y / sourceAsset.height) * 100}%`,
                              width: `${(layer.bbox.width / sourceAsset.width) * 100}%`,
                              height: `${(layer.bbox.height / sourceAsset.height) * 100}%`,
                            }}
                            className={`absolute border transition-colors cursor-pointer ${
                              isSel
                                ? 'border-orange-400 bg-orange-500/10'
                                : 'border-sky-400/50 border-dashed hover:border-orange-400'
                            }`}
                          />
                        );
                      })}
                </div>
              </div>
            </div>

            {/* Live Rendered Code Preview */}
            <div className="space-y-2">
              <div className="flex items-center justify-between text-xs">
                <div className="flex items-center gap-2 font-medium text-zinc-800 dark:text-zinc-200">
                  <Code2 className="w-3.5 h-3.5 text-emerald-500 dark:text-emerald-400" />
                  <span>Live Rendered Code View</span>
                  <span className="font-mono text-[11px] text-zinc-500">
                    {codeSpec?.elements.length ?? 0} vector/JSX nodes
                  </span>
                </div>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setIsAnimatingPreview((v) => !v)}
                    className="flex items-center gap-1 px-2 py-0.5 rounded border border-zinc-200 dark:border-white/[0.08] bg-white hover:border-zinc-300 dark:bg-[#0B0D11] dark:hover:border-white/[0.16] text-[11px] text-zinc-700 dark:text-zinc-200 cursor-pointer"
                  >
                    {isAnimatingPreview ? (
                      <>
                        <Square className="w-2.5 h-2.5 text-orange-500 dark:text-orange-400" />
                        Static
                      </>
                    ) : (
                      <>
                        <Play className="w-2.5 h-2.5 text-emerald-500 dark:text-emerald-400" />
                        Animate
                      </>
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setIsAnimatingPreview(false);
                      setTimeout(() => setIsAnimatingPreview(true), 20);
                    }}
                    aria-label="Replay live code animation"
                    className="p-1 rounded border border-zinc-200 dark:border-white/[0.08] bg-white dark:bg-[#0B0D11] text-zinc-600 hover:text-zinc-950 dark:text-zinc-300 dark:hover:text-white cursor-pointer"
                  >
                    <RotateCcw className="w-3 h-3" />
                  </button>
                </div>
              </div>

              <div
                data-testid="live-code-render"
                className="rounded-lg border border-zinc-200 dark:border-white/[0.08] bg-white dark:bg-[#0D0F14] p-3 flex items-center justify-center"
              >
                {codeSpec && codeSpec.elements.length > 0 ? (
                  <div
                    className="relative w-full max-w-[540px] overflow-hidden rounded border border-zinc-200 dark:border-white/[0.06]"
                    style={{
                      aspectRatio: `${codeSpec.width} / ${codeSpec.height}`,
                      backgroundColor: codeSpec.backgroundColor,
                    }}
                  >
                    {codeSpec.elements.map((el, idx) => {
                      const staggerStart = Math.min(0.6, idx * 0.08);
                      const localP = isAnimatingPreview
                        ? Math.max(0, Math.min(1, (animProgress - staggerStart) / (1 - staggerStart)))
                        : 1;
                      const eased = 1 - Math.pow(1 - localP, 3);
                      const offsetY = el.preset === 'slide-up' ? (1 - eased) * 28 : 0;
                      const offsetX =
                        el.preset === 'fly-diagonal'
                          ? (1 - eased) * -48
                          : el.preset === 'slide-left'
                          ? (1 - eased) * 28
                          : 0;
                      const scale =
                        el.preset === 'pop-spring' || el.preset === 'scale-fade'
                          ? 0.8 + 0.2 * eased
                          : 1;
                      const shadow =
                        theme === 'paper-cut'
                          ? '0 8px 20px rgba(0,0,0,0.32)'
                          : theme === 'clean-ui'
                          ? '0 4px 12px rgba(0,0,0,0.14)'
                          : undefined;

                      return (
                        <div
                          key={el.id}
                          onClick={() => onSelectLayer(el.id)}
                          title={el.name}
                          style={{
                            position: 'absolute',
                            left: `${(el.bbox.x / codeSpec.width) * 100}%`,
                            top: `${(el.bbox.y / codeSpec.height) * 100}%`,
                            width: `${(el.bbox.width / codeSpec.width) * 100}%`,
                            height: `${(el.bbox.height / codeSpec.height) * 100}%`,
                            zIndex: el.zIndex,
                            opacity: eased,
                            transform: `translate3d(${offsetX}px, ${offsetY}px, 0) scale(${scale})`,
                            boxShadow: el.vectorPaths.length === 0 ? shadow : undefined,
                          }}
                        >
                          {el.renderKind === 'svg-vector' && el.vectorPaths.length > 0 ? (
                            <svg
                              viewBox={el.svgViewBox}
                              width="100%"
                              height="100%"
                              style={{ display: 'block', overflow: 'visible' }}
                            >
                              {el.vectorPaths.map((vp, pIdx) => (
                                <path
                                  key={pIdx}
                                  d={vp.d}
                                  fill={theme === 'blueprint' ? 'transparent' : vp.fill}
                                  stroke={theme === 'blueprint' ? '#38BDF8' : 'none'}
                                  strokeWidth={theme === 'blueprint' ? 2 : 0}
                                />
                              ))}
                            </svg>
                          ) : (
                            <div
                              style={{
                                position: 'relative',
                                width: '100%',
                                height: '100%',
                                overflow: 'hidden',
                                backgroundColor:
                                  theme === 'blueprint' ? 'transparent' : el.primaryColor,
                                border:
                                  theme === 'blueprint' ? '2px solid #38BDF8' : 'none',
                                borderRadius:
                                  el.renderKind === 'circle' || el.renderKind === 'pill'
                                    ? '9999px'
                                    : `${Math.max(4, Math.round(el.borderRadiusPx * 0.45))}px`,
                              }}
                            >
                              {el.vectorPaths.length > 0 && (
                                <svg
                                  viewBox={el.svgViewBox}
                                  width="100%"
                                  height="100%"
                                  style={{ display: 'block' }}
                                >
                                  {el.vectorPaths.map((vp, pIdx) => (
                                    <path key={pIdx} d={vp.d} fill={vp.fill} />
                                  ))}
                                </svg>
                              )}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                ) : (
                  <div className="py-12 text-xs text-zinc-500">
                    Scan or Smart Select at least 1 object to generate live code preview.
                  </div>
                )}
              </div>
            </div>
          </div>
        )}

        {/* Right Pane: Real Generated React / Remotion + SVG Code */}
        {paneMode !== 'preview' && (
          <div className="flex flex-col min-h-0 bg-white dark:bg-[#0B0C10] overflow-hidden">
            <div className="px-4 py-2.5 border-b border-zinc-200 dark:border-white/[0.07] bg-zinc-50 dark:bg-[#0E1015] flex items-center justify-between gap-2 text-xs shrink-0">
              <div className="flex items-center gap-2 min-w-0">
                <span className="font-mono text-zinc-800 dark:text-zinc-200 truncate">
                  {outputFormat === 'css-keyframes'
                    ? 'ConvertedScene.html'
                    : outputFormat === 'react-tailwind'
                    ? 'ConvertedGraphicView.tsx'
                    : 'ConvertedImageScene.tsx'}
                </span>
                <span className="font-mono text-[11px] text-zinc-500 whitespace-nowrap">
                  {aiGeneratedCode ? 'AI Semantic' : 'Vector + JSX'}
                </span>
              </div>
              {aiGeneratedCode && (
                <button
                  type="button"
                  onClick={onClearAiCode}
                  className="text-[11px] text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-200 cursor-pointer whitespace-nowrap"
                >
                  Reset to Vector TSX
                </button>
              )}
            </div>

            <div className="flex-1 min-h-0 overflow-auto p-4">
              <pre
                data-testid="generated-tsx-code"
                className="text-xs font-mono text-zinc-800 dark:text-zinc-200 leading-relaxed whitespace-pre"
              >
                <code>{displayCode}</code>
              </pre>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
