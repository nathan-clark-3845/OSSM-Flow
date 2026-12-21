import test from 'node:test';
import assert from 'node:assert/strict';
import { matchFiles, parseFunscript, positionAt, planSegment, CommandQueue, PlaybackController } from '../core.mjs';
import { SerialLink } from '../serial.mjs';

globalThis.CustomEvent ??= class extends Event { constructor(type, options) { super(type); this.detail = options.detail; } };
const flush = () => new Promise(resolve => setImmediate(resolve));
const file = (name, path = name) => ({ name, webkitRelativePath: path, type: '', size: 20 });
const actions = [{ at: 63650, pos: 27 }, { at: 89000, pos: 44 }, { at: 120000, pos: 80 }, { at: 140000, pos: 20 }];

test('exact filename matching, directories, missing and ambiguous matches', () => {
  const found = matchFiles([file('Clip.mp4'), file('Clip.funscript'), file('clip.mp4'),
    file('Clip.mp4', 'other/Clip.mp4'), file('Clip.funscript', 'other/Clip.funscript')]);
  assert.equal(found.length, 3);
  assert.equal(found.filter(pair => pair.script).length, 2);
  assert.equal(found.find(pair => pair.video.name === 'clip.mp4').script, null);
  const ambiguous = matchFiles([file('a.mp4'), file('a.webm'), file('a.funscript')])[0];
  assert.equal(ambiguous.ambiguous, true); assert.equal(ambiguous.script, null);
  assert.equal(matchFiles([file('a.b.mp4'), file('a.b.funscript')])[0].script.name, 'a.b.funscript');
});

test('script validation rejects malformed positions, reversed times and contradictory keyframes', () => {
  assert.throws(() => parseFunscript('{'));
  for (const bad of [[{ at: 0, pos: 101 }], [{ at: 0, pos: true }], [{ at: -1, pos: 0 }],
    [{ at: '20.5', pos: 1 }], [{ at: null, pos: 1 }], [{ at: 1e100, pos: 1 }],
    [{ at: 1e309, pos: 1 }], [{ at: 0, pos: 50.5 }],
    [{ at: 20, pos: 1 }, { at: 10, pos: 2 }], [{ at: 0, pos: 1 }, { at: 0, pos: 2 }]]) {
    assert.throws(() => parseFunscript(JSON.stringify({ actions: bad })));
  }
  assert.equal(parseFunscript(JSON.stringify({ actions: [{ at: 0, pos: 1 }, { at: 0, pos: 1 }] })).length, 1);
  assert.throws(() => parseFunscript('{"actions":[{"at":1e999,"pos":0}]}'));
});

test('fractional timestamps from exporters retain their precision, with integer firmware durations', () => {
  const parsed = parseFunscript(JSON.stringify({ actions: [
    { at: 174000, pos: 0 }, { at: 174723.5, pos: 70 }, { at: 175450, pos: 100 },
  ] }));
  assert.equal(parsed[1].at, 174723.5);
  assert.deepEqual(planSegment(parsed, 174000), { position: 70, time: 724, end: 174723.5 });
  assert.equal(positionAt(parsed, 174361.75), 35);
  assert.deepEqual(planSegment(parsed, 174723.5), { position: 100, time: 727, end: 175450 });
  assert.throws(() => parseFunscript(JSON.stringify({ actions: [
    { at: 1.5, pos: 0 }, { at: 1.25, pos: 10 },
  ] })));
  assert.throws(() => parseFunscript(JSON.stringify({ actions: [
    { at: 1.5, pos: 0 }, { at: 1.5, pos: 10 },
  ] })));
});

test('native ramp preserves the 25.35-second segment instead of rounded 50ms steps', () => {
  assert.deepEqual(planSegment(actions, 63650), { position: 44, time: 25350, end: 89000 });
  assert.deepEqual(planSegment(actions, 70000, 2), { position: 44, time: 9500, end: 89000 });
  assert.equal(positionAt(actions, 0), 27);
  assert.equal(positionAt(actions, 130000), 50);
  assert.equal(planSegment(actions, 140000), null);
});

test('a long segment is split at its timed position, not rushed to the endpoint', () => {
  const long = [{ at: 0, pos: 0 }, { at: 300000, pos: 100 }];
  assert.deepEqual(planSegment(long, 0), { position: 40, time: 120000, end: 120000 });
  assert.deepEqual(planSegment(long, 120000), { position: 80, time: 120000, end: 240000 });
});

