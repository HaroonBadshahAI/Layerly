import 'dotenv/config';
import { execFile } from 'child_process';
import express from 'express';
import fs from 'fs/promises';
import http from 'http';
import os from 'os';
import path from 'path';
import { promisify } from 'util';
import { createServer as createViteServer } from 'vite';
import { GoogleGenAI, Type } from '@google/genai';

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
  const cleaned = raw.replace(/^```json\s*/i, '').replace(/```\s*$/i, '').trim();
  return JSON.parse(cleaned) as T;
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '100mb' }));

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, aiConfigured: Boolean(process.env.GEMINI_API_KEY) });
  });

  // 1. AI Auto-Scan: Detects UI elements, geometric shapes, and objects with normalized [0..1000] boxes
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

      const prompt = `You are a precision motion-graphics layer separation engine for Remotion.
Analyze the provided image and segment it into clean, individual animatable layers.
${focusInstruction}

Rules:
- Return coordinates in normalized 0..1000 image space: ymin, xmin, ymax, xmax.
- Keep bounding boxes tight around each element without clipping edges.
- Order layers from back-to-front using zIndex (1 = furthest back layer, higher = foreground overlays/buttons).
- Suggest an appropriate Remotion entrance preset for each layer: one of "pop-spring", "slide-up", "slide-left", "fly-diagonal", "scale-fade", "float-idle".
- Set punchInteriorHoles=true for objects/icons with white background gaps inside them (like text, icons, or vehicles with open spaces), and preserveEnclosedChildren=true for filled UI containers like buttons or cards that contain text/icons inside them.`;

      const response = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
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
      const message = error instanceof Error ? error.message : 'Failed to scan layers with AI.';
      res.status(500).json({ error: message });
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

      const prompt = `The user clicked on the image at normalized coordinates (x=${Math.round(
        xNorm
      )}, y=${Math.round(yNorm)}) where the image spans 0..1000 on both axes.
Identify the exact single UI element, geometric shape, or object directly under that clicked coordinate.
If the user clicked on a button or badge inside a card, select ONLY that button or badge, not the entire outer card.
If the user clicked on a human, airplane, icon, or standalone shape, return its tight bounding box [ymin, xmin, ymax, xmax] in 0..1000 coordinates, a concise human-readable name, category, shape geometry, and cleanup hints.`;

      const response = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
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
      const message = error instanceof Error ? error.message : 'Smart selection AI call failed.';
      res.status(500).json({ error: message });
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

      const response = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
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
      const message = error instanceof Error ? error.message : 'Layer refinement failed.';
      res.status(500).json({ error: message });
    }
  });

  // 4. MP4 Video Export: Encodes rendered animation frames to H.264 MP4 via ffmpeg
  app.post('/api/export/mp4', async (req, res) => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'layermotion-mp4-'));
    try {
      const { fps = 30, frames } = req.body as {
        fps?: number;
        frames?: string[];
      };

      if (!Array.isArray(frames) || frames.length === 0) {
        return res.status(400).json({ error: 'No frames supplied for MP4 encoding.' });
      }

      const safeFps = Math.max(12, Math.min(60, Math.round(Number(fps) || 30)));

      await Promise.all(
        frames.map(async (frameDataUrl, idx) => {
          const base64 = frameDataUrl.replace(/^data:image\/\w+;base64,/, '');
          const filePath = path.join(tmpDir, `frame_${String(idx).padStart(4, '0')}.jpg`);
          await fs.writeFile(filePath, Buffer.from(base64, 'base64'));
        })
      );

      const outMp4 = path.join(tmpDir, 'animation.mp4');
      await execFileAsync('ffmpeg', [
        '-y',
        '-framerate',
        String(safeFps),
        '-i',
        path.join(tmpDir, 'frame_%04d.jpg'),
        '-c:v',
        'libx264',
        '-pix_fmt',
        'yuv420p',
        '-movflags',
        '+faststart',
        '-crf',
        '18',
        outMp4,
      ]);

      const mp4Buffer = await fs.readFile(outMp4);
      res.setHeader('Content-Type', 'video/mp4');
      res.setHeader('Content-Disposition', 'attachment; filename="layer-motion-animation.mp4"');
      res.send(mp4Buffer);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'MP4 encoding failed.';
      res.status(500).json({ error: message });
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    }
  });

  const httpServer = http.createServer(app);

  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: process.env.DISABLE_HMR === 'true' ? false : { server: httpServer },
      },
      appType: 'spa',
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
