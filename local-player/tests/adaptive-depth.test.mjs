import test from 'node:test';
import assert from 'node:assert/strict';
import { recoveryStroke, PlaybackController } from '../core.mjs';
import { AdaptiveDepthControl } from '../adaptive-depth.mjs';
globalThis.CustomEvent ??= class extends Event { constructor(type, options) { super(type);this.detail = options.detail; } };
const flush = () => new Promise(resolve => setImmediate(resolve));
function fixture(capability = 3) {
  const toggle = { checked: false }, label = {};
  const elements = { '#adaptive-depth-enabled':toggle, '#adaptive-depth-state':label,
    '#adaptive-depth-down':{value:'5'}, '#adaptive-depth-up':{value:'8'},
    '#adaptive-depth-down-value':{}, '#adaptive-depth-up-value':{} };
  const root = { querySelector: id => elements[id] };
  const link = new EventTarget(), commands = [];link.connected = true;
  link.send = async (batch, motion) => { commands.push({ batch, motion });return true; };
  const controller = { wanted: true, mode: 'playing', media: { paused: false }, range: { min: 20, max: 80 },
    ready: () => true, pauses: [], async pause(message) { this.pauses.push(message);this.wanted = false;this.mode = 'paused'; } };
  let now = 10000, detection = { detected: false };
  const relay = new AdaptiveDepthControl(root, link, controller, () => detection,
    { now: () => now, schedule: () => 1, cancel: () => {} });
  const emit = (type, detail = {}) => link.dispatchEvent(new CustomEvent(type, { detail }));
  emit('connected', { adaptiveDepth: capability });
  return { relay, toggle, label, link, commands, controller, emit, elements,
    advance: ms => { now += ms; }, detect: value => { detection = { detected: value }; } };
}

test('adaptive depth defaults off and requires firmware capability before any command', async () => {
  for (const capability of [0, 1, 2, null]) {
    const f = fixture(capability);f.toggle.checked = true;await f.relay.pump();
    assert.equal(f.commands.length, 0);assert.equal(f.toggle.disabled, true);
  }
  const f = fixture();await f.relay.pump();assert.equal(f.commands.length, 0);assert.equal(f.toggle.checked, false);
});

test('enabled relay forwards the established YES/NO without remapping positions or stopping playback', async () => {
  const f = fixture();f.toggle.checked = true;f.detect(true);await f.relay.pump();
  assert.deepEqual(f.commands, [{ batch: [{ action: 'setAdaptiveDepth', enabled: true, downMs: 5000, upMs: 8000, detected: true }], motion: true }]);
  assert.equal(f.controller.pauses.length, 0);assert.equal(f.controller.media.paused, false);
  assert.deepEqual(f.controller.range, { min: 20, max: 80 });
  f.detect(false);await f.relay.pump();assert.equal(f.commands.at(-1).batch[0].detected, false);
});

test('unknown sensing sends no false clear, and regular heartbeats are bounded to 5 Hz', async () => {
  const f = fixture();f.toggle.checked = true;f.detect(true);await f.relay.pump();
  await f.relay.pump();f.advance(199);await f.relay.pump();assert.equal(f.commands.length, 1);
  f.advance(1);await f.relay.pump();assert.equal(f.commands.length, 2);
  f.detect(null);await f.relay.pump();assert.deepEqual(f.commands.at(-1).batch[0], { action: 'setAdaptiveDepth', enabled: true, downMs: 5000, upMs: 8000 });
});

test('toggle off requests boundary recovery without stopping or resetting normal settings', async () => {
  const f = fixture();f.toggle.checked = true;f.detect(true);await f.relay.pump();
  f.toggle.checked = false;await f.relay.pump();
  assert.deepEqual(f.commands.at(-1).batch[0], { action: 'setAdaptiveDepth', enabled: false, downMs: 5000, upMs: 8000 });
  assert.equal(f.controller.pauses.length, 0);const n = f.commands.length;f.advance(1000);await f.relay.pump();assert.equal(f.commands.length, n);
});

test('alignment, buffering and paused playback cannot activate reduction', async () => {
  for (const mode of ['aligning', 'starting', 'buffering', 'paused']) {
    const f = fixture();f.toggle.checked = true;f.controller.mode = mode;f.detect(true);await f.relay.pump();
    assert.equal(f.commands.length, 0);
  }
  const f = fixture();f.toggle.checked = true;await f.relay.pump();f.controller.wanted = false;
  await f.relay.pump();assert.equal(f.commands.at(-1).batch[0].enabled, false);
});

test('one outstanding send coalesces changing detection and cannot queue a stale activation after pause', async () => {
  const f = fixture();let release;
  f.link.send = async (batch, motion) => { f.commands.push({ batch, motion });await new Promise(r => { release = r; });return true; };
  f.toggle.checked = true;f.detect(true);const pending = f.relay.pump();
  f.detect(false);await f.relay.pump();f.controller.wanted = false;await f.relay.pump();assert.equal(f.commands.length, 1);
  release();await pending;
  f.link.send = async batch => { f.commands.push({ batch });return true; };await f.relay.pump();
  assert.equal(f.commands.at(-1).batch[0].enabled, false);
});