test('stop discards unsent stale targets even while a serial write is blocked', async () => {
  const written = []; let release;
  const queue = new CommandQueue(async commands => {
    written.push(commands);
    if (written.length === 1) await new Promise(resolve => { release = resolve; });
  });
  const first = queue.send([{ action: 'move', position: 1 }], true);
  const stale = queue.send([{ action: 'move', position: 2 }], true);
  const stopped = queue.stop();
  const fresh = queue.send([{ action: 'move', position: 80 }], true);
  release(); await Promise.all([first, stale, stopped, fresh]);
  assert.equal(await stale, false);
  assert.deepEqual(written.map(batch => batch[0].action === 'move' ? batch[0].position : 'stop'), [1, 'stop', 80]);
});

function setup({ delayedAlignment = false, connected = true, ready = true } = {}) {
  const commands = []; const jobs = new Map(); let id = 0;
  const media = { currentTime: 70, duration: 200, playbackRate: 1, paused: true, seeking: false,
    plays: 0, pause() { this.paused = true; }, async play() { this.paused = false; ++this.plays; } };
  const link = { connected, async stop() { commands.push([{ action: 'stop' }]); }, async send(batch) { commands.push(batch); } };
  const controller = new PlaybackController({ media, link, ready: () => ready,
    alignmentMs: delayedAlignment ? undefined : 0,
    schedule(fn, ms) { const key = ++id; if (!ms) queueMicrotask(fn); else jobs.set(key, { fn, ms }); return key; },
    cancel(key) { jobs.delete(key); } });
  controller.actions = actions;
  controller.timingAdvanceMs = 0; // Legacy timing cases explicitly disable compensation.
  return { controller, media, link, commands, jobs };
}

const fastActions = [{ at: 0, pos: 0 }, { at: 500, pos: 100 }, { at: 1000, pos: 0 },
  { at: 1500, pos: 100 }, { at: 2000, pos: 0 }];
const easedActions = [{ at: 0, pos: 0 }, { at: 100, pos: 10 }, { at: 200, pos: 40 },
  { at: 500, pos: 100 }, { at: 800, pos: 50 }, { at: 1000, pos: 0 }];

test('loading uses smooth strokes by default but retains the original script for the difficulty display', async () => {
  const { controller, media, commands } = setup(); media.currentTime = 0.1;
  controller.setScript(easedActions, true);
  assert.equal(controller.sourceActions, easedActions);
  assert.equal(controller.sourceActions.length, 6); assert.equal(controller.actions.length, 3);
  assert.equal(controller.reversed, true); assert.equal(media.paused, true);
  await controller.play();
  assert.equal(commands.at(-2).at(-1).position, 80);
  assert.deepEqual(commands.at(-1), [{ action: 'move', position: 0, time: 400 }]);
  await controller.pause();
});

test('paused smoothing changes never move and can restore the original target timing', async () => {
  const { controller, media, commands } = setup(); media.currentTime = 0.1;
  controller.setScript(easedActions); await controller.setSmoothing(false);
  assert.equal(controller.actions, easedActions); assert.equal(media.paused, true);
  assert.ok(commands.every(batch => batch.every(command => command.action === 'stop')));
  await controller.play();
  assert.deepEqual(commands.at(-1), [{ action: 'move', position: 40, time: 100 }]);
  await controller.pause(); await assert.rejects(controller.setSmoothing('true'));
});

test('live smoothing changes stop and realign while preserving range, direction and timing advance', async () => {
  const { controller, media, commands } = setup(); media.currentTime = 0.1;
  controller.setScript(easedActions, true); controller.setRange(20, 80); controller.endRangeChange();
  await controller.setTimingAdvance(25); await controller.play(); const before = commands.length;
  await controller.setSmoothing(false);
  assert.deepEqual(commands[before], [{ action: 'stop' }]);
  assert.equal(controller.sourceActions, easedActions); assert.equal(controller.actions, easedActions);
  assert.deepEqual(controller.range, { min: 20, max: 80 }); assert.equal(controller.reversed, true);
  assert.equal(controller.timingAdvanceMs, 25); assert.equal(media.currentTime, 0.1);
  assert.deepEqual(commands.at(-1), [{ action: 'move', position: 60, time: 75 }]);
  assert.equal(media.paused, false); await controller.pause();
});

