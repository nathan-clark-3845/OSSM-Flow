import test from 'node:test';
import assert from 'node:assert/strict';
import { CurrentHistory, CurrentHistoryBuffer } from '../current-history.mjs';
import { CurrentPanel } from '../current-panel.mjs';
import { ResistanceDetector } from '../resistance-detector.mjs';
import { MotionHistory } from '../motion-comparison.mjs';

globalThis.CustomEvent ??= class extends Event { constructor(type, options) { super(type); this.detail = options.detail; } };
function setup() {
  const history = Object.assign(Object.create(CurrentHistory.prototype), {
    detector: new ResistanceDetector(), capturing: true, motion: new MotionHistory(),
    buffer: new CurrentHistoryBuffer(), draw() {},
  });
  const elements = new Map(), link = new EventTarget(); link.connected = true;
  link.send = async () => true;
  let now = 0;
  const panel = new CurrentPanel({ querySelector(id) { if (!elements.has(id)) elements.set(id, {}); return elements.get(id); } },
    link, () => ({ active: true }), history, { now: () => now, schedule: () => null });
  const emit = (type, detail) => link.dispatchEvent(new CustomEvent(type, { detail }));
  emit('connected', { currentMonitor: 1 });
  const sample = (ms, ema = 1800, extra = {}) => {
    now = ms; emit('current', { action: 'current', ms, adc: Math.round(ema), ema, pos: ms / 100, moving: true, valid: true, ...extra });
  };
  const command = action => emit('commands-sent', { commands: [{ action }], sentAt: now });
  return { history, panel, sample, command, emit };
}

test('panel uses the direct detector for adaptive decisions and graph thresholds', () => {
  const m = setup();
  for (let ms = 0; ms <= 1200; ms += 40) m.sample(ms);
  assert.equal(m.history.detector.status(1200).detected, false);
  m.sample(1240, 2000); m.sample(1280, 2000);
  assert.equal(m.history.detector.status(1280).detected, true);
  assert.ok(m.history.buffer.frame(1280).thresholdSegments.length);
  assert.equal(m.panel.readings.count, 33);
  assert.equal(m.history.buffer.samples.at(-1).at, 1280 - 150);
  assert.equal(m.history.detector.duration, 1200);
});

test('Stop clears YES and pauses learning; resume preserves the average; home and reconnect reset it', () => {
  const m = setup();
  for (let ms = 0; ms <= 1200; ms += 40) m.sample(ms);
  m.sample(1240, 2000); m.sample(1280, 2000);
  const learned = m.history.detector.duration, average = m.history.detector.thresholds().averageAdc;
  m.command('stop');
  assert.equal(m.history.detector.status(1280).detected, null);
  for (let ms = 1320; ms <= 2400; ms += 40) m.sample(ms, 2500);
  assert.equal(m.history.detector.duration, learned);
  assert.equal(m.history.detector.thresholds().averageAdc, average);
  m.command('startStreaming'); m.sample(2440, 2000); m.sample(2480, 2000);
  assert.equal(m.history.detector.status(2480).detected, true);
  m.command('home');
  assert.equal(m.history.detector.duration, 0);
  for (let ms = 2520; ms <= 3720; ms += 40) m.sample(ms);
  assert.ok(m.history.detector.thresholds().ready);
  m.emit('disconnected');
  assert.equal(m.history.detector.duration, 0);
  assert.equal(m.panel.enabled, false);
});

test('invalid homing data clears learning even when stopped, and the graph keeps its fixed alignment', () => {
  const m = setup();
  for (let ms = 0; ms <= 1200; ms += 40) m.sample(ms);
  m.command('stop'); m.sample(1240, 1800, { valid: false, pos: null });
  assert.equal(m.history.detector.duration, 0);
  m.command('startStreaming');
  for (let ms = 1280; ms <= 2480; ms += 40) m.sample(ms);
  assert.ok(m.history.detector.thresholds().ready);
  assert.equal(m.history.buffer.samples.at(-1).at, 2480 - 150);
  assert.equal('setDelay' in m.history, false);

});

test('fullscreen keeps updating the indicator when its debug canvas has zero size', () => {
  const state = {}, detail = {}, indicator = { dataset: {}, querySelector: name => name.endsWith('-state') ? state : detail };
  const history = Object.assign(Object.create(CurrentHistory.prototype), {
    detector: new ResistanceDetector(), buffer: new CurrentHistoryBuffer(),
    root: { dataset: {} }, value: {}, thresholdValue: {}, indicator,
    canvas: { getBoundingClientRect: () => ({ width: 0, height: 0 }) },
    status: { sample: { ema: 2000, receivedAt: 0 } },
  });
  for (let ms = 0; ms <= 1200; ms += 40) history.detector.consume({ valid: true, ms, ema: 1800, pos: ms / 100, moving: true }, ms);
  history.detector.consume({ valid: true, ms: 1240, ema: 2000, pos: 12.4, moving: true }, 1240);
  history.detector.consume({ valid: true, ms: 1280, ema: 2000, pos: 12.8, moving: true }, 1280);
  history.status.sample.receivedAt = 1280; history.draw(1280);
  assert.equal(state.textContent, 'YES');
  assert.equal(indicator.dataset.state, 'yes');
  history.draw(2000);
  assert.equal(state.textContent, '—');
  assert.equal(indicator.dataset.state, 'unknown');
});
