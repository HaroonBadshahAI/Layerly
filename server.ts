import 'dotenv/config';
import { execFile, spawn, type ChildProcess } from 'child_process';
import { randomUUID } from 'crypto';
import express from 'express';
import fs from 'fs/promises';
import http from 'http';
import os from 'os';
import path from 'path';
import { promisify } from 'util';
import { createServer as createViteServer } from 'vite';
import { GoogleGenAI, Type, type GenerateContentParameters } from '@google/genai';
import { parseGeminiApiError } from './src/utils/aiErrors';
import {
  parseFfmpegProgressEnd,
  parseFfmpegProgressFrame,
  unpackBinaryFrameBatch,
} from './src/utils/videoExportHelpers';
import {
  refineLayerWithLocalVision,
  scanLayersWithLocalVision,
  scanShapesWithLocalVision,
  segmentBoxWithLocalVision,
  smartSelectWithLocalVision,
} from './src/server/localVisionEngine';
import type { NormalizedBox, ScanFilterMode } from './src/types/layers';

const execFileAsync = promisify(execFile);

const PORT = 3000;

function getAiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY is not configured in the server environment.');
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

function parseBase64Image(dataUrlOrBase64: string): { mimeType: string; data: string } {
  const match = dataUrlOrBase64.match(/^data:([^;]+);base64,(.+)$/);
  if (match) {
    return { mimeType: match[1], data: match[2] };
  }
  return { mimeType: 'image/png', data: dataUrlOrBase64 };
}

function parseJsonSafe<T>(raw: string | undefined, fallback: T): T {
  if (!raw) return fallback;
  const cleaned = raw.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/i, '').trim();
  try {
    return JSON.parse(cleaned) as T;
  } catch {
    const firstBrace = cleaned.indexOf('{');
    const lastBrace = cleaned.lastIndexOf('}');
    if (firstBrace >= 0 && lastBrace > firstBrace) {
      try {
        return JSON.parse(cleaned.slice(firstBrace, lastBrace + 1)) as T;
      } catch {
        return fallback;
      }
    }
    return fallback;
  }
}

