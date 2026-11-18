import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ensureWritableFetch,
  isExtensionFetchOverrideError,
  normalizeFetchDescriptor,
} from './browserGuard';

test('ensureWritableFetch converts a getter-only fetch property into a getter+setter so strict assignment succeeds', () => {
  const originalFn = async () => 'original';
  const mockWin: Record<string, unknown> = {};

  Object.defineProperty(mockWin, 'fetch', {
    configurable: true,
    enumerable: true,
    get() {
      return originalFn;
    },
  });

  // Before guard, strict-mode assignment throws TypeError
  assert.throws(() => {
    mockWin.fetch = async () => 'patched';
  }, TypeError);

  const patched = ensureWritableFetch(mockWin);
  assert.equal(patched, true);
  assert.equal(mockWin.fetch, originalFn);

  // After guard, strict-mode assignment succeeds cleanly
  const extensionFn = async () => 'extension-patched';
  assert.doesNotThrow(() => {
    mockWin.fetch = extensionFn;
  });
  assert.equal(mockWin.fetch, extensionFn);
});

test('normalizeFetchDescriptor adds a cooperative setter to getter-only descriptors', () => {
  const target: Record<string, unknown> = {};
  const baseFn = async () => 'base';
  const normalized = normalizeFetchDescriptor({
    configurable: true,
    enumerable: true,
    get() {
      return baseFn;
    },
  });

  Object.defineProperty(target, 'fetch', normalized);
  assert.equal(target.fetch, baseFn);

  const nextFn = async () => 'next';
  assert.doesNotThrow(() => {
    target.fetch = nextFn;
  });
  assert.equal(target.fetch, nextFn);
});

test('isExtensionFetchOverrideError identifies Chrome extension getter-only fetch TypeErrors while ignoring app errors', () => {
  assert.equal(
    isExtensionFetchOverrideError({
      message:
        'Uncaught TypeError: Cannot set property fetch of #<Window> which has only a getter',
      filename: 'chrome-extension://eppiocemhmnlbhjplcgkofciiegomcon/executors/200.js',
    }),
    true
  );

  assert.equal(
    isExtensionFetchOverrideError({
      message: 'ReferenceError: foo is not defined',
      filename: 'http://localhost:3000/src/App.tsx',
    }),
    false
  );
});
