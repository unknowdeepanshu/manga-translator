// Regression checks for lazy/srcset image-source resolution in the detector.
// Run directly (no test runner in this package):  node scripts/check-image-detection.mjs
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import assert from "node:assert/strict";

const require = createRequire(import.meta.url);
const ts = require("typescript");
const root = join(dirname(fileURLToPath(import.meta.url)), "..");

function loadTs(relPath, customRequire) {
  const source = readFileSync(join(root, relPath), "utf8");
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
  });
  const mod = { exports: {} };
  new Function("module", "exports", "require", outputText)(
    mod,
    mod.exports,
    customRequire ?? require,
  );
  return mod.exports;
}

const scoring = loadTs("utils/image-scoring.ts");
const storeStub = {
  imageStore: {
    add() {},
    pruneDetached() {},
    setPrunePaused() {},
    get() {
      return undefined;
    },
    patch() {},
  },
};
const detectorRequire = (id) => {
  if (id === "~/stores/image-store") return storeStub;
  if (id === "~/utils/image-scoring") return scoring;
  return require(id);
};
const { resolveImgSrc } = loadTs("services/image-detector.ts", detectorRequire);

function fakeImg(props) {
  return {
    currentSrc: "",
    src: "",
    srcset: "",
    naturalWidth: 0,
    naturalHeight: 0,
    clientWidth: 800,
    clientHeight: 1200,
    attrs: {},
    getAttribute(name) {
      return this.attrs[name] ?? null;
    },
    ...props,
  };
}

// Real loaded currentSrc wins over srcset/lazy attrs (dims must match it).
assert.deepEqual(
  resolveImgSrc(
    fakeImg({
      currentSrc: "https://cdn.example/page-1.jpg",
      naturalWidth: 800,
      srcset: "https://cdn.example/page-1-hi.jpg 1600w",
      attrs: { "data-src": "https://cdn.example/lazy.jpg" },
    }),
  ),
  { src: "https://cdn.example/page-1.jpg", placeholder: false },
);

// Data-URI placeholder falls back to data-original.
assert.deepEqual(
  resolveImgSrc(
    fakeImg({
      src: "data:image/gif;base64,R0lGODlhAQABAAAAADs=",
      naturalWidth: 1,
      attrs: { "data-original": "https://cdn.example/real.jpg" },
    }),
  ),
  { src: "https://cdn.example/real.jpg", placeholder: false },
);

// 1x1 placeholder bitmap with a wide display box uses largest srcset width.
assert.deepEqual(
  resolveImgSrc(
    fakeImg({
      currentSrc: "https://cdn.example/tiny.gif",
      naturalWidth: 1,
      srcset:
        "https://cdn.example/s.jpg 400w, https://cdn.example/l.jpg 1200w, https://cdn.example/m.jpg 800w",
    }),
  ),
  { src: "https://cdn.example/l.jpg", placeholder: false },
);

// Empty src picks the densest srcset candidate.
assert.deepEqual(
  resolveImgSrc(
    fakeImg({
      srcset: "https://cdn.example/a.jpg 1x, https://cdn.example/b.jpg 2x",
    }),
  ),
  { src: "https://cdn.example/b.jpg", placeholder: false },
);

// data: entries inside srcset are ignored.
assert.deepEqual(
  resolveImgSrc(
    fakeImg({
      srcset: "data:image/gif;base64,AAA 1x, https://cdn.example/c.jpg 2x",
    }),
  ),
  { src: "https://cdn.example/c.jpg", placeholder: false },
);

// Nothing usable: placeholder flag set so display-box dimensions are used.
assert.deepEqual(resolveImgSrc(fakeImg({ src: "data:,pixel" })), {
  src: "data:,pixel",
  placeholder: true,
});

// Small real images (icons) are not mistaken for placeholders.
assert.deepEqual(
  resolveImgSrc(
    fakeImg({
      currentSrc: "https://cdn.example/icon.png",
      naturalWidth: 1,
      clientWidth: 16,
    }),
  ),
  { src: "https://cdn.example/icon.png", placeholder: false },
);

// // --- Scoring: smaller valid pages admitted, UI chrome still rejected ---
const { scoreImage, MIN_SCORE } = scoring;
assert.ok(
  scoreImage({ width: 250, height: 350, src: "page-3.jpg" }) >= MIN_SCORE,
  "small portrait page admitted",
);
assert.ok(
  scoreImage({ width: 800, height: 1200, src: "page-1.jpg" }) >= MIN_SCORE,
  "typical page admitted",
);
assert.ok(
  scoreImage({ width: 300, height: 3000, src: "strip.jpg" }) >= MIN_SCORE,
  "long manhwa strip admitted",
);
assert.ok(
  scoreImage({ width: 100, height: 100, src: "icon.png" }) < MIN_SCORE,
  "icon rejected",
);
assert.ok(
  scoreImage({ width: 200, height: 200, alt: "user avatar" }) < MIN_SCORE,
  "avatar rejected",
);
assert.ok(
  scoreImage({ width: 728, height: 90, src: "banner.jpg" }) < MIN_SCORE,
  "wide banner rejected",
);
assert.ok(
  scoreImage({ width: 800, height: 450, src: "article-hero.jpg" }) < MIN_SCORE,
  "landscape article image rejected",
);

// --- Capture-session identity: re-created element matches, wrong page never does ---
const extractorRequire = (id) => {
  if (id === "~/stores/image-store") return storeStub;
  if (id === "~/utils/image-scoring") return scoring;
  if (id === "./image-detector")
    return loadTs("services/image-detector.ts", detectorRequire);
  if (id === "./screenshot-capture")
    return loadTs("services/screenshot-capture.ts", extractorRequire);
  if (id === "~/utils/image-validation")
    return loadTs("utils/image-validation.ts", extractorRequire);
  if (id === "~/utils/capture-coverage")
    return loadTs("utils/capture-coverage.ts", extractorRequire);
  return require(id);
};
const { identityMatches } = loadTs("services/image-extractor.ts", extractorRequire);

const expected = {
  kind: "img",
  src: "https://cdn.example/page-7.jpg",
  alt: "",
  naturalWidth: 900,
  naturalHeight: 16000,
  widthCss: 900,
  heightCss: 16000,
};
// Same logical image re-created by a virtualized reader (new node, same identity).
assert.equal(
  identityMatches(expected, { ...expected }),
  true,
  "re-created element with same src+dims matches",
);
// The NEXT page must never match (would stitch unrelated pages together).
assert.equal(
  identityMatches(expected, { ...expected, src: "https://cdn.example/page-8.jpg" }),
  false,
  "next page rejected",
);
// Dimension change (reader re-rendered at a different size) is not a match.
assert.equal(
  identityMatches(expected, { ...expected, heightCss: 8000 }),
  false,
  "dimension-changed element rejected",
);
// Kind mismatch never matches.
assert.equal(
  identityMatches(expected, { ...expected, kind: "background" }),
  false,
  "kind mismatch rejected",
);
// Canvas: bitmap dims are the identity; CSS size may differ.
const canvasId = {
  kind: "canvas",
  src: "",
  alt: "",
  naturalWidth: 900,
  naturalHeight: 1200,
  widthCss: 450,
  heightCss: 600,
};
assert.equal(
  identityMatches(canvasId, { ...canvasId, widthCss: 900, heightCss: 1200 }),
  true,
  "canvas matches on bitmap dims despite CSS scaling",
);
assert.equal(
  identityMatches(canvasId, { ...canvasId, naturalHeight: 999 }),
  false,
  "canvas with different bitmap rejected",
);

console.log("image-detection resolveImgSrc + scoring regression checks: PASS");
