import test from 'node:test';
import assert from 'node:assert/strict';
import {
  canRedo,
  canUndo,
  createHistory,
  pushHistory,
  redoHistory,
  replacePresent,
  resetHistory,
  undoHistory,
} from './history';

test('createHistory initializes empty past and future stacks', () => {
  const h = createHistory({ count: 0 });
  assert.deepEqual(h.present, { count: 0 });
  assert.equal(canUndo(h), false);
  assert.equal(canRedo(h), false);
});

test('pushHistory records past states and clears future on new branch', () => {
  let h = createHistory('a');
  h = pushHistory(h, 'b', { now: 1000 });
  h = pushHistory(h, 'c', { now: 2000 });
  assert.equal(h.present, 'c');
  assert.equal(canUndo(h), true);
  assert.equal(canRedo(h), false);

  h = undoHistory(h);
  assert.equal(h.present, 'b');
  assert.equal(canUndo(h), true);
  assert.equal(canRedo(h), true);

  // Branching from undone state clears redo stack
  h = pushHistory(h, 'd', { now: 3000 });
  assert.equal(h.present, 'd');
  assert.equal(canRedo(h), false);
  assert.deepEqual(h.past, ['a', 'b']);
});

test('undoHistory and redoHistory are safe no-ops at boundaries', () => {
  const initial = createHistory(1);
  assert.equal(undoHistory(initial), initial);
  assert.equal(redoHistory(initial), initial);

  const pushed = pushHistory(initial, 2, { now: 1000 });
  const undone = undoHistory(pushed);
  assert.equal(undone.present, 1);
  assert.equal(undoHistory(undone), undone);

  const redone = redoHistory(undone);
  assert.equal(redone.present, 2);
  assert.equal(redoHistory(redone), redone);
});

test('coalesceKey merges rapid slider/typing updates into one undo step', () => {
  let h = createHistory({ tolerance: 24 });
  h = pushHistory(h, { tolerance: 30 }, { coalesceKey: 'tolerance-1', now: 1000 });
  h = pushHistory(h, { tolerance: 42 }, { coalesceKey: 'tolerance-1', now: 1200 });
  h = pushHistory(h, { tolerance: 56 }, { coalesceKey: 'tolerance-1', now: 1450 });

  assert.equal(h.past.length, 1);
  assert.deepEqual(h.present, { tolerance: 56 });

  const undone = undoHistory(h);
  assert.deepEqual(undone.present, { tolerance: 24 });
  assert.deepEqual(redoHistory(undone).present, { tolerance: 56 });

  // Outside window or different key creates a new undo entry
  const next = pushHistory(h, { tolerance: 60 }, { coalesceKey: 'tolerance-1', now: 3000 });
  assert.equal(next.past.length, 2);
});

test('maxEntries trims oldest history items', () => {
  let h = createHistory(0);
  for (let i = 1; i <= 5; i++) {
    h = pushHistory(h, i, { maxEntries: 3, now: i * 1000 });
  }
  assert.deepEqual(h.past, [2, 3, 4]);
  assert.equal(h.present, 5);
});

test('replacePresent updates live state without pushing to past and resetHistory clears stacks', () => {
  let h = createHistory({ x: 10 });
  h = replacePresent(h, { x: 25 });
  assert.deepEqual(h.present, { x: 25 });
  assert.equal(canUndo(h), false);

  h = pushHistory(h, { x: 40 }, { now: 1000 });
  assert.equal(canUndo(h), true);
  h = resetHistory({ x: 0 });
  assert.equal(canUndo(h), false);
  assert.equal(canRedo(h), false);
  assert.deepEqual(h.present, { x: 0 });
});

test('areEqual prevents duplicate no-op snapshots', () => {
  const h = createHistory({ x: 10 });
  const next = pushHistory(h, { x: 10 }, {
    areEqual: (a, b) => a.x === b.x,
    now: 1000,
  });
  assert.equal(next, h);
  assert.equal(canUndo(next), false);
});
