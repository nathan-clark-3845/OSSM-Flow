import test from 'node:test';
import assert from 'node:assert/strict';
import { optimizeStrokes } from '../stroke-optimizer.mjs';
import { parseFunscript, positionAt } from '../core.mjs';

const points = pairs => pairs.map(([at, pos]) => ({ at, pos }));

test('stroke optimization removes monotonic easing samples and keeps exact turning points', () => {
  const source = points([[0, 0], [100, 10], [200, 40], [500, 100], [800, 50], [1000, 0]]);
  assert.deepEqual(optimizeStrokes(source), points([[0, 0], [500, 100], [1000, 0]]));
});

test('opening holds, endpoint holds and final timing survive optimization', () => {
  const source = points([[0, 50], [10000, 50], [10500, 40], [11000, 30], [12000, 0],
    [13000, 0], [14000, 20], [15000, 50], [16000, 100], [17000, 100], [18000, 50]]);
  const optimized = optimizeStrokes(source);
  assert.deepEqual(optimized, points([[0, 50], [10000, 50], [12000, 0], [13000, 0],
    [16000, 100], [17000, 100], [18000, 50]]));
  for (const [start, end, pos] of [[0, 10000, 50], [12000, 13000, 0], [16000, 17000, 100]]) {
    for (const at of [start, (start + end) / 2, end]) assert.equal(positionAt(optimized, at), pos);
  }
});

test('a sustained hold within a stroke is preserved, even without a reversal', () => {
  const source = points([[0, 0], [100, 20], [500, 20], [600, 40], [900, 100], [1200, 50], [1300, 0]]);
  const optimized = optimizeStrokes(source);
  assert.deepEqual(optimized, points([[0, 0], [100, 20], [500, 20], [900, 100], [1300, 0]]));
  assert.equal(positionAt(optimized, 300), 20);
});

test('one/two-point reversal jitter is removed without shifting the main peak', () => {
  const source = points([[0, 0], [100, 100], [150, 99], [200, 100], [250, 98], [300, 100], [600, 0]]);
  assert.deepEqual(optimizeStrokes(source), points([[0, 0], [100, 100], [600, 0]]));
});

test('already sparse strokes, short scripts and static scripts remain valid', () => {
  for (const source of [points([[0, 0], [500, 100], [1000, 0], [1500, 100], [2000, 0]]),
    points([[0, 50]]), points([[0, 10], [1000, 100]])]) {
    assert.deepEqual(optimizeStrokes(source), source);
  }
  assert.deepEqual(optimizeStrokes(points([[0, 50], [500, 50], [1000, 50]])), points([[0, 50], [1000, 50]]));
  assert.equal(optimizeStrokes(null), null);
});

test('optimized waypoints are source points, preserve sub-ms timestamps and never mutate the source', () => {
  const source = Object.freeze(points([[0, 0], [100.5, 10], [200.5, 40], [500.5, 100], [1000, 0]])
    .map(point => Object.freeze(point)));
  const before = JSON.stringify(source), optimized = optimizeStrokes(source);
  assert.equal(JSON.stringify(source), before);
  assert.deepEqual(optimized, points([[0, 0], [500.5, 100], [1000, 0]]));
  assert.deepEqual(parseFunscript(JSON.stringify({ actions: optimized })), optimized);
  assert.notEqual(optimized[0], source[0]);
});
