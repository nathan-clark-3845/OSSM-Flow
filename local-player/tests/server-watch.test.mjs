import test from 'node:test';
import assert from 'node:assert/strict';
import { ServerWatch } from '../server-watch.mjs';
import { PlaybackController } from '../core.mjs';

const flush = () => new Promise(resolve => setImmediate(resolve));
const session = 'a'.repeat(32);
function setup(probe) {
  let ready = 0, closed = 0; const jobs = new Map(); let id = 0;
  const watch = new ServerWatch({ probe, onReady() { ++ready; }, onClosed() { ++closed; },
    schedule(fn, ms) { const key = ++id; jobs.set(key, { fn, ms }); return key; },
    cancel(key) { jobs.delete(key); } });
  const tick = async () => { const [key, job] = jobs.entries().next().value; jobs.delete(key); await job.fn(); };
  return { watch, jobs, tick, get ready() { return ready; }, get closed() { return closed; } };
}

test('one session stays active until the server closes; loss locks once and cancels polling', async () => {
  let online = true;
  const a = setup(async () => { if (!online) throw Error('closed'); return session; });
  a.watch.start(); await flush(); assert.equal(a.ready, 1);
  await a.tick(); assert.equal(a.ready, 1); assert.equal(a.closed, 0);
  online = false; await a.tick();
  assert.equal(a.closed, 1); assert.equal(a.jobs.size, 0); assert.equal(a.watch.active, false);
});

test('a restarted server cannot revive the page from an earlier terminal', async () => {
  let current = session;
  const a = setup(async () => current); a.watch.start(); await flush();
  current = 'b'.repeat(32); await a.tick();
  assert.equal(a.closed, 1); assert.equal(a.jobs.size, 0);
});

test('startup failure and invalid session replies fail closed', async () => {
  for (const probe of [async () => { throw Error('offline'); }, async () => undefined, async () => 'bad']) {
    const a = setup(probe); a.watch.start(); await flush();
    assert.equal(a.ready, 0); assert.equal(a.closed, 1); assert.equal(a.jobs.size, 0);
  }
});

test('stopping during an outstanding request prevents late callbacks', async () => {
  let resolve;
  const a = setup(() => new Promise(done => { resolve = done; }));
  a.watch.start(); a.watch.stop(); resolve(session); await flush();
  assert.equal(a.ready, 0); assert.equal(a.closed, 0); assert.equal(a.jobs.size, 0);
});

test('server closure cancels delayed motor alignment and sends stop then disable', async () => {
  const commands = [], jobs = new Map(); let id = 0, online = true;
  const media = { currentTime: 0, paused: true, plays: 0,
    pause() { this.paused = true; }, async play() { this.paused = false; ++this.plays; } };
  const link = { connected: true, async send(batch) { commands.push(batch); },
    async stop() { commands.push([{ action: 'stop' }]); },
    async close() { commands.push([{ action: 'disable' }]); this.connected = false; } };
  const controller = new PlaybackController({ media, link,
    schedule(fn) { const key = ++id; jobs.set(key, fn); return key; }, cancel(key) { jobs.delete(key); } });
  controller.actions = [{ at: 0, pos: 0 }, { at: 1000, pos: 100 }];
  const pending = controller.play(); await flush(); assert.equal(jobs.size, 1);
  let stopTask;
  const a = setup(async () => { if (!online) throw Error('offline'); return session; });
  a.watch.onClosed = () => { stopTask = (async () => { await controller.pause(); await link.close(); })(); };
  a.watch.start(); await flush(); online = false; await a.tick(); await stopTask; await pending;
  assert.equal(media.paused, true); assert.equal(media.plays, 0); assert.equal(jobs.size, 0);
  assert.deepEqual(commands.slice(-2), [[{ action: 'stop' }], [{ action: 'disable' }]]);
});
