import type {
  CompositionConfig,
  ExtractedLayer,
  LayerMaskRegion,
  MotionStyleTheme,
  PersistedLayer,
} from '../types/layers';
import type { CodeOutputFormat } from './imageToCode';

const DB_NAME = 'layermotion-studio-db';
const DB_VERSION = 1;
const STORE_NAME = 'workspaces';
const ACTIVE_KEY = 'active-workspace';

export interface SavedWorkspaceRecord {
  version: 1;
  updatedAt: number;
  activeSampleId: string;
  sourceName: string;
  sourceWidth: number;
  sourceHeight: number;
  sourceUrl?: string;
  sourceBlob?: Blob;
  layers: PersistedLayer[];
  selectedLayerId: string | null;
  compConfig: CompositionConfig;
  activeSelectionMask: LayerMaskRegion | null;
  codeTheme: MotionStyleTheme;
  codeFormat: CodeOutputFormat;
}

export function stripLayerPreview(
  layer: ExtractedLayer | PersistedLayer
): PersistedLayer {
  if (!('previewDataUrl' in layer)) return layer;
  const { previewDataUrl: _ignored, ...rest } = layer;
  return rest;
}

export function serializeWorkspaceRecord(params: {
  activeSampleId: string;
  sourceName: string;
  sourceWidth: number;
  sourceHeight: number;
  sourceUrl?: string;
  sourceBlob?: Blob;
  layers: Array<ExtractedLayer | PersistedLayer>;
  selectedLayerId: string | null;
  compConfig: CompositionConfig;
  activeSelectionMask: LayerMaskRegion | null;
  codeTheme: MotionStyleTheme;
  codeFormat: CodeOutputFormat;
  updatedAt?: number;
}): SavedWorkspaceRecord {
  return {
    version: 1,
    updatedAt: params.updatedAt ?? Date.now(),
    activeSampleId: params.activeSampleId,
    sourceName: params.sourceName,
    sourceWidth: params.sourceWidth,
    sourceHeight: params.sourceHeight,
    sourceUrl: params.sourceBlob ? undefined : params.sourceUrl,
    sourceBlob: params.sourceBlob,
    layers: params.layers.map(stripLayerPreview),
    selectedLayerId: params.selectedLayerId,
    compConfig: params.compConfig,
    activeSelectionMask: params.activeSelectionMask,
    codeTheme: params.codeTheme,
    codeFormat: params.codeFormat,
  };
}

export function isValidSavedWorkspaceRecord(
  raw: unknown
): raw is SavedWorkspaceRecord {
  if (!raw || typeof raw !== 'object') return false;
  const rec = raw as Partial<SavedWorkspaceRecord>;
  return (
    rec.version === 1 &&
    typeof rec.activeSampleId === 'string' &&
    typeof rec.sourceName === 'string' &&
    typeof rec.sourceWidth === 'number' &&
    typeof rec.sourceHeight === 'number' &&
    Array.isArray(rec.layers) &&
    Boolean(rec.compConfig && typeof rec.compConfig === 'object')
  );
}

function openWorkspaceDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB unavailable.'));
      return;
    }
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME);
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () =>
      reject(request.error ?? new Error('Failed to open workspace database.'));
  });
}

export async function saveWorkspaceToIdb(
  record: SavedWorkspaceRecord
): Promise<void> {
  const db = await openWorkspaceDb();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      store.put(record, ACTIVE_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () =>
        reject(tx.error ?? new Error('Failed to save workspace.'));
    });
  } finally {
    db.close();
  }
}

export async function loadWorkspaceFromIdb(): Promise<SavedWorkspaceRecord | null> {
  try {
    const db = await openWorkspaceDb();
    try {
      const result = await new Promise<unknown>((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readonly');
        const store = tx.objectStore(STORE_NAME);
        const req = store.get(ACTIVE_KEY);
        req.onsuccess = () => resolve(req.result);
        req.onerror = () =>
          reject(req.error ?? new Error('Failed to read workspace.'));
      });
      return isValidSavedWorkspaceRecord(result) ? result : null;
    } finally {
      db.close();
    }
  } catch {
    return null;
  }
}

export async function clearWorkspaceFromIdb(): Promise<void> {
  try {
    const db = await openWorkspaceDb();
    try {
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        const store = tx.objectStore(STORE_NAME);
        store.delete(ACTIVE_KEY);
        tx.oncomplete = () => resolve();
        tx.onerror = () =>
          reject(tx.error ?? new Error('Failed to clear workspace.'));
      });
    } finally {
      db.close();
    }
  } catch {
    // ignore storage cleanup errors
  }
}
