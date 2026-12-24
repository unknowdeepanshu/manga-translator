// Regression checks for the overlay-geometry and streamed-size-limit fixes.
// Run directly (no test runner in this package):  node scripts/check-overlay-and-blob.mjs
// Transpiles the two dependency-free TS utils with the local typescript devDep.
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
  adjustForOverlap, rectsOverlap, resizeRect, MIN_RESIZED_WIDTH, MIN_RESIZED_HEIGHT,
} = loadTs('utils/overlay-geometry.ts');

// --- no overlap: unchanged
assert.deepEqual(adjustForOverlap([], 10, 20, 100, 40), { x: 10, y: 20 });
assert.deepEqual(
  adjustForOverlap([{ x: 0, y: 0, width: 50, height: 50 }], 100, 100, 40, 40),
  { x: 100, y: 100 },
);

// --- edge-touching is not overlap
assert.equal(rectsOverlap({ x: 0, y: 0, width: 10, height: 10 }, { x: 10, y: 0, width: 10, height: 10 }), false);

// --- overlap shifts straight down by collider bottom + 4px gap, x preserved
assert.deepEqual(
  adjustForOverlap([{ x: 0, y: 0, width: 100, height: 50 }], 10, 20, 80, 30),
  { x: 10, y: 54 },
);

// --- cascade: shifted rect lands on a second rect and shifts again
assert.deepEqual(
  adjustForOverlap(
    [
      { x: 0, y: 0, width: 100, height: 50 },
      { x: 0, y: 54, width: 100, height: 40 },
    ],
    10, 20, 80, 30,
  ),
  { x: 10, y: 98 },
);