async function generateWithModelFallback(
  ai: GoogleGenAI,
  params: Omit<GenerateContentParameters, 'model'>
) {
  try {
    return await ai.models.generateContent({
      model: 'gemini-4-hydrogen',
      ...params,
    });
  } catch (err) {
    const parsed = parseGeminiApiError(err);
    if (parsed.code === 'QUOTA_EXCEEDED' || parsed.httpStatus === 503) {
      return await ai.models.generateContent({
        model: 'gemini-3.1-flash-lite',
        ...params,
      });
    }
    throw err;
  }
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '100mb' }));

  app.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      localVisionReady: true,
      aiConfigured: Boolean(process.env.GEMINI_API_KEY),
    });
  });

  // 0. Free Open-Source Local Vision Endpoints (OpenCV 5 WASM + DETR + SlimSAM, zero paid API keys)
  app.post('/api/vision/scan-layers', async (req, res) => {
    try {
      const { imageDataUrl, filterMode = 'all' } = req.body as {
        imageDataUrl?: string;
        filterMode?: ScanFilterMode;
      };
      if (!imageDataUrl) {
        return res.status(400).json({ error: 'Missing imageDataUrl in request body.' });
      }
      const result = await scanLayersWithLocalVision(imageDataUrl, filterMode);
      res.json(result);
    } catch (error) {
      console.error('Local vision scan error:', error);
      res.status(500).json({
        error: error instanceof Error ? error.message : 'Local vision scan failed.',
      });
    }
  });

  app.post('/api/vision/scan-shapes', async (req, res) => {
    try {
      const { imageDataUrl, filterMode = 'all' } = req.body as {
        imageDataUrl?: string;
        filterMode?: ScanFilterMode;
      };
      if (!imageDataUrl) {
        return res.status(400).json({ error: 'Missing imageDataUrl in request body.' });
      }
      const result = await scanShapesWithLocalVision(imageDataUrl, filterMode);
      res.json(result);
    } catch (error) {
      console.error('Local OpenCV shape scan error:', error);
      res.status(500).json({
        error: error instanceof Error ? error.message : 'Local shape scan failed.',
      });
    }
  });

  app.post('/api/vision/smart-select', async (req, res) => {
    try {
      const { imageDataUrl, xNorm, yNorm } = req.body as {
        imageDataUrl?: string;
        xNorm?: number;
        yNorm?: number;
      };
      if (!imageDataUrl || typeof xNorm !== 'number' || typeof yNorm !== 'number') {
        return res.status(400).json({ error: 'Missing imageDataUrl, xNorm, or yNorm.' });
      }
      const selection = await smartSelectWithLocalVision(imageDataUrl, xNorm, yNorm);
      res.json({ selection });
    } catch (error) {
      console.error('Local vision smart-select error:', error);
      res.status(500).json({
        error: error instanceof Error ? error.message : 'Smart select segmentation failed.',
      });
    }
  });

  app.post('/api/vision/segment-box', async (req, res) => {
    try {
      const { imageDataUrl, boxNorm } = req.body as {
        imageDataUrl?: string;
        boxNorm?: NormalizedBox;
      };
      if (!imageDataUrl || !boxNorm) {
        return res.status(400).json({ error: 'Missing imageDataUrl or boxNorm.' });
      }
      const segment = await segmentBoxWithLocalVision(imageDataUrl, boxNorm);
      res.json({ segment });
    } catch (error) {
      console.error('Local vision box-segment error:', error);
      res.status(500).json({
        error: error instanceof Error ? error.message : 'Box crop segmentation failed.',
      });
    }
  });

  app.post('/api/vision/refine-layer', async (req, res) => {
    try {
      const { cropDataUrl, layerName } = req.body as {
        cropDataUrl?: string;
        layerName?: string;
      };
      if (!cropDataUrl) {
        return res.status(400).json({ error: 'Missing cropDataUrl.' });
      }
      const refinement = await refineLayerWithLocalVision(cropDataUrl, layerName ?? 'Layer');
      res.json({ refinement });
    } catch (error) {
      console.error('Local vision refine error:', error);
      res.status(500).json({
        error: error instanceof Error ? error.message : 'Layer matte refine failed.',
      });
    }
  });

  // 1. Optional Gemini Auto-Scan fallback: Detects UI elements, geometric shapes, and objects
  app.post('/api/ai/scan-layers', async (req, res) => {
    try {
      const { imageDataUrl, filterMode = 'all' } = req.body as {
        imageDataUrl?: string;
        filterMode?: string;
      };

      if (!imageDataUrl) {
        return res.status(400).json({ error: 'Missing imageDataUrl in request body.' });
      }

      const ai = getAiClient();
      const { mimeType, data } = parseBase64Image(imageDataUrl);

      const focusInstruction =
        filterMode === 'ui-element'
          ? 'Focus specifically on UI elements: buttons, cards, badges, pills, icons, text blocks, and navigation bars.'
          : filterMode === 'shape'
          ? 'Focus specifically on geometric shapes: rectangles, squares, circles, pills, rounded cards, and lines.'
          : filterMode === 'object'
          ? 'Focus specifically on distinct physical or illustrative objects: humans, people, vehicles, airplanes, animals, products, or props.'
          : 'Detect ALL distinct visual layers suitable for motion graphic animation: UI elements (buttons, cards, icons, pills, text blocks), geometric shapes (rectangles, squares, circles), and distinct objects (humans, airplanes, vehicles, props).';

      const prompt = `You are a SAM-style object-first motion-graphics layer separation engine for Remotion.
Analyze the provided image and segment it into clean, COMPLETE animatable objects and UI layers.
${focusInstruction}

CRITICAL OBJECT-FIRST RULES:
1. Prioritize BIG, COMPLETE primary objects FIRST (e.g., entire human, entire airplane, entire vehicle, main UI card, hero geometric shape).
2. NEVER segment by color alone! Keep multi-color parts of the same object together as ONE unified bounding box (e.g., an airplane's white body + grey wings + orange tail + black windows = ONE "Commercial Airplane" object; a person's head + shirt + pants + shoes = ONE "Person" object).
3. Only separate distinct inner UI controls (e.g., a pill button or badge strictly inside a card) when they are genuine standalone interactive UI elements, NOT shading/stripes on an illustration.
4. Return coordinates in normalized 0..1000 image space: ymin, xmin, ymax, xmax. Keep bounding boxes tight without clipping object edges.
5. Order layers back-to-front using zIndex (1 = furthest back layer, higher = foreground overlays/buttons).
6. Suggest a Remotion entrance preset: "pop-spring", "slide-up", "slide-left", "fly-diagonal", "scale-fade", or "float-idle".
7. Set punchInteriorHoles=true ONLY for rings/icons/text with true background cutouts inside; set preserveEnclosedChildren=true for filled UI cards/buttons containing text/icons.`;

      const response = await generateWithModelFallback(ai, {
        contents: {
          parts: [
            { inlineData: { mimeType, data } },
            { text: prompt },
          ],
        },
        config: {
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              layers: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    name: { type: Type.STRING },
                    category: {
                      type: Type.STRING,
                      enum: ['ui-element', 'shape', 'object'],
                    },
                    shape: {
                      type: Type.STRING,
                      enum: ['rectangle', 'square', 'circle', 'pill', 'icon', 'text', 'organic'],
                    },
                    ymin: { type: Type.NUMBER },
                    xmin: { type: Type.NUMBER },
                    ymax: { type: Type.NUMBER },
                    xmax: { type: Type.NUMBER },
                    zIndex: { type: Type.INTEGER },
                    preset: {
                      type: Type.STRING,
                      enum: ['pop-spring', 'slide-up', 'slide-left', 'fly-diagonal', 'scale-fade', 'float-idle'],
                    },
                    punchInteriorHoles: { type: Type.BOOLEAN },
                    preserveEnclosedChildren: { type: Type.BOOLEAN },
                    confidence: { type: Type.NUMBER },
                  },
                  required: [
                    'name',
                    'category',
                    'shape',
                    'ymin',
                    'xmin',
                    'ymax',
                    'xmax',
                    'zIndex',
                    'preset',
                    'punchInteriorHoles',
                    'preserveEnclosedChildren',
                  ],
                },
              },
            },
            required: ['layers'],
          },
        },
      });

      const parsed = parseJsonSafe<{
        layers: Array<{
          name: string;
          category: 'ui-element' | 'shape' | 'object';
          shape: 'rectangle' | 'square' | 'circle' | 'pill' | 'icon' | 'text' | 'organic';
          ymin: number;
          xmin: number;
          ymax: number;
          xmax: number;
          zIndex: number;
          preset: 'pop-spring' | 'slide-up' | 'slide-left' | 'fly-diagonal' | 'scale-fade' | 'float-idle';
          punchInteriorHoles: boolean;
          preserveEnclosedChildren: boolean;
          confidence?: number;
        }>;
      }>(response.text, { layers: [] });

      res.json({ layers: parsed.layers ?? [] });
    } catch (error) {
      const parsed = parseGeminiApiError(error);
      res.status(parsed.httpStatus).json({
        error: parsed.userMessage,
        code: parsed.code,
        retryAfterSeconds: parsed.retryAfterSeconds,
      });
    }
  });

  // 2. AI Smart Selection: User clicks (xNorm, yNorm) in [0..1000] and AI identifies the exact clicked element
  app.post('/api/ai/smart-select', async (req, res) => {
    try {
      const { imageDataUrl, xNorm, yNorm } = req.body as {
        imageDataUrl?: string;
        xNorm?: number;
        yNorm?: number;
      };

      if (!imageDataUrl || typeof xNorm !== 'number' || typeof yNorm !== 'number') {
        return res.status(400).json({ error: 'Missing imageDataUrl, xNorm, or yNorm.' });
      }

      const ai = getAiClient();
      const { mimeType, data } = parseBase64Image(imageDataUrl);

      const prompt = `You are a SAM-style semantic object selector. The user clicked at normalized coordinates (x=${Math.round(
        xNorm
      )}, y=${Math.round(yNorm)}) where the image spans 0..1000 on both axes.
Identify the COMPLETE object, geometric shape, or standalone UI control directly under that coordinate — NEVER select only a single color patch of a larger object!
- If the user clicked on part of a multi-color object (e.g., an airplane's wing/tail/stripe, or a person's shirt/face), return the tight bounding box of the ENTIRE object (whole airplane, whole person).
- If the user clicked directly on a distinct UI button/pill/badge inside a card, return that complete button/pill (including its enclosed text/icon).
- Return tight [ymin, xmin, ymax, xmax] in 0..1000 coordinates, a concise human-readable name, category, shape geometry, and cleanup hints.`;

      const response = await generateWithModelFallback(ai, {
        contents: {
          parts: [
            { inlineData: { mimeType, data } },
            { text: prompt },
          ],
        },
        config: {
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              name: { type: Type.STRING },
              category: {
                type: Type.STRING,
                enum: ['ui-element', 'shape', 'object'],
              },
              shape: {
                type: Type.STRING,
                enum: ['rectangle', 'square', 'circle', 'pill', 'icon', 'text', 'organic'],
              },
              ymin: { type: Type.NUMBER },
              xmin: { type: Type.NUMBER },
              ymax: { type: Type.NUMBER },
              xmax: { type: Type.NUMBER },
              preset: {
                type: Type.STRING,
                enum: ['pop-spring', 'slide-up', 'slide-left', 'fly-diagonal', 'scale-fade', 'float-idle'],
              },
              punchInteriorHoles: { type: Type.BOOLEAN },
              preserveEnclosedChildren: { type: Type.BOOLEAN },
            },
            required: [
              'name',
              'category',
              'shape',
              'ymin',
              'xmin',
              'ymax',
              'xmax',
              'preset',
              'punchInteriorHoles',
              'preserveEnclosedChildren',
            ],
          },
        },
      });

      const parsed = parseJsonSafe<Record<string, unknown>>(response.text, {});
      res.json({ selection: parsed });
    } catch (error) {
      const parsed = parseGeminiApiError(error);
      res.status(parsed.httpStatus).json({
        error: parsed.userMessage,
        code: parsed.code,
        retryAfterSeconds: parsed.retryAfterSeconds,
      });
    }
  });

  // 3. AI Layer Cleanup Advisor: Evaluates a cropped layer and recommends optimal alpha cleanup & motion settings
  app.post('/api/ai/refine-layer', async (req, res) => {
    try {
      const { cropDataUrl, layerName } = req.body as {
        cropDataUrl?: string;
        layerName?: string;
      };

      if (!cropDataUrl) {
        return res.status(400).json({ error: 'Missing cropDataUrl.' });
      }

      const ai = getAiClient();
      const { mimeType, data } = parseBase64Image(cropDataUrl);

      const prompt = `Inspect this cropped graphic layer named "${layerName ?? 'Layer'}".
Recommend optimal transparent-background cleanup parameters so it composites cleanly in Remotion:
- tolerance (integer 18-80): higher if background has gradients/compression artifacts, lower (24-38) for crisp vector edges.
- edgeFeather (0, 1, or 2): subtle anti-aliased edge smoothing.
- punchInteriorHoles (boolean): true if there are interior white/background gaps inside rings, text, or complex silhouettes; false if interior light areas are part of the foreground object (like white text on an orange button or white plane fuselage).
- preserveEnclosedChildren (boolean): true if this is a container/button/card with internal icons/text that must remain opaque.
- defringe (boolean): true to remove light/dark haloing along transparent edges.
- suggestedName (string): clean concise layer name.
- notes (string): 1 short sentence describing the cleanup applied.`;

      const response = await generateWithModelFallback(ai, {
        contents: {
          parts: [
            { inlineData: { mimeType, data } },
            { text: prompt },
          ],
        },
        config: {
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              tolerance: { type: Type.INTEGER },
              edgeFeather: { type: Type.INTEGER },
              punchInteriorHoles: { type: Type.BOOLEAN },
              preserveEnclosedChildren: { type: Type.BOOLEAN },
              defringe: { type: Type.BOOLEAN },
              suggestedName: { type: Type.STRING },
              notes: { type: Type.STRING },
            },
            required: [
              'tolerance',
              'edgeFeather',
              'punchInteriorHoles',
              'preserveEnclosedChildren',
              'defringe',
              'suggestedName',
              'notes',
            ],
          },
        },
      });

      const parsed = parseJsonSafe<Record<string, unknown>>(response.text, {});
      res.json({ refinement: parsed });
    } catch (error) {
      const parsed = parseGeminiApiError(error);
      res.status(parsed.httpStatus).json({
        error: parsed.userMessage,
        code: parsed.code,
        retryAfterSeconds: parsed.retryAfterSeconds,
      });
    }
  });

  // 3b. AI Image-to-Code: Converts the uploaded image + detected layers into clean React/Remotion + SVG/Tailwind TSX code
  app.post('/api/ai/image-to-code', async (req, res) => {
    try {
      const {
        imageDataUrl,
        styleTheme = 'clean-ui',
        outputFormat = 'remotion-tsx',
        width = 1280,
        height = 853,
        layersSummary = [],
      } = req.body as {
        imageDataUrl?: string;
        styleTheme?: string;
        outputFormat?: string;
        width?: number;
        height?: number;
        layersSummary?: Array<{
          name: string;
          category: string;
          shape: string;
          bbox: { x: number; y: number; width: number; height: number };
        }>;
      };

      if (!imageDataUrl) {
        return res.status(400).json({ error: 'Missing imageDataUrl in request body.' });
      }

      const ai = getAiClient();
      const { mimeType, data } = parseBase64Image(imageDataUrl);

      const targetDesc =
        outputFormat === 'react-tailwind'
          ? 'a self-contained React + Tailwind CSS + inline SVG component named ConvertedGraphicView (no external image URLs or PNG files)'
          : `a self-contained Remotion + React + inline SVG TSX scene named ConvertedImageScene (with RemotionRoot Composition width=${width}, height=${height}, fps=30, durationInFrames=120 using spring() and interpolate())`;

      const prompt = `You are an expert motion-graphics and design-to-code engineer (inspired by Remotion and lemo-opuscar).
Convert the uploaded image (${width}x${height}) into ${targetDesc}.
Aesthetic style theme: "${styleTheme}" (clean-ui | swiss-motion | paper-cut | blueprint).
Detected object & UI regions for layout alignment:
${JSON.stringify(layersSummary.slice(0, 12))}

Requirements:
- Recreate all visible text, cards, buttons, pills, geometric shapes, and main objects faithfully using clean JSX, CSS/Tailwind, and inline <svg><path /></svg> graphics — NO raster <img> or external assets.
- Match exact colors, typography hierarchy, rounded corners, and relative positions.
- Keep the TSX valid, clean, and ready to copy-paste into a project. Return ONLY valid TypeScript/TSX source code without markdown fences.`;

      const response = await generateWithModelFallback(ai, {
        contents: {
          parts: [
            { inlineData: { mimeType, data } },
            { text: prompt },
          ],
        },
      });

      const raw = (response.text ?? '').trim();
      const code = raw
        .replace(/^```(?:tsx|typescript|jsx|javascript)?\s*/i, '')
        .replace(/```\s*$/i, '')
        .trim();

      res.json({ code });
    } catch (error) {
      const parsed = parseGeminiApiError(error);
      res.status(parsed.httpStatus).json({
        error: parsed.userMessage,
        code: parsed.code,
        retryAfterSeconds: parsed.retryAfterSeconds,
      });
    }
  });

  function runFfmpegWithProgress(
    args: string[],
    onFrame?: (frame: number) => void,
    onChild?: (child: ChildProcess) => void,
    onMuxingMetadata?: () => void
  ): Promise<void> {
    return new Promise((resolve, reject) => {
      const child = spawn('ffmpeg', args);
      onChild?.(child);
      let stderrTail = '';
      let stdoutBuffer = '';

      const processLines = (text: string) => {
        const parsedFrame = parseFfmpegProgressFrame(text);
        if (parsedFrame !== null) {
          onFrame?.(parsedFrame);
        }
        if (parseFfmpegProgressEnd(text)) {
          onMuxingMetadata?.();
        }
      };

      child.stdout?.on('data', (chunk: Buffer) => {
        stdoutBuffer += chunk.toString('utf8');
        const lastNewline = stdoutBuffer.lastIndexOf('\n');
        if (lastNewline >= 0) {
          const complete = stdoutBuffer.slice(0, lastNewline + 1);
          stdoutBuffer = stdoutBuffer.slice(lastNewline + 1);
          processLines(complete);
        }
      });

      child.stderr?.on('data', (chunk: Buffer) => {
        stderrTail = (stderrTail + chunk.toString('utf8')).slice(-4000);
      });

      child.on('error', (err) => {
        reject(err);
      });

      child.on('close', (code) => {
        if (stdoutBuffer.trim()) {
          processLines(stdoutBuffer);
        }
        if (code === 0) {
          resolve();
        } else {
          const lastLine = stderrTail.trim().split('\n').pop() || '';
          reject(new Error(lastLine || `ffmpeg exited with status ${code ?? 'unknown'}.`));
        }
      });
    });
  }

  type ServerEncodePhase = 'uploading' | 'palette' | 'encoding' | 'metadata' | 'done' | 'error' | 'cancelled';

  function buildFfmpegArgsForFormat(params: {
    inputArgs: string[];
    format: 'mp4' | 'webm' | 'gif';
    fps: number;
    ext: 'png' | 'jpg';
    transparent: boolean;
    outputPath: string;
    singlePassGif: boolean;
  }): { args: string[]; contentType: string; defaultFilename: string } {
    const { inputArgs, format, fps, ext, transparent, outputPath, singlePassGif } = params;
    const safeFps = Math.max(10, Math.min(60, Math.round(Number(fps) || 30)));

    if (format === 'webm') {
      const pixFmt = transparent && ext === 'png' ? 'yuva420p' : 'yuv420p';
      return {
        args: [
          '-y',
          ...inputArgs,
          '-c:v',
          'libvpx-vp9',
          '-deadline',
          'realtime',
          '-cpu-used',
          '8',
          '-threads',
          '4',
          '-row-mt',
          '1',
          '-pix_fmt',
          pixFmt,
          '-auto-alt-ref',
          '0',
          '-b:v',
          '0',
          '-crf',
          '31',
          '-progress',
          'pipe:1',
          outputPath,
        ],
        contentType: 'video/webm',
        defaultFilename: 'layer-motion-animation.webm',
      };
    }

    if (format === 'gif') {
      const gifFps = Math.min(20, safeFps);
      if (singlePassGif) {
        return {
          args: [
            '-y',
            ...inputArgs,
            '-vf',
            `fps=${gifFps},split[s0][s1];[s0]palettegen=reserve_transparent=1:stats_mode=diff[p];[s1][p]paletteuse=dither=bayer:bayer_scale=3:alpha_threshold=128`,
            '-progress',
            'pipe:1',
            outputPath,
          ],
          contentType: 'image/gif',
          defaultFilename: 'layer-motion-animation.gif',
        };
      }
    }

    return {
      args: [
        '-y',
        ...inputArgs,
        '-c:v',
        'libx264',
        '-preset',
        'ultrafast',
        '-threads',
        '4',
        '-pix_fmt',
        'yuv420p',
        '-movflags',
        '+faststart',
        '-crf',
        '20',
        '-progress',
        'pipe:1',
        outputPath,
      ],
      contentType: 'video/mp4',
      defaultFilename: 'layer-motion-animation.mp4',
    };
  }

  async function encodeJobOnDisk(params: {
    tmpDir: string;
    format: 'mp4' | 'webm' | 'gif';
    fps: number;
    ext: 'png' | 'jpg';
    transparent: boolean;
    totalFrames?: number;
    onFrame?: (frame: number) => void;
    onPhase?: (phase: ServerEncodePhase) => void;
    onChild?: (child: ChildProcess) => void;
  }): Promise<{ outputPath: string; contentType: string; defaultFilename: string }> {
    const {
      tmpDir,
      format,
      fps,
      ext,
      transparent,
      totalFrames = 120,
      onFrame,
      onPhase,
      onChild,
    } = params;
    const safeFps = Math.max(10, Math.min(60, Math.round(Number(fps) || 30)));
    const inputPattern = path.join(tmpDir, `frame_%04d.${ext}`);

    if (format === 'gif') {
      const gifFps = Math.min(20, safeFps);
      const outGif = path.join(tmpDir, 'animation.gif');
      if (totalFrames <= 240) {
        onPhase?.('encoding');
        const built = buildFfmpegArgsForFormat({
          inputArgs: ['-framerate', String(safeFps), '-i', inputPattern],
          format: 'gif',
          fps: safeFps,
          ext,
          transparent,
          outputPath: outGif,
          singlePassGif: true,
        });
        await runFfmpegWithProgress(built.args, onFrame, onChild, () => onPhase?.('metadata'));
        onPhase?.('metadata');
        return {
          outputPath: outGif,
          contentType: 'image/gif',
          defaultFilename: 'layer-motion-animation.gif',
        };
      }

      const palettePath = path.join(tmpDir, 'palette.png');
      onPhase?.('palette');
      await runFfmpegWithProgress(
        [
          '-y',
          '-framerate',
          String(safeFps),
          '-i',
          inputPattern,
          '-vf',
          `fps=${gifFps},palettegen=reserve_transparent=1:stats_mode=diff`,
          palettePath,
        ],
        undefined,
        onChild
      );
      onPhase?.('encoding');
      await runFfmpegWithProgress(
        [
          '-y',
          '-framerate',
          String(safeFps),
          '-i',
          inputPattern,
          '-i',
          palettePath,
          '-lavfi',
          `fps=${gifFps} [x]; [x][1:v] paletteuse=dither=bayer:bayer_scale=3:alpha_threshold=128`,
          '-progress',
          'pipe:1',
          outGif,
        ],
        onFrame,
        onChild,
        () => onPhase?.('metadata')
      );
      onPhase?.('metadata');
      return {
        outputPath: outGif,
        contentType: 'image/gif',
        defaultFilename: 'layer-motion-animation.gif',
      };
    }

    const outPath = path.join(tmpDir, format === 'webm' ? 'animation.webm' : 'animation.mp4');
    const built = buildFfmpegArgsForFormat({
      inputArgs: ['-framerate', String(safeFps), '-i', inputPattern],
      format,
      fps: safeFps,
      ext,
      transparent,
      outputPath: outPath,
      singlePassGif: false,
    });
    onPhase?.('encoding');
    await runFfmpegWithProgress(built.args, onFrame, onChild, () => onPhase?.('metadata'));
    onPhase?.('metadata');
    return {
      outputPath: outPath,
      contentType: built.contentType,
      defaultFilename: built.defaultFilename,
    };
  }

  interface VideoExportJob {
    id: string;
    tmpDir: string;
    format: 'mp4' | 'webm' | 'gif';
    fps: number;
    ext: 'png' | 'jpg';
    transparent: boolean;
    filename: string;
    totalFrames: number;
    receivedFrames: number;
    encodedFrame: number;
    status: 'uploading' | 'encoding' | 'done' | 'error' | 'cancelled';
    phase: ServerEncodePhase;
    streamingPipe: boolean;
    nextPipeIndex: number;
    pendingPipeFrames: Map<number, Buffer>;
    lastPipeFrameBuf?: Buffer;
    repeatDiskFrames: Set<number>;
    pipePumpActive: boolean;
    finishRequested: boolean;
    stdinEnded: boolean;
    outputPath?: string;
    contentType?: string;
    error?: string;
    child?: ChildProcess;
    createdAt: number;
  }

  const exportJobs = new Map<string, VideoExportJob>();

  const pumpPipeFrames = async (job: VideoExportJob) => {
    if (!job.streamingPipe || job.pipePumpActive || !job.child?.stdin) return;
    job.pipePumpActive = true;
    const stdin = job.child.stdin;

    try {
      while (job.status !== 'cancelled' && job.status !== 'error') {
        const buf = job.pendingPipeFrames.get(job.nextPipeIndex);
        if (buf === undefined) break;
        job.pendingPipeFrames.delete(job.nextPipeIndex);
        job.nextPipeIndex += 1;

        let writeBuf: Buffer | undefined = buf;
        if (buf.byteLength === 0) {
          writeBuf = job.lastPipeFrameBuf;
        } else {
          job.lastPipeFrameBuf = buf;
        }
        if (!writeBuf || writeBuf.byteLength === 0) continue;

        if (!stdin.writable || job.stdinEnded) break;
        const ok = stdin.write(writeBuf);
        if (!ok) {
          await new Promise<void>((resolve) => {
            const onDone = () => {
              stdin.off('drain', onDone);
              stdin.off('close', onDone);
              stdin.off('error', onDone);
              resolve();
            };
            stdin.once('drain', onDone);
            stdin.once('close', onDone);
            stdin.once('error', onDone);
          });
        }
      }

      if (
        job.finishRequested &&
        !job.stdinEnded &&
        job.pendingPipeFrames.size === 0 &&
        stdin.writable
      ) {
        job.stdinEnded = true;
        stdin.end();
      }
    } finally {
      job.pipePumpActive = false;
      // Re-check in case new frames or finish arrived right before releasing lock
      if (
        job.streamingPipe &&
        job.status !== 'cancelled' &&
        job.status !== 'error' &&
        (job.pendingPipeFrames.has(job.nextPipeIndex) ||
          (job.finishRequested && !job.stdinEnded && job.pendingPipeFrames.size === 0))
      ) {
        void pumpPipeFrames(job);
      }
    }
  };

  const spawnLivePipeEncoder = (job: VideoExportJob) => {
    const outName =
      job.format === 'webm'
        ? 'animation.webm'
        : job.format === 'gif'
        ? 'animation.gif'
        : 'animation.mp4';
    const outPath = path.join(job.tmpDir, outName);
    const vcodec = job.ext === 'png' ? 'png' : 'mjpeg';
    const built = buildFfmpegArgsForFormat({
      inputArgs: ['-f', 'image2pipe', '-vcodec', vcodec, '-framerate', String(job.fps), '-i', 'pipe:0'],
      format: job.format,
      fps: job.fps,
      ext: job.ext,
      transparent: job.transparent,
      outputPath: outPath,
      singlePassGif: true,
    });

    const child = spawn('ffmpeg', built.args);
    job.child = child;
    job.outputPath = outPath;
    job.contentType = built.contentType;

    let stderrTail = '';
    let stdoutBuffer = '';

    child.stdin?.on('error', () => {
      // ignore EPIPE if process exited/cancelled
    });

    const processLines = (text: string) => {
      const parsedFrame = parseFfmpegProgressFrame(text);
      if (parsedFrame !== null) {
        job.encodedFrame = Math.max(job.encodedFrame, parsedFrame);
      }
      if (parseFfmpegProgressEnd(text) && job.status !== 'cancelled') {
        job.phase = 'metadata';
      }
    };

    child.stdout?.on('data', (chunk: Buffer) => {
      stdoutBuffer += chunk.toString('utf8');
      const lastNewline = stdoutBuffer.lastIndexOf('\n');
      if (lastNewline >= 0) {
        const complete = stdoutBuffer.slice(0, lastNewline + 1);
        stdoutBuffer = stdoutBuffer.slice(lastNewline + 1);
        processLines(complete);
      }
    });

    child.stderr?.on('data', (chunk: Buffer) => {
      stderrTail = (stderrTail + chunk.toString('utf8')).slice(-4000);
    });

    child.on('error', (err) => {
      if (job.status === 'cancelled') return;
      job.status = 'error';
      job.phase = 'error';
      job.error = err.message || 'Failed to spawn ffmpeg encoder.';
    });

    child.on('close', (code) => {
      if (stdoutBuffer.trim()) {
        processLines(stdoutBuffer);
      }
      if (job.status === 'cancelled') return;
      if (code === 0) {
        job.encodedFrame = job.totalFrames;
        job.phase = 'done';
        job.status = 'done';
        console.info(
          `[VideoExportServer] PipeCompleted job=${job.id} format=${job.format} elapsedMs=${Date.now() - job.createdAt}`
        );
      } else {
        const lastLine = stderrTail.trim().split('\n').pop() || '';
        job.status = 'error';
        job.phase = 'error';
        job.error = lastLine || `ffmpeg exited with status ${code ?? 'unknown'}.`;
        console.error(`[VideoExportServer] PipeError job=${job.id}: ${job.error}`);
      }
    });
  };

  const cleanupExpiredJobs = async () => {
    const cutoff = Date.now() - 10 * 60 * 1000;
    for (const [id, job] of exportJobs.entries()) {
      if (job.createdAt < cutoff) {
        exportJobs.delete(id);
        job.pendingPipeFrames.clear();
        job.lastPipeFrameBuf = undefined;
        job.repeatDiskFrames.clear();
        try {
          job.child?.kill('SIGKILL');
        } catch {
          // ignore
        }
        await fs.rm(job.tmpDir, { recursive: true, force: true }).catch(() => {});
      }
    }
  };

  // Chunked non-blocking video export lifecycle (supports live image2pipe streaming + binary chunks)
  app.post('/api/export/video/start', async (req, res) => {
    try {
      await cleanupExpiredJobs();
      const {
        format = 'mp4',
        fps = 30,
        totalFrames = 1,
        transparent = false,
        ext = 'jpg',
        filename,
        streaming = false,
      } = req.body as {
        format?: 'mp4' | 'webm' | 'gif';
        fps?: number;
        totalFrames?: number;
        transparent?: boolean;
        ext?: 'png' | 'jpg';
        filename?: string;
        streaming?: boolean;
      };

      const safeFormat = format === 'webm' || format === 'gif' ? format : 'mp4';
      const safeExt = ext === 'png' ? 'png' : 'jpg';
      const safeTotal = Math.max(1, Math.round(Number(totalFrames) || 1));
      const useStreamingPipe =
        Boolean(streaming) && (safeFormat !== 'gif' || safeTotal <= 240);
      const jobId = randomUUID();
      const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'layermotion-job-'));
      const safeName =
        typeof filename === 'string' && filename.trim()
          ? path.basename(filename.trim()).replace(/[^a-zA-Z0-9._-]/g, '-')
          : `layer-motion-animation.${safeFormat}`;

      const job: VideoExportJob = {
        id: jobId,
        tmpDir,
        format: safeFormat,
        fps: Math.max(10, Math.min(60, Math.round(Number(fps) || 30))),
        ext: safeExt,
        transparent: Boolean(transparent),
        filename: safeName,
        totalFrames: safeTotal,
        receivedFrames: 0,
        encodedFrame: 0,
        status: 'uploading',
        phase: useStreamingPipe ? 'encoding' : 'uploading',
        streamingPipe: useStreamingPipe,
        nextPipeIndex: 0,
        pendingPipeFrames: new Map(),
        lastPipeFrameBuf: undefined,
        repeatDiskFrames: new Set(),
        pipePumpActive: false,
        finishRequested: false,
        stdinEnded: false,
        createdAt: Date.now(),
      };
      exportJobs.set(jobId, job);

      if (useStreamingPipe) {
        spawnLivePipeEncoder(job);
      }

      console.info(
        `[VideoExportServer] Started job=${jobId} format=${safeFormat} totalFrames=${job.totalFrames} fps=${job.fps} ext=${safeExt} pipe=${useStreamingPipe}`
      );
      res.json({ jobId, streamingPipe: useStreamingPipe });
    } catch (error) {
      res.status(500).json({
        error: error instanceof Error ? error.message : 'Failed to initialize video export job.',
      });
    }
  });

  // High-throughput binary batch endpoint (no JSON/base64 inflation)
  app.post(
    '/api/export/video/chunk-bin/:jobId',
    express.raw({ type: 'application/octet-stream', limit: '50mb' }),
    async (req, res) => {
      try {
        const job = exportJobs.get(req.params.jobId);
        if (!job || job.status === 'cancelled' || job.status === 'error') {
          return res.status(404).json({
            error: job?.error || 'Video export job not found or cancelled.',
          });
        }
        const rawBody = req.body;
        if (!Buffer.isBuffer(rawBody) || rawBody.byteLength < 4) {
          return res.status(400).json({ error: 'Invalid binary frame batch.' });
        }

        const frames = unpackBinaryFrameBatch(rawBody);
        if (frames.length === 0) {
          return res.status(400).json({ error: 'Empty binary frame batch.' });
        }

        if (job.streamingPipe) {
          for (const item of frames) {
            job.pendingPipeFrames.set(item.index, Buffer.from(item.bytes));
          }
          job.receivedFrames += frames.length;
          void pumpPipeFrames(job);
        } else {
          await Promise.all(
            frames.map(async (item) => {
              if (item.bytes.byteLength === 0) {
                job.repeatDiskFrames.add(item.index);
                return;
              }
              const filePath = path.join(
                job.tmpDir,
                `frame_${String(item.index).padStart(4, '0')}.${job.ext}`
              );
              await fs.writeFile(filePath, item.bytes);
            })
          );
          job.receivedFrames += frames.length;
        }

        return res.json({
          ok: true,
          written: frames.length,
          receivedFrames: job.receivedFrames,
          encodedFrame: job.encodedFrame,
          queuedPipeFrames: job.pendingPipeFrames.size,
        });
      } catch (error) {
        return res.status(500).json({
          error: error instanceof Error ? error.message : 'Failed to ingest binary video chunk.',
        });
      }
    }
  );

  // Legacy JSON/base64 chunk endpoint preserved for backwards compatibility
  app.post('/api/export/video/chunk/:jobId', async (req, res) => {
    try {
      const job = exportJobs.get(req.params.jobId);
      if (!job || job.status === 'cancelled') {
        return res.status(404).json({ error: 'Video export job not found or cancelled.' });
      }
      const { startIndex = 0, frames } = req.body as {
        startIndex?: number;
        frames?: string[];
      };
      if (!Array.isArray(frames) || frames.length === 0) {
        return res.status(400).json({ error: 'No frames in chunk.' });
      }

      const baseIdx = Math.max(0, Math.round(Number(startIndex) || 0));
      if (job.streamingPipe) {
        frames.forEach((frameDataUrl, offset) => {
          const base64 = frameDataUrl.replace(/^data:image\/[a-zA-Z0-9+.-]+;base64,/, '');
          job.pendingPipeFrames.set(baseIdx + offset, Buffer.from(base64, 'base64'));
        });
        job.receivedFrames += frames.length;
        void pumpPipeFrames(job);
      } else {
        await Promise.all(
          frames.map(async (frameDataUrl, offset) => {
            const base64 = frameDataUrl.replace(/^data:image\/[a-zA-Z0-9+.-]+;base64,/, '');
            const filePath = path.join(
              job.tmpDir,
              `frame_${String(baseIdx + offset).padStart(4, '0')}.${job.ext}`
            );
            await fs.writeFile(filePath, Buffer.from(base64, 'base64'));
          })
        );
        job.receivedFrames += frames.length;
      }

      res.json({ ok: true, written: frames.length });
    } catch (error) {
      res.status(500).json({
        error: error instanceof Error ? error.message : 'Failed to write video chunk.',
      });
    }
  });

  app.post('/api/export/video/finish/:jobId', (req, res) => {
    const job = exportJobs.get(req.params.jobId);
    if (!job || job.status === 'cancelled') {
      return res.status(404).json({ error: 'Video export job not found or cancelled.' });
    }
    if (job.status === 'done' || job.status === 'error') {
      return res.json({ ok: true, status: job.status, phase: job.phase });
    }

    if (job.streamingPipe) {
      job.status = 'encoding';
      job.finishRequested = true;
      void pumpPipeFrames(job);
      return res.json({ ok: true, status: 'encoding', phase: job.phase });
    }

    if (job.status === 'encoding') {
      return res.json({ ok: true, status: job.status, phase: job.phase });
    }

    job.status = 'encoding';
    job.phase = job.format === 'gif' && job.totalFrames > 240 ? 'palette' : 'encoding';
    job.encodedFrame = 0;

    const materializeAndEncode = async () => {
      if (job.repeatDiskFrames.size > 0) {
        let lastValidPath: string | null = null;
        for (let i = 0; i < job.totalFrames; i++) {
          const framePath = path.join(job.tmpDir, `frame_${String(i).padStart(4, '0')}.${job.ext}`);
          if (job.repeatDiskFrames.has(i) && lastValidPath) {
            try {
              await fs.link(lastValidPath, framePath);
            } catch {
              await fs.copyFile(lastValidPath, framePath);
            }
          } else {
            lastValidPath = framePath;
          }
        }
      }
      return encodeJobOnDisk({
        tmpDir: job.tmpDir,
        format: job.format,
        fps: job.fps,
        ext: job.ext,
        transparent: job.transparent,
        totalFrames: job.totalFrames,
        onFrame: (frame) => {
          job.encodedFrame = Math.max(job.encodedFrame, frame);
        },
        onPhase: (phase) => {
          if (job.status !== 'cancelled') {
            job.phase = phase;
          }
        },
        onChild: (child) => {
          job.child = child;
        },
      });
    };

    void materializeAndEncode()
      .then((result) => {
        if (job.status === 'cancelled') return;
        job.outputPath = result.outputPath;
        job.contentType = result.contentType;
        job.encodedFrame = job.totalFrames;
        job.phase = 'done';
        job.status = 'done';
        console.info(
          `[VideoExportServer] Completed job=${job.id} format=${job.format} elapsedMs=${Date.now() - job.createdAt}`
        );
      })
      .catch((err) => {
        if (job.status === 'cancelled') return;
        job.status = 'error';
        job.phase = 'error';
        job.error = err instanceof Error ? err.message : 'Video encoding failed.';
        console.error(`[VideoExportServer] Error job=${job.id}: ${job.error}`);
      });

    return res.json({ ok: true, status: 'encoding', phase: job.phase });
  });

  app.get('/api/export/video/status/:jobId', (req, res) => {
    const job = exportJobs.get(req.params.jobId);
    if (!job) {
      return res.status(404).json({ error: 'Video export job not found.' });
    }
    return res.json({
      status: job.status,
      phase: job.phase,
      receivedFrames: job.receivedFrames,
      encodedFrame: job.encodedFrame,
      queuedPipeFrames: job.pendingPipeFrames.size,
      totalFrames: job.totalFrames,
      error: job.error,
    });
  });

  app.get('/api/export/video/download/:jobId', async (req, res) => {
    const job = exportJobs.get(req.params.jobId);
    if (!job || job.status !== 'done' || !job.outputPath) {
      return res.status(404).json({ error: 'Encoded video is not ready.' });
    }
    try {
      const buffer = await fs.readFile(job.outputPath);
      res.setHeader('Content-Type', job.contentType || `video/${job.format}`);
      res.setHeader('Content-Disposition', `attachment; filename="${job.filename}"`);
      res.send(buffer);
      res.on('finish', () => {
        exportJobs.delete(job.id);
        void fs.rm(job.tmpDir, { recursive: true, force: true }).catch(() => {});
      });
    } catch (error) {
      res.status(500).json({
        error: error instanceof Error ? error.message : 'Failed to read encoded video.',
      });
    }
  });

  app.delete('/api/export/video/:jobId', async (req, res) => {
    const job = exportJobs.get(req.params.jobId);
    if (job) {
      job.status = 'cancelled';
      exportJobs.delete(job.id);
      job.pendingPipeFrames.clear();
      job.lastPipeFrameBuf = undefined;
      job.repeatDiskFrames.clear();
      try {
        job.child?.kill('SIGKILL');
      } catch {
        // ignore
      }
      await fs.rm(job.tmpDir, { recursive: true, force: true }).catch(() => {});
    }
    res.json({ ok: true });
  });

  async function encodeExportFrames(params: {
    format: 'mp4' | 'webm' | 'gif';
    fps: number;
    frames: string[];
    transparent?: boolean;
  }): Promise<{ buffer: Buffer; contentType: string; filename: string }> {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'layermotion-video-'));
    try {
      const { format, fps, frames, transparent = false } = params;
      const firstIsPng = typeof frames[0] === 'string' && frames[0].startsWith('data:image/png');
      const ext: 'png' | 'jpg' = firstIsPng ? 'png' : 'jpg';

      await Promise.all(
        frames.map(async (frameDataUrl, idx) => {
          const base64 = frameDataUrl.replace(/^data:image\/[a-zA-Z0-9+.-]+;base64,/, '');
          const filePath = path.join(tmpDir, `frame_${String(idx).padStart(4, '0')}.${ext}`);
          await fs.writeFile(filePath, Buffer.from(base64, 'base64'));
        })
      );

      const encoded = await encodeJobOnDisk({
        tmpDir,
        format,
        fps,
        ext,
        transparent,
      });

      return {
        buffer: await fs.readFile(encoded.outputPath),
        contentType: encoded.contentType,
        filename: encoded.defaultFilename,
      };
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    }
  }

  // 4. Single-request fallback Video Export: Encodes rendered animation frames to H.264 MP4, transparent VP9 WebM, or Animated GIF
  app.post('/api/export/video', async (req, res) => {
    try {
      const {
        format = 'mp4',
        fps = 30,
        frames,
        transparent = false,
      } = req.body as {
        format?: 'mp4' | 'webm' | 'gif';
        fps?: number;
        frames?: string[];
        transparent?: boolean;
      };

      if (!Array.isArray(frames) || frames.length === 0) {
        return res.status(400).json({ error: 'No frames supplied for video encoding.' });
      }

      const safeFormat = format === 'webm' || format === 'gif' ? format : 'mp4';
      const result = await encodeExportFrames({
        format: safeFormat,
        fps,
        frames,
        transparent: Boolean(transparent),
      });

      res.setHeader('Content-Type', result.contentType);
      res.setHeader('Content-Disposition', `attachment; filename="${result.filename}"`);
      res.send(result.buffer);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Video encoding failed.';
      res.status(500).json({ error: message });
    }
  });

  // Backwards-compatible MP4 endpoint
  app.post('/api/export/mp4', async (req, res) => {
    try {
      const { fps = 30, frames } = req.body as {
        fps?: number;
        frames?: string[];
      };

      if (!Array.isArray(frames) || frames.length === 0) {
        return res.status(400).json({ error: 'No frames supplied for MP4 encoding.' });
      }

      const result = await encodeExportFrames({
        format: 'mp4',
        fps,
        frames,
        transparent: false,
      });

      res.setHeader('Content-Type', result.contentType);
      res.setHeader('Content-Disposition', `attachment; filename="${result.filename}"`);
      res.send(result.buffer);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'MP4 encoding failed.';
      res.status(500).json({ error: message });
    }
  });

  const httpServer = http.createServer(app);

  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: false,
        ws: false,
      },
      appType: 'spa',
    });
    app.get('/@vite/client', (req, res, next) => {
      const origWrite = res.write.bind(res);
      const origEnd = res.end.bind(res);
      const chunks: Buffer[] = [];
      res.write = ((chunk: unknown) => {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
        return true;
      }) as typeof res.write;
      res.end = ((chunk?: unknown) => {
        if (chunk) {
          chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
        }
        res.write = origWrite;
        res.end = origEnd;
        if (res.statusCode === 304 || chunks.length === 0) {
          return origEnd();
        }
        const body = Buffer.concat(chunks)
          .toString('utf-8')
          .replace(
            'transport.connect(createHMRHandler(handleMessage));',
            '/* HMR WebSocket disabled */'
          );
        res.removeHeader('Content-Length');
        res.setHeader('Content-Type', 'application/javascript');
        return origEnd(body);
      }) as typeof res.end;
      next();
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`LayerMotion Studio server listening on http://localhost:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
