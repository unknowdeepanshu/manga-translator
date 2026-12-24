// Regression checks for the Website/Koma source filter.
// Run directly (no test runner in this package):  node scripts/check-source-filter.mjs
// Transpiles the dependency-free types/image.ts with the local typescript devDep.
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import assert from 'node:assert/strict';

const require = createRequire(import.meta.url);
const ts = require('typescript');
const root = join(dirname(fileURLToPath(import.meta.url)), '..');

function loadTs(relPath) {
  const source = readFileSync(join(root, relPath), 'utf8');
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const mod = { exports: {} };
  new Function('module', 'exports', 'require', outputText)(mod, mod.exports, require);
  return mod.exports;
}

const {
  imageSourceOf, filterBySource, countBySource,
  isTranslatedImage, matchesCollection, filterByCollection, countByCollection,
} = loadTs('types/image.ts');

// --- classification: every web-origin kind is website, screenshot is Koma.
assert.equal(imageSourceOf({ kind: 'img' }), 'website');
assert.equal(imageSourceOf({ kind: 'background' }), 'website');
assert.equal(imageSourceOf({ kind: 'canvas' }), 'website');
assert.equal(imageSourceOf({ kind: 'screenshot' }), 'koma');
// A website image recovered by manual screenshot keeps its website origin.
assert.equal(
  imageSourceOf({ kind: 'img', acquisitionMethod: 'manual-screenshot' }),
  'website',
);

// --- translated membership: only a backend-returned result counts.
assert.equal(isTranslatedImage({ status: 'done', translatedUrl: 'blob:x' }), true);
assert.equal(isTranslatedImage({ status: 'done' }), false);
assert.equal(isTranslatedImage({ status: 'idle', translatedUrl: 'blob:x' }), false);
assert.equal(isTranslatedImage({ status: 'failed', translatedUrl: 'blob:x' }), false);

// --- mixed collection: multiple of each source, both present at once.
// Frozen: filtering/counting must never mutate the underlying collection.
const img = (id, kind, selected = true, extra = {}) =>
  Object.freeze({ id, kind, selected, status: 'idle', ...extra });
const candidates = Object.freeze([
  img('w1', 'img'),
  img('k1', 'screenshot'),
  img('w2', 'background', true, { status: 'done', translatedUrl: 'blob:w2' }),
  img('w3', 'canvas'),
  img('k2', 'screenshot', true, { status: 'done', translatedUrl: 'blob:k2' }),
  img('w4', 'img', true, { acquisitionMethod: 'manual-screenshot' }),
  img('w5', 'img', false),
]);
const snapshot = JSON.stringify(candidates);

// --- counts reflect the actual collection and sum to its size.
assert.deepEqual(countBySource(candidates), { website: 5, koma: 2 });
assert.deepEqual(countBySource([]), { website: 0, koma: 0 });

// --- each filter shows exactly its source, in order, same object refs.
const website = filterBySource(candidates, 'website');
const koma = filterBySource(candidates, 'koma');
assert.deepEqual(website.map((c) => c.id), ['w1', 'w2', 'w3', 'w4', 'w5']);
assert.deepEqual(koma.map((c) => c.id), ['k1', 'k2']);
assert.strictEqual(website[0], candidates[0]);
assert.strictEqual(koma[0], candidates[1]);

// --- partition: disjoint, union is the whole collection, no duplicates.
const union = [...website, ...koma].map((c) => c.id);
assert.equal(new Set(union).size, candidates.length);
assert.deepEqual(new Set(union), new Set(candidates.map((c) => c.id)));
assert.equal(website.length + koma.length, candidates.length);