// --- wiring regression: the old `null as any` measuring element is gone and
// the adjusted coords (x/y) are what cssForRegion receives.
const display = readFileSync(join(root, 'services/translated-display.ts'), 'utf8');
assert.ok(!/adjustForOverlap\(\s*null/.test(display), 'translated-display must not pass a null element to adjustForOverlap');
assert.ok(display.includes('adjustForOverlap(placed, layout.left, layout.top, width, height)'));
assert.ok(display.includes('x,\n      y,') || display.includes('x, y,'));

// --- streamed size limit without Content-Length
const { readBlobLimited } = loadTs('utils/limited-blob.ts');
const fakeRes = (chunks, type = 'image/png') => ({
  headers: { get: (h) => (h === 'content-type' ? type : null) },
  body: {
    getReader: () => {
      let i = 0;
      return {
        read: async () => (i < chunks.length
          ? { done: false, value: chunks[i++] }
          : { done: true, value: undefined }),
        cancel: async () => undefined,
      };
    },
  },
});
const under = await readBlobLimited(fakeRes([new Uint8Array(10), new Uint8Array(5)]), 100);
assert.equal(under.size, 15);
assert.equal(under.type, 'image/png');
await assert.rejects(
  readBlobLimited(fakeRes([new Uint8Array(60), new Uint8Array(60)]), 100),
  /25 MB limit/,
);

// --- 8-handle resize: corners move both edges, sides move only theirs.
const start = { x: 100, y: 50, width: 80, height: 40 };
assert.deepEqual(resizeRect(start, 'se', 20, 10, 20, 16), { x: 100, y: 50, width: 100, height: 50 });
assert.deepEqual(resizeRect(start, 'nw', 20, 10, 20, 16), { x: 120, y: 60, width: 60, height: 30 });
assert.deepEqual(resizeRect(start, 'ne', 20, 10, 20, 16), { x: 100, y: 60, width: 100, height: 30 });
assert.deepEqual(resizeRect(start, 'sw', 20, 10, 20, 16), { x: 120, y: 50, width: 60, height: 50 });
assert.deepEqual(resizeRect(start, 'e', 15, 99, 20, 16), { x: 100, y: 50, width: 95, height: 40 });
assert.deepEqual(resizeRect(start, 'w', 15, 99, 20, 16), { x: 115, y: 50, width: 65, height: 40 });
assert.deepEqual(resizeRect(start, 's', 99, 12, 20, 16), { x: 100, y: 50, width: 80, height: 52 });
assert.deepEqual(resizeRect(start, 'n', 99, 12, 20, 16), { x: 100, y: 62, width: 80, height: 28 });

// --- minima: drags can never cross zero/negative; opposite edge stays put.
assert.deepEqual(
  resizeRect(start, 'se', -1000, -1000, MIN_RESIZED_WIDTH, MIN_RESIZED_HEIGHT),
  { x: 100, y: 50, width: MIN_RESIZED_WIDTH, height: MIN_RESIZED_HEIGHT },
);
assert.deepEqual(
  resizeRect(start, 'nw', 1000, 1000, MIN_RESIZED_WIDTH, MIN_RESIZED_HEIGHT),
  { x: 180 - MIN_RESIZED_WIDTH, y: 90 - MIN_RESIZED_HEIGHT, width: MIN_RESIZED_WIDTH, height: MIN_RESIZED_HEIGHT },
);
assert.deepEqual(
  resizeRect(start, 'w', 1000, 0, MIN_RESIZED_WIDTH, MIN_RESIZED_HEIGHT),
  { x: 180 - MIN_RESIZED_WIDTH, y: 50, width: MIN_RESIZED_WIDTH, height: 40 },
);

// --- wiring: both React surfaces use the shared 8-handle component and the
// editor no longer asks for numeric width/height.
for (const rel of ['components/OverlayViewer.tsx', 'components/ImagePreview.tsx']) {
  const src = readFileSync(join(root, rel), 'utf8');
  assert.ok(src.includes('<ResizeHandles'), `${rel} must render resize handles`);
  assert.ok(src.includes('resizeRect('), `${rel} must resize via resizeRect`);
}
const handles = readFileSync(join(root, 'components/ResizeHandles.tsx'), 'utf8');
for (const dir of ['nw', 'ne', 'se', 'sw', "'n'", "'s'", "'e'", "'w'"]) {
  assert.ok(handles.includes(dir), `ResizeHandles must include ${dir}`);
}

// --- actual website overlay: handles live in renderRegionOverlay's DOM,
// selection sync shows/hides them, drags commit via RESIZE_REGION_EVENT.
const pageDisplay = readFileSync(join(root, 'services/translated-display.ts'), 'utf8');
assert.ok(pageDisplay.includes('RESIZE_REGION_EVENT'), 'page overlay must dispatch resize commits');
assert.ok(pageDisplay.includes('resizeRect('), 'page overlay resize must reuse resizeRect');
assert.ok(pageDisplay.includes('data-koma-resize-handle'), 'page overlay handles must be marked');
assert.ok(pageDisplay.includes('function addResizeHandles'), 'page overlay must build handles on selection');
assert.ok(pageDisplay.includes('function removeResizeHandles'), 'page overlay must hide handles on deselect');
assert.ok(pageDisplay.includes('MIN_RESIZED_WIDTH'), 'page overlay resize must clamp to minima');
for (const dir of ["'nw'", "'ne'", "'se'", "'sw'", "'n'", "'s'", "'e'", "'w'"]) {
  assert.ok(pageDisplay.includes(`direction: ${dir}`), `page overlay must include ${dir} handle`);
}
const root2 = readFileSync(join(root, 'components/KomaRoot.tsx'), 'utf8');
assert.ok(root2.includes('RESIZE_REGION_EVENT'), 'KomaRoot must listen for page resize commits');
assert.ok(root2.includes('handleResizeRegion(detail.candidateId, detail.regionId, detail.width, detail.height, detail.offsetX, detail.offsetY)'),
  'page resize commit must flow into handleResizeRegion/applyRegionEdit');

console.log('overlay-geometry + limited-blob regression checks: PASS');
