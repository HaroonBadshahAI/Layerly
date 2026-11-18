import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BLEND_MODE_OPTIONS,
  getBlendModeCanvasOperation,
  getBlendModeCssValue,
  normalizeBlendMode,
} from './blendModes';

test('normalizeBlendMode falls back safely to normal for missing or invalid values', () => {
  assert.equal(normalizeBlendMode(undefined), 'normal');
  assert.equal(normalizeBlendMode(null), 'normal');
  assert.equal(normalizeBlendMode('invalid-mode'), 'normal');
  assert.equal(normalizeBlendMode('multiply'), 'multiply');
  assert.equal(normalizeBlendMode('screen'), 'screen');
  assert.equal(normalizeBlendMode('overlay'), 'overlay');
});

test('getBlendModeCssValue omits normal and preserves active blend modes', () => {
  assert.equal(getBlendModeCssValue(undefined), undefined);
  assert.equal(getBlendModeCssValue('normal'), undefined);
  assert.equal(getBlendModeCssValue('multiply'), 'multiply');
  assert.equal(getBlendModeCssValue('soft-light'), 'soft-light');
});

test('getBlendModeCanvasOperation maps normal to source-over and preserves compositing modes', () => {
  assert.equal(getBlendModeCanvasOperation('normal'), 'source-over');
  assert.equal(getBlendModeCanvasOperation(undefined), 'source-over');
  assert.equal(getBlendModeCanvasOperation('multiply'), 'multiply');
  assert.equal(getBlendModeCanvasOperation('screen'), 'screen');
  assert.equal(getBlendModeCanvasOperation('overlay'), 'overlay');
  assert.ok(BLEND_MODE_OPTIONS.length >= 12);
});
