import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createDefaultSidebarLayoutState,
  DEFAULT_SIDEBAR_SECTION_ORDER,
  getHiddenSectionIds,
  getVisibleSectionIds,
  isDefaultSidebarLayout,
  moveSectionInOrder,
  normalizeSidebarLayoutState,
  parseStoredSidebarLayout,
  reorderSectionByDrop,
  setAllSectionsMinimized,
  setSectionHidden,
  showAllSections,
  toggleSectionMinimized,
} from './sidebarSections';

test('default sidebar layout exposes all sections in canonical order', () => {
  const state = createDefaultSidebarLayoutState();
  assert.deepEqual(state.order, ['source', 'auto-scan', 'separated-layers']);
  assert.deepEqual(getVisibleSectionIds(state), [
    'source',
    'auto-scan',
    'separated-layers',
  ]);
  assert.deepEqual(getHiddenSectionIds(state), []);
  assert.equal(isDefaultSidebarLayout(state), true);
});

test('normalizeSidebarLayoutState heals partial, duplicate, or invalid persisted values', () => {
  const healed = normalizeSidebarLayoutState({
    order: ['separated-layers', 'invalid-id', 'separated-layers', 'source'],
    minimized: { 'auto-scan': true },
    hidden: { source: 'yes' },
  });

  assert.deepEqual(healed.order, ['separated-layers', 'source', 'auto-scan']);
  assert.equal(healed.minimized['auto-scan'], true);
  assert.equal(healed.minimized.source, false);
  assert.equal(healed.hidden.source, true);
  assert.equal(healed.hidden['auto-scan'], false);

  assert.deepEqual(
    parseStoredSidebarLayout('{not-valid-json').order,
    [...DEFAULT_SIDEBAR_SECTION_ORDER]
  );
});

test('toggleSectionMinimized and setAllSectionsMinimized update individual and batch collapse state', () => {
  let state = createDefaultSidebarLayoutState();
  state = toggleSectionMinimized(state, 'auto-scan');
  assert.equal(state.minimized['auto-scan'], true);
  assert.equal(state.minimized['separated-layers'], false);
  assert.equal(isDefaultSidebarLayout(state), false);

  state = setAllSectionsMinimized(state, true);
  assert.deepEqual(state.minimized, {
    source: true,
    'auto-scan': true,
    'separated-layers': true,
  });

  state = setAllSectionsMinimized(state, false);
  assert.equal(isDefaultSidebarLayout(state), true);
});

test('setSectionHidden and showAllSections track hidden sections cleanly in order', () => {
  let state = createDefaultSidebarLayoutState();
  state = setSectionHidden(state, 'auto-scan', true);
  state = setSectionHidden(state, 'separated-layers', true);

  assert.deepEqual(getVisibleSectionIds(state), ['source']);
  assert.deepEqual(getHiddenSectionIds(state), ['auto-scan', 'separated-layers']);

  state = showAllSections(state);
  assert.deepEqual(getVisibleSectionIds(state), [
    'source',
    'auto-scan',
    'separated-layers',
  ]);
  assert.deepEqual(getHiddenSectionIds(state), []);
});

test('moveSectionInOrder and reorderSectionByDrop arrange sections without dropping items', () => {
  const initial = ['source', 'auto-scan', 'separated-layers'] as const;

  assert.deepEqual(moveSectionInOrder(initial, 'separated-layers', 'up'), [
    'source',
    'separated-layers',
    'auto-scan',
  ]);
  assert.deepEqual(moveSectionInOrder(initial, 'source', 'up'), [
    'source',
    'auto-scan',
    'separated-layers',
  ]);

  // Dragging bottom section above first section
  assert.deepEqual(
    reorderSectionByDrop(initial, 'separated-layers', 'source', 'above'),
    ['separated-layers', 'source', 'auto-scan']
  );

  // Dragging first section below middle section
  assert.deepEqual(
    reorderSectionByDrop(initial, 'source', 'auto-scan', 'below'),
    ['auto-scan', 'source', 'separated-layers']
  );

  // Dropping on self is a no-op
  assert.deepEqual(
    reorderSectionByDrop(initial, 'auto-scan', 'auto-scan', 'above'),
    ['source', 'auto-scan', 'separated-layers']
  );
});
