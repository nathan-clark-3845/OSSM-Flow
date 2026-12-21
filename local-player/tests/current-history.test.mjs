import test from 'node:test';
import assert from 'node:assert/strict';
import { CurrentHistoryBuffer } from '../current-history.mjs';

const sample = (at, ema = 512, valid = true) => ({ receivedAt: at, ema, valid });

test('new readings enter at the right, move left with time, and disappear at the left edge', () => {
  const history = new CurrentHistoryBuffer();
  history.add(sample(1000));
  assert.equal(history.frame(1000).segments[0][0].x, 1);
  assert.equal(history.frame(16000).segments[0][0].x, 0.5);
  assert.equal(history.frame(30999).segments[0][0].x > 0, true);
  assert.deepEqual(history.frame(31000).segments, []);
  assert.equal(history.samples.length, 0);
});

test('history connects consecutive readings but leaves missing and invalid observations blank', () => {
  const history = new CurrentHistoryBuffer();
  for (const at of [0, 500, 1000, 3000, 3500]) history.add(sample(at));
  history.add(sample(4000, 0, false));
  history.add(sample(4500));
  assert.deepEqual(history.frame(4500).segments.map(segment => segment.length), [3, 2, 1]);
  // Expiry still progresses when playback or the radio is paused.
  assert.deepEqual(history.frame(35000).segments, []);
});

test('setting or changing an idle reference starts a fresh trace in consistent units', () => {
  const history = new CurrentHistoryBuffer();
  history.add(sample(0, 512));
  assert.equal(history.frame(0).segments[0][0].value, 12.5);
  history.add(sample(500, 512), 512);
  assert.equal(history.samples.length, 1);
  history.add(sample(1000, 612), 512);
  const frame = history.frame(1000);
  assert.equal(frame.segments[0][1].value, 100 * 100 / 4096);
  assert.equal(frame.low, -frame.high);
  history.add(sample(1500, 512), null);
  assert.equal(history.samples.length, 1);
  assert.equal(history.frame(1500).segments[0][0].value, 12.5);
});

test('trace storage stays bounded and Clear removes old values and reference', () => {
  const history = new CurrentHistoryBuffer();
  for (let at = 0; at < 2000; at++) history.add(sample(at), 512);
  assert.equal(history.samples.length, 1024);
  history.clear();
  assert.equal(history.reference, null);
  const frame = history.frame(1000);
  assert.deepEqual(frame.segments, []);
  assert.ok(Number.isFinite(frame.low) && frame.high > frame.low);
});


test('current delay shifts the current trace and threshold together', () => {
  const history = new CurrentHistoryBuffer();
  history.add(sample(1000, 612), 512, { detection: { ready: true, onAdc: 700 } }, 150);
  history.add(sample(1500, 712), 512, null, 150);
  const frame = history.frame(1500);
  assert.equal(frame.segments[0][0].x, 1 - 650 / 30000);
  assert.equal(frame.thresholdSegments[0][0].x, frame.segments[0][0].x);
  assert.equal(frame.thresholdSegments[0][0].value, 188 * 100 / 4096);
  assert.equal(frame.thresholdSegments[0].length, 1);
  assert.equal(frame.segments[0][1].value, 200 * 100 / 4096);
});

test('25 Hz reporting retains all 30 seconds instead of truncating history at the old sample cap', () => {
  const history = new CurrentHistoryBuffer();
  for(let at=0;at<30000;at+=40)history.add(sample(at));
  assert.equal(history.samples.length,750);
  assert.equal(history.frame(29960).segments[0].length,750);
  assert.equal(history.frame(30000).segments[0].length,749);
});
