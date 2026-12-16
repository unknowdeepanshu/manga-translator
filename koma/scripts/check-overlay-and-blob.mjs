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

const { adjustForOverlap, rectsOverlap } = loadTs('utils/overlay-geometry.ts');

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

console.log('overlay-geometry + limited-blob regression checks: PASS');