// --- Translate collection: backend results from BOTH sources, overlapping
// their source tabs (counts sum > total is expected, never a loss).
const translated = filterByCollection(candidates, 'translated');
assert.deepEqual(translated.map((c) => c.id), ['w2', 'k2']);
assert.deepEqual(countByCollection(candidates), { website: 5, koma: 2, translated: 2 });
assert.deepEqual(countByCollection([]), { website: 0, koma: 0, translated: 0 });
assert.ok(translated.every((c) => matchesCollection(c, 'translated')));
assert.ok(!translated.some((c) => c.id === 'w1'));
assert.deepEqual(
  filterByCollection(candidates, 'website').map((c) => c.id),
  website.map((c) => c.id),
);
assert.deepEqual(
  filterByCollection(candidates, 'koma').map((c) => c.id),
  koma.map((c) => c.id),
);

// --- absent source / empty collection stay empty (not an error).
assert.deepEqual(filterBySource([img('k9', 'screenshot')], 'website'), []);
assert.deepEqual(filterBySource([], 'koma'), []);

// --- switching filters repeatedly never loses or modifies images, and
// selection (including hidden images') is preserved across switches.
const before = JSON.stringify(candidates);
for (let round = 0; round < 3; round++) {
  for (const source of ['website', 'koma', 'translated']) {
    const visible = filterByCollection(candidates, source);
    assert.ok(visible.every((c) => matchesCollection(c, source)));
    assert.equal(candidates.length, 7);
  }
}
assert.equal(JSON.stringify(candidates), before);
assert.equal(JSON.stringify(candidates), snapshot);

// --- mixed-source selection: images from both sources can be selected
// together (this is the set the batch Translate workflow processes).
const selected = candidates.filter((c) => c.selected);
assert.deepEqual(countBySource(selected), { website: 4, koma: 2 });
assert.deepEqual(countByCollection(selected), { website: 4, koma: 2, translated: 2 });
assert.ok(filterBySource(selected, 'website').length > 0);
assert.ok(filterBySource(selected, 'koma').length > 0);

// --- wiring regressions (panel/hook/preview use the same helpers):
const panel = readFileSync(join(root, 'components/ImageSelectionPanel.tsx'), 'utf8');
assert.ok(panel.includes('filterByCollection(p.candidates, collectionFilter)'), 'panel filters via helper');
assert.ok(panel.includes('countByCollection(p.candidates)'), 'panel counts via helper');
assert.ok(panel.includes('matchesCollection(c, collectionFilter)'), 'grid renders only the active collection');
assert.ok(
  panel.includes('p.onSelectAll(visibleCandidates.map((c) => c.id))'),
  'Select all must scope to the visible filtered images',
);
// Translate is now a tab, not a standalone action above the grid; the one
// remaining onOpenSettings call is the preserved footer workflow.
assert.ok(!panel.includes('aria-label="Translate selected images"'), 'standalone filter-row Translate button must be gone');
assert.equal((panel.match(/onClick=\{p\.onOpenSettings\}/g) || []).length, 1,
  'footer Translate workflow (settings) must remain');
assert.ok(panel.includes("collectionFilter === 'translated'"), 'Translate tab must exist');
const hook = readFileSync(join(root, 'hooks/useImageSelection.ts'), 'utf8');
assert.ok(hook.includes('ids.forEach((id) => imageStore.patch(id, { selected: true }))'));
assert.ok(hook.includes("imageStore.patch(c.id, { selected: false })"), 'None still deselects all');

const preview = readFileSync(join(root, 'components/ImagePreview.tsx'), 'utf8');
const displayIdx = preview.indexOf('Display');
const actionsIdx = preview.indexOf('Actions');
const editIdx = preview.indexOf('p.onEditRegions(c.id)');
assert.ok(displayIdx > -1 && actionsIdx > displayIdx && editIdx > actionsIdx,
  'menu order must be DISPLAY … ACTIONS … Edit');
assert.equal((preview.match(/p\.onEditRegions\(c\.id\)/g) || []).length, 1,
  'Edit must live only in the menu (no separate thumbnail button)');
assert.ok(!preview.includes('Edit text\n'), 'separate Edit text button must be gone');

console.log('source-filter regression checks: PASS');
