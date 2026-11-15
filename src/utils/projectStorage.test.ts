import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createSavedProjectEntry,
  isValidSavedProjectEntry,
  isValidSavedWorkspaceRecord,
  serializeWorkspaceRecord,
  stripLayerPreview,
} from './projectStorage';
import type { CompositionConfig, ExtractedLayer } from '../types/layers';

const sampleCompConfig: CompositionConfig = {
  width: 1280,
  height: 720,
  fps: 30,
  durationInFrames: 150,
  backgroundType: 'dark',
  customBgColor: '#0B1020',
  staggerFrames: 6,
};

const sampleLayer: ExtractedLayer = {
  id: 'layer-1',
  name: 'Hero Badge',
  category: 'ui-element',
  shape: 'pill',
  bbox: { x: 100, y: 120, width: 180, height: 64 },
  zIndex: 1,
  visible: true,
  locked: true,
  confidence: 0.94,
  sourceMethod: 'smart-brush',
  previewDataUrl: 'blob:http://localhost:3000/fake-preview-url',
  cleanup: {
    tolerance: 36,
    edgeFeather: 2,
    punchInteriorHoles: false,
    preserveEnclosedChildren: true,
    defringe: true,
    maskExpand: -1,
  },
  motion: {
    preset: 'pop-spring',
    startFrame: 0,
    durationFrames: 30,
    damping: 14,
    stiffness: 135,
  },
};

test('stripLayerPreview strips transient previewDataUrl while keeping persisted layer state', () => {
  const persisted = stripLayerPreview(sampleLayer);
  assert.equal('previewDataUrl' in persisted, false);
  assert.equal(persisted.id, 'layer-1');
  assert.equal(persisted.locked, true);
  assert.equal(persisted.cleanup.maskExpand, -1);
  assert.equal(persisted.cleanup.edgeFeather, 2);
});

test('serializeWorkspaceRecord produces valid v1 payload without previewDataUrl and drops sourceUrl when sourceBlob exists', () => {
  const fakeBlob = new Blob(['png-bytes'], { type: 'image/png' });

  const withBlob = serializeWorkspaceRecord({
    activeSampleId: 'upload',
    sourceName: 'custom-ui.png',
    sourceWidth: 1280,
    sourceHeight: 720,
    sourceUrl: 'blob:http://localhost:3000/ephemeral',
    sourceBlob: fakeBlob,
    layers: [sampleLayer],
    selectedLayerId: 'layer-1',
    compConfig: sampleCompConfig,
    activeSelectionMask: null,
    codeTheme: 'clean-ui',
    codeFormat: 'remotion-tsx',
    updatedAt: 1700000000000,
  });

  assert.equal(withBlob.version, 1);
  assert.equal(withBlob.sourceUrl, undefined);
  assert.equal(withBlob.sourceBlob, fakeBlob);
  assert.equal(withBlob.layers.length, 1);
  assert.equal('previewDataUrl' in withBlob.layers[0], false);
  assert.equal(isValidSavedWorkspaceRecord(withBlob), true);

  const withSampleUrl = serializeWorkspaceRecord({
    activeSampleId: 'sample-1',
    sourceName: 'Demo',
    sourceWidth: 1280,
    sourceHeight: 720,
    sourceUrl: '/assets/sample.png',
    layers: [sampleLayer],
    selectedLayerId: null,
    compConfig: sampleCompConfig,
    activeSelectionMask: null,
    codeTheme: 'swiss-motion',
    codeFormat: 'react-tailwind',
  });

  assert.equal(withSampleUrl.sourceUrl, '/assets/sample.png');
  assert.equal(withSampleUrl.sourceBlob, undefined);
  assert.equal(isValidSavedWorkspaceRecord(withSampleUrl), true);
});

test('isValidSavedWorkspaceRecord rejects malformed or wrong-version payloads', () => {
  assert.equal(isValidSavedWorkspaceRecord(null), false);
  assert.equal(isValidSavedWorkspaceRecord({}), false);
  assert.equal(
    isValidSavedWorkspaceRecord({
      version: 2,
      activeSampleId: 'x',
      sourceName: 'y',
      sourceWidth: 10,
      sourceHeight: 10,
      layers: [],
      compConfig: sampleCompConfig,
    }),
    false
  );
  assert.equal(
    isValidSavedWorkspaceRecord({
      version: 1,
      activeSampleId: 'x',
      sourceName: 'y',
      sourceWidth: '10',
      sourceHeight: 10,
      layers: [],
      compConfig: sampleCompConfig,
    }),
    false
  );
});

test('createSavedProjectEntry builds validated SavedProjectEntry snapshots and rejects malformed entries', () => {
  const rec = serializeWorkspaceRecord({
    activeSampleId: 'sample-1',
    sourceName: 'Demo Scene',
    sourceWidth: 1280,
    sourceHeight: 720,
    sourceUrl: '/assets/sample.png',
    layers: [sampleLayer],
    selectedLayerId: 'layer-1',
    compConfig: sampleCompConfig,
    activeSelectionMask: null,
    codeTheme: 'clean-ui',
    codeFormat: 'remotion-tsx',
    updatedAt: 1700000001000,
  });

  const entry = createSavedProjectEntry({
    id: 'proj-1',
    name: '  Demo Snapshot  ',
    record: rec,
  });

  assert.equal(entry.id, 'proj-1');
  assert.equal(entry.name, 'Demo Snapshot');
  assert.equal(entry.layerCount, 1);
  assert.equal(entry.sourceWidth, 1280);
  assert.equal(entry.sourceHeight, 720);
  assert.equal(isValidSavedProjectEntry(entry), true);

  assert.equal(isValidSavedProjectEntry({ ...entry, id: '' }), false);
  assert.equal(isValidSavedProjectEntry({ ...entry, record: { version: 99 } }), false);
});