test('Stop during a smoothing change prevents alignment from resuming playback', async () => {
  const { controller, media, jobs } = setup({ delayedAlignment: true });
  controller.setScript(easedActions);
  const first = controller.play(); await flush();
  const changing = controller.setSmoothing(false); await flush(); await first;
  assert.equal(media.paused, true); assert.equal(jobs.size, 1);
  await controller.pause(); await changing;
  assert.equal(media.plays, 0); assert.equal(jobs.size, 0);
});

test('choosing another file during a blocked smoothing change cannot restore the old script', async () => {
  const { controller, media, link } = setup(); controller.setScript(easedActions); await controller.play();
  let release; link.stop = () => new Promise(resolve => { release = resolve; });
  const changing = controller.setSmoothing(false);
  link.stop = async () => {}; controller.setScript(fastActions, true);
  release(); await changing;
  assert.equal(controller.sourceActions, fastActions); assert.equal(controller.actions, fastActions);
  assert.equal(controller.reversed, true); assert.equal(media.paused, true);
});

test('default compensation advances the script by 100 real milliseconds', () => {
  const media = { currentTime: 1, playbackRate: 1 };
  const controller = new PlaybackController({ media, link: { connected: false } });
  assert.equal(controller.timingAdvanceMs, 100);
  assert.equal(controller.scriptTime(), 1100);
  media.playbackRate = 2;
  assert.equal(controller.scriptTime(), 1200);
});

test('compensation aligns ahead and sends native targets early without changing segment speed', async () => {
  const { controller, media, commands } = setup();
  controller.actions = fastActions; media.currentTime = 0.1;
  await controller.setTimingAdvance(250); await controller.play();
  assert.deepEqual(commands.at(-2).at(-1), { action: 'move', position: 70, time: 3000, replace: true });
  assert.deepEqual(commands.at(-1), [{ action: 'move', position: 100, time: 150 }]);
  const before = commands.length;
  media.currentTime = 0.249; controller.tick(); assert.equal(commands.length, before);
  media.currentTime = 0.25; controller.tick();
  assert.deepEqual(commands.at(-1), [{ action: 'move', position: 0, time: 500 }]);
  media.currentTime = 1.75; controller.tick();
  assert.deepEqual(commands.at(-1), [{ action: 'stop' }]);
  const stopped = commands.length; controller.tick(); assert.equal(commands.length, stopped);
  await controller.pause();
});

test('compensation retains real-time advance at faster playback and after a seek', async () => {
  const { controller, media, commands } = setup();
  controller.actions = fastActions; media.currentTime = 0.1; media.playbackRate = 2;
  await controller.setTimingAdvance(250); await controller.play();
  assert.equal(commands.at(-2).at(-1).position, 80);
  assert.deepEqual(commands.at(-1), [{ action: 'move', position: 0, time: 200 }]);
  controller.seekTo(0.6); controller.seeked(); await flush();
  assert.equal(commands.at(-2).at(-1).position, 20);
  assert.deepEqual(commands.at(-1), [{ action: 'move', position: 100, time: 200 }]);
  await controller.pause();
});

test('live compensation advances upcoming strokes without pausing, re-aligning or changing endpoints', async () => {
  const { controller, media, commands } = setup();
  controller.actions = fastActions; media.currentTime = 0.1;
  controller.setRange(20, 80); controller.endRangeChange();
  await controller.setReversed(true); await controller.play();
  const before = commands.length;
  const plays = media.plays;
  await controller.setTimingAdvance(25); controller.tick();
  assert.equal(commands.length, before, 'leave the current move untouched');
  assert.equal(media.currentTime, 0.1); assert.equal(media.paused, false);
  media.currentTime = 0.5; controller.tick();
  assert.deepEqual(commands.at(-1), [{ action: 'move', position: 100, time: 475 }]);
  assert.equal(controller.streamAdvanceMs, 25);
  media.currentTime = 0.975; controller.tick();
  assert.deepEqual(commands.at(-1), [{ action: 'move', position: 0, time: 500 }]);
  assert.equal(media.plays, plays, 'never restart the video');
  assert.ok(commands.slice(before).every(batch => batch.every(command => command.action === 'move' && !command.replace)));
  await controller.pause();
});

