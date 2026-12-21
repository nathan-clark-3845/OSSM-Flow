import test from 'node:test';
import assert from 'node:assert/strict';
import { intensityTimeline, intensityAt, intensityPeaks, intensityColor } from '../intensity.mjs';

const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} ≠ ${expected}`);
const cycle = (period = 1000, amplitude = 100, offset = 0) => Array.from({ length: 9 }, (_, i) => ({
  at: i * period / 2, pos: offset + (i % 2 ? amplitude : 0),
}));

test('one full out-and-back stroke per second reaches the fixed red threshold', () => {
  const timeline = intensityTimeline(cycle(), 4000);
  for (const at of [500, 750, 1000, 1575, 3500]) near(intensityAt(timeline, at), 1);
  near(intensityAt(intensityTimeline(cycle(500), 2000), 1000), 2);
  assert.equal(intensityColor(2), intensityColor(1));
});

test('slower strokes and smaller source-script strokes produce proportionally lower intensity', () => {
  near(intensityAt(intensityTimeline(cycle(2000), 8000), 2000), 0.5);
  near(intensityAt(intensityTimeline(cycle(1000, 50), 4000), 2000), 0.5);
  near(intensityAt(intensityTimeline(cycle(1000, 60, 20), 4000), 2000), 0.6);
});

test('position offset and direction do not change travelled distance', () => {
  const actions = cycle(1000, 40, 20);
  const timeline = intensityTimeline(actions, 5000);
  const reversed = intensityTimeline(actions.map(action => ({ ...action, pos: 100 - action.pos })), 5000);
  const shifted = intensityTimeline(cycle(1000, 40, 50), 5000);
  for (let at = 0; at <= 5000; at += 125) {
    near(intensityAt(timeline, at), intensityAt(reversed, at));
    near(intensityAt(timeline, at), intensityAt(shifted, at));
  }
});

test('still sections, delayed starts and holds after the last action are blue', () => {
  const timeline = intensityTimeline([{ at: 2000, pos: 10 }, { at: 3000, pos: 90 }], 6000);
  near(intensityAt(timeline, 0), 0);
  near(intensityAt(timeline, 1500), 0);
  near(intensityAt(timeline, 2500), 0.4);
  near(intensityAt(timeline, 3500), 0);
  near(intensityAt(timeline, 6000), 0);
  near(intensityAt(intensityTimeline([{ at: 0, pos: 80 }], 6000), 3000), 0);
});

test('one-second integration includes partial segments and pads video edges with stillness', () => {
  const timeline = intensityTimeline([{ at: 0, pos: 0 }, { at: 2000, pos: 100 }], 2000);
  near(intensityAt(timeline, 0), 0.125);
  near(intensityAt(timeline, 250), 0.1875);
  near(intensityAt(timeline, 1000), 0.25);
  near(intensityAt(timeline, 2000), 0.125);
  // Script movements after the video ends do not count.
  const clipped = intensityTimeline([{ at: 0, pos: 0 }, { at: 1000, pos: 0 }, { at: 1500, pos: 100 }], 1000);
  near(Math.max(...clipped.values), 0);
});

test('adding collinear keyframes or a longer video never renormalizes intensity', () => {
  const sparse = cycle();
  const dense = sparse.flatMap((action, i) => i === sparse.length - 1 ? [action] : [action, {
    at: action.at + 250, pos: (action.pos + sparse[i + 1].pos) / 2,
  }]);
  const short = intensityTimeline(sparse, 4000), long = intensityTimeline(dense, 600000);
  for (let at = 0; at <= 4000; at += 75) near(intensityAt(short, at), intensityAt(long, at));
});

test('long-video pixel aggregation retains brief peaks at every display width', () => {
  const timeline = intensityTimeline([{ at: 0, pos: 0 }, { at: 250123, pos: 0 },
    { at: 250623, pos: 100 }, { at: 251123, pos: 0 }], 3600000);
  for (const width of [1, 20, 700, 2048]) near(Math.max(...intensityPeaks(timeline, width)), 1);
});

test('fixed palette progresses blue, green, yellow, red and clamps above red', () => {
  assert.equal(intensityColor(0), 'rgb(65, 139, 245)');
  assert.equal(intensityColor(1 / 3), 'rgb(64, 197, 130)');
  assert.equal(intensityColor(2 / 3), 'rgb(246, 208, 69)');
  assert.equal(intensityColor(1), 'rgb(240, 72, 67)');
  assert.equal(intensityColor(100), intensityColor(1));
  assert.equal(intensityColor(-1), intensityColor(0));
});

test('no script or invalid duration has no heatmap', () => {
  for (const actions of [null, []]) assert.equal(intensityTimeline(actions, 1000), null);
  for (const duration of [0, -1, NaN, Infinity]) assert.equal(intensityTimeline(cycle(), duration), null);
  assert.deepEqual(intensityPeaks(null, 100), []);
});
