import test from 'node:test';
import assert from 'node:assert/strict';
import { CurrentPanel } from '../current-panel.mjs';

globalThis.CustomEvent ??= class extends Event { constructor(type, options) { super(type); this.detail = options.detail; } };
const flush = () => new Promise(resolve => setImmediate(resolve));
const sample = { action: 'current', ms: 500, adc: 1855, ema: 1868.7, pos: null, moving: false, valid: true };

function setup(send = async () => true) {
  const elements = new Map(), commands = [];
  const root = { querySelector(id) { if (!elements.has(id)) elements.set(id, {}); return elements.get(id); } };
  const link = new EventTarget(); link.connected = true;
  link.send = batch => { commands.push(batch); return send(batch); };
  let now = 0, tick;
  const panel = new CurrentPanel(root, link, () => ({ active: false }), null,
    { now: () => now, schedule: callback => { tick = callback; } });
  const emit = (type, detail) => link.dispatchEvent(new CustomEvent(type, { detail }));
  const advance = time => { now = time; tick(); };
  return { panel, link, commands, emit, advance };
}

test('a silent current subscription is retried and unhomed USB readings reach the panel', async () => {
  const m = setup(); m.emit('connected', { currentMonitor: 1 }); await flush();
  assert.equal(m.panel.state.textContent, 'Waiting for fresh readings…');
  m.advance(2999); assert.equal(m.commands.length, 1);
  m.advance(3000); await flush(); assert.equal(m.commands.length, 2);
  m.emit('current', sample);
  assert.equal(m.panel.readings.count, 1);
  assert.match(m.panel.signal.value, /Raw 1855.*1868.7/);
  assert.match(m.panel.state.textContent, /Home the OSSM/);
  m.advance(4500); assert.equal(m.commands.length, 2);
  m.advance(6000); await flush(); assert.equal(m.commands.length, 3);
  assert.ok(m.commands.every(batch => batch.length === 1 && batch[0].action === 'monitorCurrent' && batch[0].enabled));
});

test('fresh samples and homing reports prevent unnecessary subscription retries', async () => {
  const m = setup(); m.emit('connected', { currentMonitor: 1 }); await flush();
  for (let at = 0; at <= 10000; at += 250) {
    m.emit('current', { ...sample, ms: at, valid: at >= 5000 }); m.advance(at);
  }
  assert.equal(m.commands.length, 1);
  assert.equal(m.panel.readings.count, 41);
});

test('missing samples do not enqueue retries behind an outstanding monitoring write', async () => {
  let finish;
  const m = setup(() => new Promise(resolve => { finish = resolve; }));
  m.emit('connected', { currentMonitor: 1 });
  for (let at = 3000; at <= 30000; at += 250) m.advance(at);
  assert.equal(m.commands.length, 1);
  finish(true); await flush();
  m.advance(30250); assert.equal(m.commands.length, 2);
  finish(true); await flush();
});

test('monitoring off, unsupported firmware, and disconnected links never retry', async () => {
  for (const mode of ['off', 'unsupported', 'disconnected', 'fault']) {
    const m = setup(); m.emit('connected', { currentMonitor: mode === 'unsupported' ? 0 : 1 }); await flush();
    if (mode === 'off') await m.panel.enable(false);
    if (mode === 'disconnected' || mode === 'fault') { m.link.connected = false; m.emit(mode); }
    const count = m.commands.length;
    m.advance(30000); await flush();
    assert.equal(m.commands.length, count, mode);
  }
});

test('cancelled or failed retries remain off until the user explicitly enables monitoring', async () => {
  for (const failure of [false, Error('USB write failed')]) {
    let writes = 0;
    const m = setup(async () => { if (++writes === 1) return true; if (failure instanceof Error) throw failure; return failure; });
    m.emit('connected', { currentMonitor: 1 }); await flush();
    m.advance(3000); await flush();
    assert.equal(m.panel.enabled, false); assert.ok(m.panel.error);
    m.advance(30000); await flush(); assert.equal(m.commands.length, 2);
  }
});

test('a late retry result cannot override monitoring off or a new connection', async () => {
  let finish, writes = 0;
  const m = setup(() => ++writes === 2 ? new Promise(resolve => { finish = resolve; }) : Promise.resolve(true));
  m.emit('connected', { currentMonitor: 1 }); await flush();
  m.advance(3000);
  await m.panel.enable(false); finish(false); await flush();
  assert.equal(m.panel.enabled, false); assert.equal(m.panel.error, null);
  m.emit('disconnected'); m.emit('connected', { currentMonitor: 1 }); await flush();
  assert.equal(m.panel.enabled, true); assert.equal(m.panel.error, null);
});