test('decreasing live advance lengthens the next stroke without replaying an endpoint', async () => {
  const { controller, media, commands } = setup();
  controller.actions = fastActions; media.currentTime = 0.1;
  await controller.setTimingAdvance(250); await controller.play();
  const before = commands.length;
  await controller.setTimingAdvance(200); controller.tick();
  assert.equal(commands.length, before);
  media.currentTime = 0.25; controller.tick();
  assert.deepEqual(commands.at(-1), [{ action: 'move', position: 0, time: 550 }]);
  assert.equal(controller.streamAdvanceMs, 200);
  media.currentTime = 0.8; controller.tick();
  assert.deepEqual(commands.at(-1), [{ action: 'move', position: 100, time: 500 }]);
  assert.equal(media.paused, false); await controller.pause();
});

test('large or rapid live adjustments keep one requested offset and blend over native strokes', async () => {
  const { controller, media, commands } = setup();
  controller.actions = fastActions; media.currentTime = 0;
  await controller.play(); const before = commands.length;
  for (let value = 25; value <= 1000; value += 25) await controller.setTimingAdvance(value);
  assert.equal(commands.length, before, 'slider events do not queue motion');
  media.currentTime = 0.5; controller.tick();
  assert.deepEqual(commands.at(-1), [{ action: 'move', position: 0, time: 375 }]);
  assert.equal(controller.streamAdvanceMs, 125);
  media.currentTime = 0.875; controller.tick();
  assert.deepEqual(commands.at(-1), [{ action: 'move', position: 100, time: 375 }]);
  assert.equal(controller.streamAdvanceMs, 250);
  media.currentTime = 1.25; controller.tick();
  assert.deepEqual(commands.at(-1), [{ action: 'move', position: 0, time: 375 }]);
  const finalMove = commands.length;
  media.currentTime = 1.3; controller.tick();
  assert.equal(commands.length, finalMove, 'pending advance must not stop the final stroke early');
  media.currentTime = 1.625; controller.tick();
  assert.deepEqual(commands.at(-1), [{ action: 'stop' }]);
  assert.equal(media.paused, false); await controller.pause();
});

test('live timing corrections keep short and long moves within firmware duration limits', async () => {
  for (const [source, initial, desired, time] of [
    [[{ at: 0, pos: 0 }, { at: 10, pos: 100 }, { at: 20, pos: 0 }], 0, 1000, 0.01],
    [[{ at: 0, pos: 0 }, { at: 400000, pos: 100 }], 1000, 0, 120],
  ]) {
    const { controller, media, commands } = setup(); controller.actions = source; media.currentTime = 0;
    await controller.setTimingAdvance(initial); await controller.play();
    await controller.setTimingAdvance(desired); media.currentTime = time; controller.tick();
    const move = commands.at(-1)[0];
    assert.equal(move.action, 'move'); assert.ok(move.time >= 10 && move.time <= 120000);
    assert.equal(media.paused, false); await controller.pause();
  }
});

test('paused compensation changes never move, validate bounds, and survive file changes', async () => {
  const { controller, media, commands } = setup();
  for (const value of [-1, 1001, 0.5, NaN, Infinity, '250']) await assert.rejects(controller.setTimingAdvance(value));
  assert.equal(controller.timingAdvanceMs, 0);
  await controller.setTimingAdvance(1000); await controller.setTimingAdvance(250);
  controller.setScript(fastActions);
  assert.equal(controller.timingAdvanceMs, 250);
  assert.equal(media.paused, true);
  assert.ok(commands.every(batch => batch.every(command => command.action === 'stop')));
});

test('offset changes do not restart an alignment and Stop still prevents delayed playback', async () => {
  const { controller, media, jobs } = setup({ delayedAlignment: true });
  const first = controller.play(); await flush();
  const second = controller.setTimingAdvance(250); await second;
  const third = controller.setTimingAdvance(300); await third;
  assert.equal(jobs.size, 1); assert.equal(media.paused, true);
  await controller.pause(); await first;
  assert.equal(jobs.size, 0); assert.equal(media.plays, 0);
});

