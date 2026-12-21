import test from 'node:test';
import assert from 'node:assert/strict';
import { ResistanceDetector } from '../resistance-detector.mjs';
import { CurrentHistoryBuffer } from '../current-history.mjs';
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-8, `${a} vs ${b}`);
const sample = (t, pp = 45, extra = {}) => ({ action: 'current', ms: t >>> 0, pos: t / 100,
  adc: Math.round(pp * 4096 / 100), ema: pp * 4096 / 100, moving: true, valid: true, ...extra });
const run = (d, from, to, pp = 45, options = {}) => {
  const results = [];
  for (let t = from; t <= to; t += 40) results.push(d.consume(sample(t, typeof pp === 'function' ? pp(t) : pp), 10000 + t, options));
  return results;
};
const warmed = () => { const d = new ResistanceDetector();run(d, 0, 1200);return d; };

test('current threshold is the moving average plus a margin, independently of motion maps', () => {
  const d = warmed(), result = d.latest;
  assert.equal(result.method, 'rolling_current_average');assert.equal(result.detected, false);
  near(result.averageAdc * 100 / 4096, 45);near(result.onAdc * 100 / 4096, 45.675);
  near(result.onPp, 0.675);near(result.offPp, 0.3375);
  const low = new ResistanceDetector();run(low, 0, 1200, 5);near(low.latest.onPp, 0.6);
});

test('ordinary periodic current variation stays NO, with a short initial warm-up', () => {
  const d = new ResistanceDetector(), values = run(d, 0, 10000, t => 45 + 0.2 * Math.sin(t / 100));
  assert.ok(values.every(r => r.detected !== true));
  assert.ok(values.slice(0, 10).every(r => r.detected === null));
  assert.ok(values.some((r, i) => i * 40 < 1000 && r.detected === false));
});

test('two above-threshold current readings switch to YES without a 120 ms motion-type gate', () => {
  const d = warmed(), values = run(d, 1240, 1280, 47);
  assert.deepEqual(values.map(r => r.detected), [false, true]);
  assert.ok(run(d, 1320, 1520, 45.5).every(r => r.detected));
  const released = run(d, 1560, 1760, 45);
  assert.ok(released.slice(0, -1).every(r => r.detected));assert.equal(released.at(-1).detected, false);
});

test('one large ADC reading cannot trigger YES or inflate the average', () => {
  const d = warmed(), before = d.thresholds().averageAdc;
  assert.equal(d.consume(sample(1240, 95), 11240).detected, false);
  near(d.thresholds().averageAdc, before);
  assert.equal(d.consume(sample(1280, 45), 11280).detected, false);
});

test('sustained resistance never raises its own average or threshold, even after a minute', () => {
  const d = warmed(), before = d.thresholds();
  const values = run(d, 1240, 65000, 48);
  assert.ok(values.slice(1).every(r => r.detected));
  near(d.thresholds().averageAdc, before.averageAdc);near(d.latest.onAdc, before.onAdc);
  assert.equal(run(d, 65040, 65400, 45).at(-1).detected, false);
});

test('the time-weighted average rolls over five seconds and storage stays bounded', () => {
  const d = new ResistanceDetector();d.learn(1000, 1000);d.learn(2000, 3000);d.learn(3000, 2000);
  near(d.thresholds().averageAdc, 2400);assert.equal(d.duration, 5000);
  const normal = warmed();run(normal, 1240, 65000, t => 45 + t / 650000);
  assert.ok(normal.samples.length <= 126);assert.equal(normal.duration, 5000);
  assert.ok(normal.thresholds().averageAdc * 100 / 4096 > 45.09);
});

test('holding does not train a moving average or fabricate resistance; pulse changes also count as motion', () => {
  const d = warmed();run(d, 1240, 1600, 48);const before = d.duration;
  assert.equal(d.consume(sample(1640, 48, { pos: 16, moving: false }), 11640).detected, null);
  assert.equal(d.duration, before);
  const moving = d.consume(sample(1680, 48, { pos: 15.5, moving: false }), 11680);
  assert.equal(moving.detected, false);
  assert.equal(d.consume(sample(1720, 48, { pos: 15, moving: false }), 11720).detected, true);
});

test('stale/duplicate telemetry cannot keep YES alive or join evidence across a gap', () => {
  const d = warmed();run(d, 1240, 1600, 48);
  assert.equal(d.consume(sample(1600, 48), 12300).detected, null);
  assert.equal(d.status(12300).detected, null);
  assert.equal(d.consume(sample(1640, 48), 12400).detected, false);
  assert.equal(d.consume(sample(2000, 48), 12500).detected, false);
  assert.equal(d.consume(sample(2040, 48), 12540).detected, true);
});

test('pause preserves average but resets evidence; homing/reset clears all learning; firmware clock rollover works', () => {
  const d = warmed();run(d, 1240, 1600, 48);const average = d.thresholds().averageAdc;
  d.abandon();assert.equal(d.latest.detected, null);near(d.thresholds().averageAdc, average);
  assert.equal(d.consume(sample(1640, 48), 11640).detected, false);
  d.consume(sample(1680, 48, { valid: false }), 11680);assert.equal(d.duration, 0);assert.equal(d.latest.detected, null);
  const wrap = new ResistanceDetector();let result;
  for (let t = 0; t <= 1600; t += 40) result = wrap.consume(sample(0xffffff00 + t, t >= 1240 ? 48 : 45), 10000 + t);
  assert.equal(result.detected, true);
});

test('quick reversals and long strokes use the same direct current detector', () => {
  for (const quick of [false, true]) {
    const detector = new ResistanceDetector(), values = [];
    for (let t = 0; t <= 3000; t += 40) {
      const phase = t % 240, pos = quick ? (phase < 120 ? phase / 10 : (240 - phase) / 10) : t / 100;
      values.push({ t, ...detector.consume(sample(t, t >= 1000 && t < 1800 ? 48 : 45, { pos }), 10000 + t) });
    }
    assert.ok(values.some(r => r.t >= 1040 && r.t <= 1200 && r.detected === true));
    assert.ok(values.some(r => r.t >= 2040 && r.t <= 2400 && r.detected === false));
  }
});

test('top graph plots the actual threshold using the same scale including an idle-reference offset', () => {
  const b = new CurrentHistoryBuffer(), d = warmed(), s = { ...sample(1200), receivedAt: 11200 };
  const analysis = { detection: d.latest };
  b.add(s, 100, analysis, 150);
  const frame = b.frame(11200), threshold = frame.thresholdSegments[0][0];
  near(threshold.value, 45.675 - 100 * 100 / 4096);assert.ok(frame.high >= threshold.value);
  assert.equal(frame.segments[0][0].x, threshold.x);
});