test('send cancellation retries current state; send failure turns toggle off and invokes existing stop path', async () => {
  const f = fixture();f.toggle.checked = true;f.link.send = async () => false;await f.relay.pump();assert.equal(f.relay.lastKey, null);
  f.link.send = async () => { throw Error('write failed'); };await f.relay.pump();
  assert.equal(f.toggle.checked, false);assert.equal(f.controller.pauses.length, 1);assert.match(f.label.textContent, /write failed/);
});

test('disconnect resets opt-in and stale write failures cannot pause a new connection', async () => {
  const f = fixture();let reject;f.toggle.checked = true;
  f.link.send = () => new Promise((resolve, r) => { reject = r; });const pending = f.relay.pump();
  f.emit('disconnected');f.emit('connected', { adaptiveDepth: 3 });reject(Error('old connection'));await pending;
  assert.equal(f.controller.pauses.length, 0);assert.equal(f.toggle.checked, false);
});

test('only valid fresh controller ranges affect the requested motion overlay', async () => {
  const f = fixture();f.emit('current', { valid: true, adaptiveState: 1, adaptiveMin: 40, adaptiveMax: 90 });await flush();
  assert.deepEqual(f.relay.effectiveRange(), { min: 40, max: 90 });assert.deepEqual(f.controller.range, { min: 20, max: 80 });
  f.emit('current', { valid: true, adaptiveState: 1, adaptiveMin: -5, adaptiveMax: 120 });
  assert.deepEqual(f.relay.effectiveRange(), { min: 40, max: 90 });f.advance(601);
  assert.deepEqual(f.relay.effectiveRange(), f.controller.range);
});


test('dense stroke metadata reaches the true turn, respects holds/reversal/rate and leaves script unchanged', () => {
  const a = [{at:0,pos:0},{at:100,pos:10},{at:200,pos:20},{at:300,pos:100},{at:400,pos:100},{at:500,pos:50},{at:600,pos:0}];
  const before = JSON.stringify(a);
  assert.deepEqual(recoveryStroke(a, 50), {strokeEnd:100,strokeTime:250});
  assert.deepEqual(recoveryStroke(a, 150, 2, true), {strokeEnd:0,strokeTime:75});
  assert.deepEqual(recoveryStroke(a, 300), {strokeEnd:100,strokeTime:100});
  assert.deepEqual(recoveryStroke(a, 450), {strokeEnd:0,strokeTime:150});
  assert.equal(recoveryStroke(a, 600), null);assert.equal(JSON.stringify(a), before);
});

test('adaptive playback attaches recovery metadata without extra targets, stops or depth changes', () => {
  const batches = [], media = { currentTime:0.05, playbackRate:1, paused:false, seeking:false };
  const controller = new PlaybackController({media,link:{connected:true,send:async batch=>{batches.push(batch);}},schedule:()=>1,cancel:()=>{}});
  controller.actions=[{at:0,pos:0},{at:100,pos:10},{at:200,pos:30},{at:300,pos:100},{at:400,pos:0}];
  controller.mode='playing';controller.wanted=true;controller.streamAdvanceMs=controller.timingAdvanceMs=0;
  controller.adaptiveDepthEnabled=true;controller.tick();
  assert.deepEqual(batches, [[{action:'move',position:10,time:50,strokeEnd:100,strokeTime:250}]]);
  assert.equal(media.paused,false);assert.deepEqual(controller.range,{min:0,max:100});
});


test('shorten and recovery sliders update during playback without stopping, moving or changing the normal range', async () => {
  const f=fixture();f.toggle.checked=true;f.detect(true);await f.relay.pump();
  f.elements['#adaptive-depth-down'].value='1.5';f.elements['#adaptive-depth-down'].oninput();await flush();
  f.elements['#adaptive-depth-up'].value='12';f.elements['#adaptive-depth-up'].oninput();await flush();
  assert.equal(f.commands.at(-1).batch[0].downMs,1500);assert.equal(f.commands.at(-1).batch[0].upMs,12000);
  assert.equal(f.elements['#adaptive-depth-down-value'].textContent,'1.5 s');
  assert.equal(f.elements['#adaptive-depth-up-value'].textContent,'12.0 s');
  assert.equal(f.controller.pauses.length,0);assert.deepEqual(f.controller.range,{min:20,max:80});
  const count=f.commands.length;f.elements['#adaptive-depth-down'].value='0';f.elements['#adaptive-depth-down'].oninput();await flush();
  assert.equal(f.commands.length,count);
});


test('controller status names the one-second valid-data window and preserves unknown sensing', async () => {
  const f=fixture();f.toggle.checked=true;
  f.emit('current',{valid:true,adaptiveState:1,adaptiveMin:30,adaptiveMax:70,adaptiveScale:.4,resistanceDuty:.25});
  f.relay.render();assert.match(f.label.textContent,/Shortening.*stroke 40%.*YES 25% \/ 1 s valid/);
  await flush();f.detect(null);await f.relay.pump();assert.equal('detected' in f.commands.at(-1).batch[0],false);
  f.emit('current',{valid:true,adaptiveState:2,adaptiveMin:30,adaptiveMax:70,adaptiveScale:.4,resistanceDuty:.25});
  f.relay.render();assert.match(f.label.textContent,/Holding.*stroke 40%/);
  f.emit('current',{valid:true,adaptiveState:3,adaptiveMin:29,adaptiveMax:71,adaptiveScale:.42,resistanceDuty:.24});
  f.relay.render();assert.match(f.label.textContent,/Growing.*YES 24% \/ 1 s valid/);
});