test('play aligns with video paused, then issues one duration-based target for its current time', async () => {
  const { controller, media, commands } = setup();
  await controller.play();
  assert.equal(media.paused, false);
  assert.equal(commands[1].find(c => c.action === 'move').position, Math.round(positionAt(actions, 70000)));
  assert.deepEqual(commands.at(-1), [{ action: 'move', position: 44, time: 19000 }]);
  const count = commands.length; media.currentTime = 75; controller.tick();
  assert.equal(commands.length, count, 'no rounded intermediate targets inside a segment');
  await controller.pause();
});

test('scrubbing playing video cancels old motion and re-anchors to the final seek time', async () => {
  const { controller, media, commands } = setup(); await controller.play();
  controller.beginScrub(); controller.seekTo(100); controller.seeked();
  assert.equal(media.paused, true);
  controller.seekTo(130); controller.seeked();
  const before = commands.length; controller.endScrub(); await flush();
  assert.ok(commands.length > before);
  assert.equal(commands.at(-2).find(c => c.action === 'move').position, 50);
  assert.equal(commands.at(-2).find(c => c.action === 'move').time, 3000);
  assert.deepEqual(commands.at(-1), [{ action: 'move', position: 20, time: 10000 }]);
  assert.equal(media.paused, false); await controller.pause();
});

test('paused scrubbing does not move the motor or resume video', async () => {
  const { controller, media, commands } = setup();
  controller.seekTo(130); controller.seeked(); await flush();
  assert.equal(media.paused, true);
  assert.ok(commands.every(batch => batch.every(c => c.action === 'stop')));
});

test('Stop during seeking or an alignment prevents delayed playback from restarting', async () => {
  const a = setup(); await a.controller.play();
  a.controller.seekTo(130); await a.controller.pause(); a.controller.seeked(); await flush();
  assert.equal(a.media.paused, true);
  const b = setup({ delayedAlignment: true }); const pending = b.controller.play(); await flush();
  assert.equal(b.commands.at(-1).find(c => c.action === 'move').time, 3000);
  assert.ok([...b.jobs.values()].some(job => job.ms === 3250), 'wait for the three-second move plus settling time');
  await b.controller.pause(); await pending;
  assert.equal(b.media.plays, 0); assert.equal(b.jobs.size, 0);
});

test('buffering stops motion; a user Stop prevents automatic resume on canplay', async () => {
  const { controller, media } = setup(); await controller.play();
  controller.buffering(); assert.equal(media.paused, true);
  await controller.pause(); controller.canPlay(); await flush(); assert.equal(media.paused, true);
});

test('connected playback requires homing; disconnected playback works as video only', async () => {
  const a = setup({ ready: false }); await a.controller.play();
  assert.equal(a.media.paused, true);
  assert.ok(a.commands.every(batch => batch.every(c => c.action !== 'move')));
  const b = setup({ connected: false }); await b.controller.play();
  assert.equal(b.media.paused, false); assert.equal(b.commands.length, 0); await b.controller.pause();
});

test('default timers preserve the browser Window receiver', async () => {
  const originalSet = globalThis.setTimeout, originalClear = globalThis.clearTimeout;
  globalThis.setTimeout = function (...args) { assert.equal(this, globalThis); return originalSet(...args); };
  globalThis.clearTimeout = function (...args) { assert.equal(this, globalThis); return originalClear(...args); };
  try {
    const media = { currentTime: 0, paused: true, pause() { this.paused = true; }, async play() { this.paused = false; } };
    const controller = new PlaybackController({ media, link: { connected: false } });
    await controller.play(); assert.equal(controller.mode, 'playing'); await controller.pause();
  } finally { globalThis.setTimeout = originalSet; globalThis.clearTimeout = originalClear; }
});

test('selected depth range is configured in firmware, preserving raw keyframe timing and precision', async () => {
  const { controller, media, commands } = setup();
  controller.setRange(20, 80); controller.endRangeChange();
  await controller.play();
  assert.deepEqual(commands.at(-2).slice(0, 2), [{ action: 'setDepth', depth: 80 }, { action: 'setStroke', stroke: 60 }]);
  assert.deepEqual(commands.at(-1), [{ action: 'move', position: 44, time: 19000 }]);
  controller.seekTo(130); controller.seeked(); await flush();
  assert.deepEqual(commands.at(-2).slice(0, 2), [{ action: 'setDepth', depth: 80 }, { action: 'setStroke', stroke: 60 }]);
  assert.equal(media.paused, false); await controller.pause();
});

