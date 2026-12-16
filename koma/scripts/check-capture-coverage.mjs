import assert from 'node:assert/strict';
import { firstSliceStartsAtTop, coverageComplete } from '../utils/capture-coverage.ts';
assert.equal(firstSliceStartsAtTop(0), true);
assert.equal(firstSliceStartsAtTop(1), true);
assert.equal(firstSliceStartsAtTop(120), false, 'hidden top edge must not be accepted as row 0');
assert.equal(coverageComplete(8000, 8000), true);
assert.equal(coverageComplete(7999.5, 8000), true);
assert.equal(coverageComplete(5200, 8000), false, 'truncated capture must not count as complete');
console.log('capture coverage checks passed');
