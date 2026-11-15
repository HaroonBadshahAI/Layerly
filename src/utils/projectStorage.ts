import type {
  CompositionConfig,
  ExtractedLayer,
  LayerMaskRegion,
  MotionStyleTheme,
  PersistedLayer,
} from '../types/layers';
import type { CodeOutputFormat } from './imageToCode';

const DB_NAME = 'layermotion-studio-db';
const DB_VERSION = 2;
const STORE_NAME = 'workspaces';
const PROJECTS_STORE = 'projects';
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

export interface SavedProjectEntry {
  id: string;
  name: string;
  updatedAt: number;
  layerCount: number;
  sourceWidth: number;
  sourceHeight: number;
  record: SavedWorkspaceRecord;
}

export interface SavedProjectSummary {
  id: string;
  name: string;
  updatedAt: number;
  layerCount: number;
  sourceWidth: number;
  sourceHeight: number;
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

export function createSavedProjectEntry(params: {
  id: string;
  name: string;
  record: SavedWorkspaceRecord;
}): SavedProjectEntry {
  const cleanName = params.name.trim() || params.record.sourceName || 'Untitled Project';
  return {
    id: params.id,
    name: cleanName,
    updatedAt: params.record.updatedAt,
    layerCount: params.record.layers.length,
    sourceWidth: params.record.sourceWidth,
    sourceHeight: params.record.sourceHeight,
    record: params.record,
  };
}

export function isValidSavedProjectEntry(
  raw: unknown
): raw is SavedProjectEntry {
  if (!raw || typeof raw !== 'object') return false;
  const entry = raw as Partial<SavedProjectEntry>;
  return (
    typeof entry.id === 'string' &&
    entry.id.length > 0 &&
    typeof entry.name === 'string' &&
    typeof entry.updatedAt === 'number' &&
    typeof entry.layerCount === 'number' &&
    typeof entry.sourceWidth === 'number' &&
    typeof entry.sourceHeight === 'number' &&
    isValidSavedWorkspaceRecord(entry.record)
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
      if (!db.objectStoreNames.contains(PROJECTS_STORE)) {
        db.createObjectStore(PROJECTS_STORE, { keyPath: 'id' });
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

export async function saveNamedProjectToIdb(
  entry: SavedProjectEntry
): Promise<void> {
  const db = await openWorkspaceDb();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(PROJECTS_STORE, 'readwrite');
      const store = tx.objectStore(PROJECTS_STORE);
      store.put(entry);
      tx.oncomplete = () => resolve();
      tx.onerror = () =>
        reject(tx.error ?? new Error('Failed to save project snapshot.'));
    });
  } finally {
    db.close();
  }
}

export async function listSavedProjectsFromIdb(): Promise<SavedProjectSummary[]> {
  try {
    const db = await openWorkspaceDb();
    try {
      const entries = await new Promise<unknown[]>((resolve, reject) => {
        const tx = db.transaction(PROJECTS_STORE, 'readonly');
        const store = tx.objectStore(PROJECTS_STORE);
        const req = store.getAll();
        req.onsuccess = () => resolve(Array.isArray(req.result) ? req.result : []);
        req.onerror = () =>
          reject(req.error ?? new Error('Failed to list saved projects.'));
      });
      return entries
        .filter(isValidSavedProjectEntry)
        .map((e) => ({
          id: e.id,
          name: e.name,
          updatedAt: e.updatedAt,
          layerCount: e.layerCount,
          sourceWidth: e.sourceWidth,
          sourceHeight: e.sourceHeight,
        }))
        .sort((a, b) => b.updatedAt - a.updatedAt);
    } finally {
      db.close();
    }
  } catch {
    return [];
  }
}

export async function loadNamedProjectFromIdb(
  id: string
): Promise<SavedProjectEntry | null> {
  try {
    const db = await openWorkspaceDb();
    try {
      const result = await new Promise<unknown>((resolve, reject) => {
        const tx = db.transaction(PROJECTS_STORE, 'readonly');
        const store = tx.objectStore(PROJECTS_STORE);
        const req = store.get(id);
        req.onsuccess = () => resolve(req.result);
        req.onerror = () =>
          reject(req.error ?? new Error('Failed to load project.'));
      });
      return isValidSavedProjectEntry(result) ? result : null;
    } finally {
      db.close();
    }
  } catch {
    return null;
  }
}

export async function deleteNamedProjectFromIdb(id: string): Promise<void> {
  try {
    const db = await openWorkspaceDb();
    try {
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(PROJECTS_STORE, 'readwrite');
        const store = tx.objectStore(PROJECTS_STORE);
        store.delete(id);
        tx.oncomplete = () => resolve();
        tx.onerror = () =>
          reject(tx.error ?? new Error('Failed to delete project.'));
      });
    } finally {
      db.close();
    }
  } catch {
    // ignore storage delete errors
  }
}