test('live range changes stop once, keep video paused while dragging, then align and resume', async () => {
  const { controller, media, commands } = setup(); await controller.play();
  const before = commands.length, timestamp = media.currentTime;
  controller.setRange(10, 100); controller.setRange(20, 100); controller.setRange(20, 80);
  assert.equal(media.paused, true); assert.equal(media.currentTime, timestamp);
  assert.deepEqual(commands.slice(before), [[{ action: 'stop' }]]);
  controller.endRangeChange(); await flush();
  assert.deepEqual(commands.at(-2).slice(0, 2), [{ action: 'setDepth', depth: 80 }, { action: 'setStroke', stroke: 60 }]);
  assert.equal(commands.at(-2).find(c => c.action === 'move').time, 3000);
  assert.equal(media.paused, false); await controller.pause();
});

test('paused range changes and Stop during adjustment cannot restart motion', async () => {
  const a = setup(); a.controller.setRange(30, 70); a.controller.endRangeChange(); await flush();
  assert.equal(a.media.paused, true);
  assert.ok(a.commands.every(batch => batch.every(c => c.action === 'stop')));
  const b = setup(); await b.controller.play(); b.controller.setRange(20, 80);
  await b.controller.pause(); b.controller.endRangeChange(); await flush();
  assert.equal(b.media.paused, true);
  const c = setup({ delayedAlignment: true });
  const first = c.controller.play(); await flush(); c.controller.setRange(25, 75); await first;
  assert.equal(c.media.plays, 0); await c.controller.pause(); c.controller.endRangeChange();
  assert.equal(c.jobs.size, 0);
});

test('depth range rejects invalid bounds and supports a stationary equal-endpoint range', async () => {
  const { controller, commands } = setup();
  for (const [min, max] of [[-1, 50], [0, 101], [80, 20], [1.5, 80], [NaN, 50]]) {
    assert.throws(() => controller.setRange(min, max));
  }
  assert.deepEqual(controller.range, { min: 0, max: 100 }); assert.equal(commands.length, 0);
  controller.setRange(50, 50); controller.endRangeChange(); await controller.play();
  assert.deepEqual(commands.at(-2).slice(0, 2), [{ action: 'setDepth', depth: 50 }, { action: 'setStroke', stroke: 0 }]);
  await controller.pause();
});

test('reversal mirrors alignment and streamed targets, retaining timing, source data and depth range', async () => {
  const { controller, media, commands } = setup();
  const original = structuredClone(actions);
  controller.setRange(20, 70); controller.endRangeChange();
  await controller.setReversed(true); await controller.play();
  assert.deepEqual(commands.at(-2).slice(0, 2), [{ action: 'setDepth', depth: 70 }, { action: 'setStroke', stroke: 50 }]);
  assert.equal(commands.at(-2).at(-1).position, 100 - Math.round(positionAt(actions, 70000)));
  assert.deepEqual(commands.at(-1), [{ action: 'move', position: 56, time: 19000 }]);
  controller.seekTo(130); controller.seeked(); await flush();
  assert.equal(commands.at(-2).at(-1).position, 50);
  assert.deepEqual(commands.at(-1), [{ action: 'move', position: 80, time: 10000 }]);
  assert.equal(media.paused, false); assert.equal(controller.reversed, true);
  assert.deepEqual(actions, original); await controller.pause();
});

test('reversal swaps exact endpoints, keeps midpoint, and toggling while paused sends no movement', async () => {
  const { controller, media, commands } = setup();
  await controller.setReversed(true);
  assert.deepEqual([0, 25, 50, 75, 100].map(p => controller.devicePosition(p)), [100, 75, 50, 25, 0]);
  assert.equal(media.paused, true);
  assert.ok(commands.every(batch => batch.every(c => c.action === 'stop')));
  await controller.setReversed(false);
  assert.deepEqual([0, 25, 50, 75, 100].map(p => controller.devicePosition(p)), [0, 25, 50, 75, 100]);
  await assert.rejects(controller.setReversed('true'));
});

