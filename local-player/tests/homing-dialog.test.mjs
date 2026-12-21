import test from 'node:test';
import assert from 'node:assert/strict';
import { HomingDialog } from '../homing-dialog.mjs';

const flush = () => new Promise(resolve => setImmediate(resolve));
function deferred() { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; }
class Element extends EventTarget {
  constructor() { super(); this.hidden = false; this.disabled = false; this.value = 0; }
  focus() {}
  removeAttribute(name) { delete this[name]; }
  showModal() { this.open = true; }
  close() { this.open = false; }
}
function setup({ preparation = Promise.resolve() } = {}) {
  const root = new Element(), elements = new Map(), jobs = new Map(), replies = [], phases = [];
  root.querySelector = selector => { if (!elements.has(selector)) elements.set(selector, new Element()); return elements.get(selector); };
  let time = 0, homes = 0, stops = 0, disconnected = 0, completed = 0;
  const dialog = new HomingDialog(root, {
    prepare: () => preparation,
    home() { ++homes; const reply = deferred(); replies.push(reply); return reply.promise; },
    async stop() { ++stops; }, async disconnect() { ++disconnected; },
    completed() { ++completed; }, changed: phase => phases.push(phase),
    now: () => time, schedule(fn) { jobs.set(fn, fn); return fn; }, cancel: id => jobs.delete(id),
  });
  return { dialog, root, jobs, replies, phases, get homes() { return homes; }, get stops() { return stops; },
    get disconnected() { return disconnected; }, get completed() { return completed; },
    tick(ms) { time += ms; for (const fn of jobs.values()) fn(); } };
}

test('connection prompts without motion; Escape cannot dismiss the required step', () => {
  const a = setup(); a.dialog.open();
  assert.equal(a.root.open, true); assert.equal(a.dialog.phase, 'ready'); assert.equal(a.homes, 0);
  const escape = new Event('cancel', { cancelable: true }); a.root.dispatchEvent(escape);
  assert.equal(escape.defaultPrevented, true); assert.equal(a.root.open, true);
  assert.equal(a.dialog.progress.hidden, true);
});

test('progress uses elapsed time and activity until real completion, then Continue unlocks', async () => {
  const a = setup(); a.dialog.open(); const running = a.dialog.start(); await flush();
  await a.dialog.start(); assert.equal(a.homes, 1);
  assert.equal(a.dialog.progress.hidden, false); assert.equal(a.dialog.progress.value, undefined);
  a.tick(2400); assert.equal(a.dialog.elapsed.textContent, '2.4 s elapsed');
  assert.equal(a.completed, 0); assert.equal(a.dialog.startButton.hidden, true);
  a.replies[0].resolve({ success: true }); await running;
  assert.equal(a.completed, 1); assert.equal(a.dialog.progress.value, 1);
  assert.equal(a.root.open, true); assert.equal(a.jobs.size, 0);
  a.dialog.startButton.dispatchEvent(new Event('click'));
  assert.equal(a.root.open, false); assert.equal(a.phases.at(-1), 'closed');
});

test('Stop cancels progress and stale success cannot unlock the player', async () => {
  const a = setup(); a.dialog.open(); const running = a.dialog.start(); await flush();
  a.root.dispatchEvent(new Event('cancel', { cancelable: true })); await flush();
  assert.equal(a.stops, 1); assert.equal(a.dialog.phase, 'failed'); assert.equal(a.root.open, true);
  assert.equal(a.jobs.size, 0);
  a.replies[0].resolve({ success: true }); await running;
  assert.equal(a.completed, 0); assert.equal(a.dialog.phase, 'failed');
});

test('Stop during preparation prevents even issuing the homing command', async () => {
  const preparation = deferred(), a = setup({ preparation: preparation.promise });
  a.dialog.open(); const running = a.dialog.start();
  await a.dialog.stop(); preparation.resolve(); await running;
  assert.equal(a.homes, 0); assert.equal(a.completed, 0); assert.equal(a.root.open, true);
});

test('failure or timeout stays mandatory and supports an explicit retry', async () => {
  const a = setup(); a.dialog.open(); const first = a.dialog.start(); await flush();
  a.replies[0].reject(Error('home reply timed out.')); await first;
  assert.equal(a.dialog.phase, 'failed'); assert.equal(a.root.open, true);
  assert.match(a.dialog.message.textContent, /timed out/);
  const second = a.dialog.start(); await flush(); a.replies[1].resolve({ success: true }); await second;
  assert.equal(a.homes, 2); assert.equal(a.completed, 1); assert.equal(a.dialog.phase, 'complete');
});

test('disconnect and reconnect require a fresh result and ignore old completions', async () => {
  const a = setup(); a.dialog.open(); const first = a.dialog.start(); await flush();
  await a.dialog.disconnect(); assert.equal(a.disconnected, 1); assert.equal(a.root.open, false);
  a.dialog.open(); a.replies[0].resolve({ success: true }); await first;
  assert.equal(a.completed, 0); assert.equal(a.dialog.phase, 'ready'); assert.equal(a.root.open, true);
});
