// Known answers from the published standards, for every primitive that src/protocol calls.
import assert from 'node:assert/strict';
import test from 'node:test';
import { VECTORS, runVectors } from '../src/protocol/vectors.ts';

test('every published vector gives the published answer', () => {
  assert.deepEqual(runVectors().filter((r) => !r.ok), []);
  assert.equal(VECTORS.length, 9);
});