test('changing direction during playback stops, realigns, and resumes at the same timestamp', async () => {
  const { controller, media, commands } = setup(); await controller.play();
  const before = commands.length, timestamp = media.currentTime;
  await controller.setReversed(true);
  assert.deepEqual(commands[before], [{ action: 'stop' }]);
  assert.equal(commands.at(-2).at(-1).position, 100 - Math.round(positionAt(actions, timestamp * 1000)));
  assert.deepEqual(commands.at(-1), [{ action: 'move', position: 56, time: 19000 }]);
  assert.equal(media.currentTime, timestamp); assert.equal(media.paused, false);
  await controller.pause();
});

test('Stop during direction resynchronisation prevents delayed playback from restarting', async () => {
  const { controller, media, jobs } = setup({ delayedAlignment: true });
  const first = controller.play(); await flush();
  const reverse = controller.setReversed(true); await flush(); await first;
  assert.equal(media.paused, true); assert.equal(jobs.size, 1);
  await controller.pause(); await reverse;
  assert.equal(media.plays, 0); assert.equal(jobs.size, 0);
});

test('a new script resets reversal and a pending stop cannot restart the previous script', async () => {
  const { controller, media, link, commands } = setup(); await controller.play();
  let release;
  link.stop = () => new Promise(resolve => { release = resolve; });
  const reverse = controller.setReversed(true);
  link.stop = async () => {};
  controller.setScript([{ at: 0, pos: 10 }, { at: 1000, pos: 90 }]);
  const before = commands.length; release(); await reverse;
  assert.equal(controller.reversed, false); assert.equal(media.paused, true);
  assert.equal(commands.length, before);
});

function mockSerial() {
  let incoming; const sent = [];
  const readable = new ReadableStream({ start(controller) { incoming = controller; } });
  const writable = new WritableStream({ write(bytes) {
    const batch = JSON.parse(new TextDecoder().decode(bytes)); sent.push(batch);
    if (batch.some(c => c.action === 'version')) {
      incoming.enqueue(new TextEncoder().encode('[{"action":"version","api":"2.0","firmware":"test"}]\n'));
    }
  } });
  const port = { readable, writable, async open() {}, async close() {}, async setSignals() {} };
  return { serial: { async requestPort() { return port; } }, sent, incoming };
}

test('USB handshake disables motion, reads replies and closes cleanly with mock serial', async () => {
  const mock = mockSerial(); const link = new SerialLink(mock.serial);
  await link.connect(); assert.equal(link.connected, true);
  assert.deepEqual(mock.sent[0], [{ action: 'disable' }, { action: 'version' }]);
  await link.close(); assert.equal(link.connected, false);
  assert.equal(mock.sent.at(-1)[0].action, 'disable');
});

test('homing cancellation rejects its waiter and sends stop without waiting for a reply', async () => {
  const mock = mockSerial(); const link = new SerialLink(mock.serial); await link.connect();
  const home = link.home(); const rejection = assert.rejects(home, { name: 'AbortError' });
  await flush(); await link.stop(); await rejection; await link.close();
});

test('homing cannot start before the USB handshake is complete', async () => {
  const link = new SerialLink();
  await assert.rejects(link.home(), /connection to finish/);
  link.connected = true; link.initializing = true;
  await assert.rejects(link.home(), /connection to finish/);
});

test('controller reboot and increased motor faults invalidate a USB session', () => {
  const link = new SerialLink(); link.initializing = false;
  assert.throws(() => link.receive('rst:0x1 (POWERON_RESET)'));
  link.receive('heap=300000 largest=100000 min=290000 received=1 executed=1 rejected=0 motorFaults=2');
  assert.throws(() => link.receive('heap=300000 largest=100000 min=290000 received=2 executed=2 rejected=0 motorFaults=3'));
});


test('Stop during the initial homing stop cannot be followed by a delayed home command', async () => {
  const link = new SerialLink(null); link.connected = true;
  let release, stops = 0; const sent = [];
  link.queue = {
    stop() { return ++stops === 1 ? new Promise(resolve => { release = resolve; }) : Promise.resolve(true); },
    async send(commands) { sent.push(commands); return true; },
  };
  const pending = link.home();
  const rejected = assert.rejects(pending, { name: 'AbortError' });
  await link.stop(true); release(true); await rejected;
  assert.deepEqual(sent, []); assert.equal(link.waiters.size, 0);
});
