// Regression checks for the toggle text-editor store helpers.
// Run directly (no test runner in this package):  node scripts/check-text-editor.mjs
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import assert from 'node:assert/strict';

const require = createRequire(import.meta.url);
const ts = require('typescript');
const root = join(dirname(fileURLToPath(import.meta.url)), '..');

function loadTs(relPath, customRequire) {
  const source = readFileSync(join(root, relPath), 'utf8');
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const mod = { exports: {} };
  new Function('module', 'exports', 'require', outputText)(mod, mod.exports, customRequire ?? require);
  return mod.exports;
}

const createStore = loadTs('stores/create-store.ts');
const storeRequire = (id) => (id === './create-store' ? createStore : require(id));
const {
  editorStore,
  hasTranslatedImages,
  withGlobalFontFamily,
  defaultsForRegion,
  resetPatchFor,
} = loadTs('stores/editor-store.ts', storeRequire);

// --- availability: editor button/panel only once a translated image exists
assert.equal(hasTranslatedImages([]), false);
assert.equal(hasTranslatedImages([{ translatedUrl: undefined }]), false);
assert.equal(hasTranslatedImages([{ translatedUrl: 'blob:x' }]), true);

// --- global font family: stamps every region, preserves the rest
const regions = [
  { id: 'a', text: 'one', x: 1, y: 2, width: 10, height: 5, fontSize: 14, fontFamily: 'serif', color: '#111111', offsetX: 3, offsetY: -2 },
  { id: 'b', text: 'two', x: 5, y: 6, width: 10, height: 5, fontSize: 22, offsetX: 0, offsetY: 7 },
];
const stamped = withGlobalFontFamily(regions, 'Georgia');
assert.deepEqual(stamped.map((r) => r.fontFamily), ['Georgia', 'Georgia']);
assert.equal(stamped[0].fontSize, 14);
assert.equal(stamped[1].offsetY, 7);
assert.equal(stamped[0].color, '#111111');
assert.equal(regions[0].fontFamily, 'serif', 'input regions must not be mutated');

// --- defaults snapshot + reset: global family always wins over defaults
const defaults = defaultsForRegion({ ...regions[0], fontWeight: 700, fontStyle: 'italic' });
assert.equal(defaults.offsetX, 3);
const reset = resetPatchFor(defaults, 'Verdana');
assert.equal(reset.fontFamily, 'Verdana');
assert.equal(reset.fontWeight, 700);
assert.equal(reset.fontStyle, 'italic');
assert.equal(resetPatchFor(defaults, '').fontFamily, 'serif');

// --- store: defaults captured on assignment, overwritten on re-translation
editorStore.captureDefaults('cand-1', regions);
assert.equal(editorStore.getDefaults('cand-1', 'a')?.fontSize, 14);
editorStore.captureDefaults('cand-1', [{ ...regions[0], fontSize: 30 }], true);
assert.equal(editorStore.getDefaults('cand-1', 'a')?.fontSize, 30);

// --- wiring: rendering supports weight/style, editor is toggle-synced in KomaRoot
const display = readFileSync(join(root, 'services/translated-display.ts'), 'utf8');
assert.ok(display.includes('"font-weight:"'), 'cssForRegion must emit font-weight');
assert.ok(display.includes('"font-style:"'), 'cssForRegion must emit font-style');
assert.ok(display.includes('MOVE_REGION_EVENT'), 'page overlay must support drag-to-move');
assert.ok(!display.includes('sans-serif"`;'), 'cssFontFamily must not emit a stray trailing quote');

const komaRoot = readFileSync(join(root, 'components/KomaRoot.tsx'), 'utf8');
assert.ok(komaRoot.includes('hasTranslatedImages(candidates)'), 'editor sync must derive from translated availability');
assert.ok(komaRoot.includes('open: !st.open'), 'editor toggle must flip visibility');

const panel = readFileSync(join(root, 'components/ImageSelectionPanel.tsx'), 'utf8');
assert.ok(panel.includes('aria-label="Toggle Text Editor"'), 'left workspace must expose the Text Editor toggle');
assert.ok(panel.includes('p.hasTranslated && ('), 'toggle button must be gated on translated results');

// --- Two-stage acquisition: primary extraction first, screenshot fallback only on failure
const extractor = readFileSync(join(root, 'services/image-extractor.ts'), 'utf8');
assert.ok(extractor.includes('fetchViaBackground'), 'primary extraction must use the existing background fetch');
assert.ok(!extractor.includes('canvasToBlob'), 'extraction must not read page canvas pixels');
assert.ok(extractor.includes('captureVisibleRegion'), 'screenshot fallback must go through captureVisibleTab');
assert.ok(extractor.includes('CAPTURE_VISIBILITY_EVENT'), 'Koma UI must hide itself during capture');
assert.ok(extractor.includes('validateExtractedBlob'), 'primary results must be decode-validated');
assert.ok(
  extractor.indexOf('fetchViaBackground(url)') < extractor.indexOf('screenshotWithScroll(candidate, signal)'),
  'primary extraction must be attempted before screenshot fallback',
);
assert.ok(extractor.includes("method: 'primary'") && extractor.includes("method: 'screenshot'"), 'acquisition method must be recorded per stage');

const background = readFileSync(join(root, 'entrypoints/background.ts'), 'utf8');
assert.ok(background.includes('koma:fetch-image'), 'background must keep the primary fetch handler');
assert.ok(background.includes('captureVisibleTab'), 'background must capture via captureVisibleTab');

// --- Manual screenshot recovery exists and reuses the stitcher
const manual = readFileSync(join(root, 'components/ManualCapture.tsx'), 'utf8');
assert.ok(manual.includes('stitchScreenshotSlices'), 'manual recovery must stitch via the shared stitcher');
assert.ok(manual.includes('captureVisibleRegion'), 'manual recovery must capture via captureVisibleTab');
assert.ok(manual.includes('resolveCandidateElementForCapture'), 'manual recovery must re-identify the element by identity');

// --- Replacement layer: layout-preserving hide, original never source-swapped
assert.ok(display.includes('data-koma-replacement'), 'cleaned image must render in a replacement layer');
assert.ok(display.includes('visibility = "hidden"'), 'original hides via visibility (layout preserved)');
assert.ok(!display.includes('img.src = translatedUrl'), 'original img src must not be swapped');
assert.ok(display.includes('resizedWidth'), 'layout must honor user-resized region boxes');

// --- mouse resizing replaces numeric width/height entry; typography stays
const editor = readFileSync(join(root, 'components/TextEditor.tsx'), 'utf8');
assert.ok(!editor.includes('Text region width'), 'width number input must be removed');
assert.ok(!editor.includes('Text region height'), 'height number input must be removed');
assert.ok(editor.includes('aria-label="Bold"') && editor.includes('aria-label="Italic"'), 'bold/italic controls stay');
assert.ok(editor.includes('aria-label="Font family (global)"'), 'font family control stays');
assert.ok(editor.includes('aria-label="Text alignment"'), 'alignment control stays');
assert.ok(editor.includes('Decrease font size'), 'font size controls stay');

console.log('text-editor store + wiring regression checks: PASS');
