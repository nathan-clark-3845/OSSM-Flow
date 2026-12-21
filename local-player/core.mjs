import { optimizeStrokes } from './stroke-optimizer.mjs';

const VIDEO_EXTENSIONS = new Set(['mp4', 'm4v', 'webm', 'mov', 'ogv', 'mkv']);
const ALIGNMENT_MOVE_MS = 3000;

export function matchFiles(files) {
  const groups = new Map();
  for (const file of files) {
    const path = file.webkitRelativePath || file.name;
    const dot = path.lastIndexOf('.');
    if (dot < path.lastIndexOf('/') || dot < 0) continue;
    const key = path.slice(0, dot); // Exact, case-sensitive stem and directory.
    const extension = path.slice(dot + 1).toLowerCase();
    const kind = extension === 'funscript' ? 'scripts'
      : (VIDEO_EXTENSIONS.has(extension) || file.type?.startsWith('video/')) ? 'videos' : null;
    if (!kind) continue;
    if (!groups.has(key)) groups.set(key, { key, videos: [], scripts: [] });
    groups.get(key)[kind].push(file);
  }
  return [...groups.values()].filter(g => g.videos.length).map(g => ({
    key: g.key, video: g.videos[0],
    script: g.videos.length === 1 && g.scripts.length === 1 ? g.scripts[0] : null,
    ambiguous: g.videos.length > 1 || g.scripts.length > 1,
  })).sort((a, b) => a.key.localeCompare(b.key));
}

export function parseFunscript(text) {
  const data = JSON.parse(text);
  if (!Array.isArray(data.actions) || !data.actions.length) throw Error('The funscript has no actions.');
  const actions = [];
  for (const action of data.actions) {
    // Some exporters emit sub-millisecond times. Keep their original clock;
    // planSegment rounds only the duration sent to the integer firmware API.
    if (!Number.isFinite(action?.at) || action.at < 0 || action.at > Number.MAX_SAFE_INTEGER
      || !Number.isInteger(action?.pos) || action.pos < 0 || action.pos > 100) {
      throw Error('Funscript actions need finite nonnegative times in milliseconds and integer positions from 0 to 100.');
    }
    const previous = actions.at(-1);
    if (previous && action.at < previous.at) throw Error('Funscript times must be ordered.');
    if (previous && action.at === previous.at) {
      if (previous.pos === action.pos) continue;
      throw Error('The funscript has conflicting positions at the same time.');
    }
    // Positions are used as stored; metadata does not silently reverse the axis.
    actions.push({ at: action.at, pos: action.pos });
  }
  return actions;
}

export function upperBound(actions, milliseconds) {
  let low = 0, high = actions.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (actions[middle].at <= milliseconds) low = middle + 1;
    else high = middle;
  }
  return low;
}

export function positionAt(actions, milliseconds) {
  const index = upperBound(actions, milliseconds);
  if (!index) return actions[0].pos;
  if (index === actions.length) return actions.at(-1).pos;
  const a = actions[index - 1], b = actions[index];
  return a.pos + (b.pos - a.pos) * (milliseconds - a.at) / (b.at - a.at);
}

export function planSegment(actions, milliseconds, rate = 1) {
  if (!(rate > 0) || !Number.isFinite(milliseconds)) throw Error('Invalid playback clock.');
  const index = upperBound(actions, milliseconds);
  if (index === actions.length) return null;
  // Firmware accepts at most 120 seconds per move. Split longer segments at
  // their real interpolated position, rather than arriving at the endpoint early.
  const end = Math.min(actions[index].at, milliseconds + 120000 * rate);
  return {
    position: Math.round(positionAt(actions, end)),
    time: Math.max(10, Math.round((end - milliseconds) / rate)),
    end,
  };
}

// Recovery spans a full monotonic stroke even with the original dense script.
export function recoveryStroke(actions, milliseconds, rate = 1, reversed = false, correction = 0) {
  let index = upperBound(actions, milliseconds);
  if (index >= actions.length) return null;
  const direction = Math.sign(actions[index].pos - positionAt(actions, milliseconds));
  while (direction && index + 1 < actions.length
    && Math.sign(actions[index + 1].pos - actions[index].pos) === direction) ++index;
  return { strokeEnd: reversed ? 100 - actions[index].pos : actions[index].pos,
    strokeTime: Math.max(10, Math.min(120000, Math.round((actions[index].at - milliseconds) / rate - correction))) };
}

export class CommandQueue {
  constructor(write, onWritten = () => {}) { this.onWritten = onWritten; this.write = write; this.pending = []; this.running = false; this.epoch = 0; }
  send(commands, motion = false) {
    return new Promise((resolve, reject) => {
      this.pending.push({ commands, motion, epoch: this.epoch, resolve, reject });
      void this.drain();
    });
  }
  stop(disable = false) {
    ++this.epoch;
    for (const item of this.pending.splice(0)) item.resolve(false);
    return this.send([{ action: disable ? 'disable' : 'stop' }]);
  }
  async drain() {
    if (this.running) return;
    this.running = true;
    try {
      while (this.pending.length) {
        const item = this.pending.shift();
        if (item.motion && item.epoch !== this.epoch) { item.resolve(false); continue; }
        try {
          await this.write(item.commands);
          // Debug observers must never reject a successful write or block stop.
          try { this.onWritten(item.commands, performance.now()); } catch { /* Read-only observer. */ }
          item.resolve(true);
        }
        catch (error) {
          item.reject(error);
          for (const queued of this.pending.splice(0)) queued.reject(error);
          break;
        }
      }
    } finally { this.running = false; }
  }
}

export class PlaybackController {
  constructor({ media, link, ready = () => true, status = () => {}, alignmentMs = ALIGNMENT_MOVE_MS + 250,
    schedule = (fn, ms) => globalThis.setTimeout(fn, ms), cancel = id => globalThis.clearTimeout(id) }) {
    Object.assign(this, { media, link, ready, status, alignmentMs, schedule, cancel });
    this.actions = null; this.mode = 'paused'; this.wanted = false; this.run = 0;
    this.sourceActions = null; this.smoothing = true;
    this.timer = null; this.alignment = null; this.seeking = false; this.scrubbing = false;
    this.segmentEnd = -Infinity;
    this.range = { min: 0, max: 100 }; this.changingRange = false; this.resumeAfterRange = false;
    this.reversed = false;
    this.timingAdvanceMs = 100;
    this.streamAdvanceMs = this.timingAdvanceMs;
  }
  invalidate() {
    ++this.run;
    if (this.timer !== null) this.cancel(this.timer);
    this.timer = null;
    if (this.alignment) {
      this.cancel(this.alignment.timer); this.alignment.resolve(false); this.alignment = null;
    }
    this.segmentEnd = -Infinity;
  }
  setScript(actions, reversed = false) {
    if (typeof reversed !== 'boolean') throw Error('Direction must be normal or reversed.');
    this.pause(); this.sourceActions = actions;
    this.actions = this.smoothing ? optimizeStrokes(actions) : actions;
    this.reversed = Boolean(actions) && reversed;
  }
  async setSmoothing(enabled) {
    if (typeof enabled !== 'boolean') throw Error('Stroke smoothing must be on or off.');
    if (enabled === this.smoothing) return;
    const resume = this.wanted || !this.media.paused, source = this.sourceActions;
    const stopped = this.pause('Changing stroke smoothing');
    const token = this.run;
    this.smoothing = enabled;
    await stopped;
    if (this.smoothing !== enabled || this.sourceActions !== source) return;
    this.actions = enabled ? optimizeStrokes(source) : source;
    if (token === this.run) {
      if (resume && !this.media.seeking) await this.play();
      else this.status(enabled ? 'Smooth strokes enabled' : 'Original stroke targets');
    }
  }
  devicePosition(position) { return this.reversed ? 100 - position : position; }
  scriptTime(advance = this.timingAdvanceMs) {
    // Compensation is in real milliseconds, including at non-1x playback.
    return Math.max(0, this.media.currentTime * 1000 + advance * this.media.playbackRate);
  }
  async setTimingAdvance(milliseconds) {
    if (!Number.isInteger(milliseconds) || milliseconds < 0 || milliseconds > 1000) {
      throw Error('Device advance must be an integer from 0 to 1000 milliseconds.');
    }
    if (milliseconds === this.timingAdvanceMs) return;
    this.timingAdvanceMs = milliseconds;
    // Do not stop or requeue the active stroke. tick() adjusts upcoming move
    // durations toward this setting, preserving every native endpoint.
  }
  async setReversed(reversed) {
    if (typeof reversed !== 'boolean') throw Error('Direction must be normal or reversed.');
    if (reversed === this.reversed) return;
    const resume = this.wanted || !this.media.paused;
    this.reversed = reversed;
    const stopped = this.pause(reversed ? 'Direction reversed' : 'Normal direction');
    const token = this.run;
    await stopped;
    // Stop, a new file, another toggle or a fault can supersede this change
    // while the serial write is pending. None may restart old playback.
    if (resume && token === this.run && !this.media.seeking) await this.play();
  }
  pause(message = 'Paused') {
    this.wanted = false; this.invalidate(); this.mode = 'paused'; this.media.pause();
    this.resumeAfterSeek = false; this.resumeAfterBuffer = false; this.seeking = false; this.scrubbing = false;
    this.resumeAfterRange = false; this.changingRange = false;
    this.status(message);
    if (this.link.connected) return this.link.stop().catch(error => this.status(error.message, true));
    return Promise.resolve();
  }
  async play() {
    this.changingRange = false; this.resumeAfterRange = false;
    this.wanted = true; this.invalidate(); const token = this.run;
    this.streamAdvanceMs = this.timingAdvanceMs;
    this.mode = 'aligning'; this.media.pause();
    try {
      if (this.link.connected) {
        if (!this.ready()) throw Error('Home the OSSM before playing.');
        if (!this.actions) throw Error('Choose a video with an exactly matching funscript.');
        this.status('Synchronising position · video is paused');
        await this.link.stop();
        if (token !== this.run || !this.wanted) return;
        const position = this.devicePosition(Math.round(positionAt(this.actions, this.scriptTime(this.streamAdvanceMs))));
        // Streaming maps to [depth - stroke, depth] in usable-travel percent.
        // Keep native keyframes and let the firmware retain step precision.
        await this.link.send([{ action: 'setDepth', depth: this.range.max },
          { action: 'setStroke', stroke: this.range.max - this.range.min },
          { action: 'startStreaming' }, { action: 'move', position, time: ALIGNMENT_MOVE_MS, replace: true }], true);
        if (token !== this.run || !this.wanted) return;
        const aligned = await new Promise(resolve => {
          this.alignment = { resolve, timer: this.schedule(() => { this.alignment = null; resolve(true); }, this.alignmentMs) };
        });
        if (!aligned || token !== this.run || !this.wanted || !this.ready()) return;
      }
      if (token !== this.run || !this.wanted) return;
      this.mode = 'starting'; await this.media.play();
      if (token !== this.run || !this.wanted) {
        if (!['playing', 'starting'].includes(this.mode)) this.media.pause();
        return;
      }
      this.mode = 'playing'; this.status(this.link.connected ? 'Playing · OSSM synced' : 'Playing · video only');
      this.tick();
    } catch (error) { if (token === this.run) await this.pause(error.message); }
  }
  tick() {
    if (this.mode !== 'playing' || !this.wanted) return;
    if (this.media.paused) { void this.pause(); return; }
    if (this.media.seeking) { this.beginSeek(); return; }
    if (this.link.connected && this.actions) {
      const milliseconds = this.scriptTime(this.streamAdvanceMs);
      if (milliseconds >= this.segmentEnd) {
        const segment = planSegment(this.actions, milliseconds, this.media.playbackRate);
        if (segment) {
          // The firmware completes an active stroke before taking another.
          // Shift phase by shortening/lengthening the NEXT stroke, rather than
          // skipping targets or duplicating the current one. Limit each timing
          // adjustment to 25% and retain the firmware's 10–120000 ms bounds.
          const remaining = (segment.end - milliseconds) / this.media.playbackRate;
          const advanceLimit = Math.min(remaining * 0.25, Math.max(0, remaining - 10));
          const delayLimit = Math.min(remaining * 0.25, Math.max(0, 120000 - remaining));
          const correction = Math.max(-delayLimit, Math.min(advanceLimit, this.timingAdvanceMs - this.streamAdvanceMs));
          this.streamAdvanceMs += correction;
          segment.time = Math.max(10, Math.min(120000, Math.round(remaining - correction)));
          this.segmentEnd = segment.end;
          const recovery = this.adaptiveDepthEnabled ? recoveryStroke(this.actions, milliseconds, this.media.playbackRate, this.reversed, correction) : null;
          void this.link.send([{ action: 'move', position: this.devicePosition(segment.position), time: segment.time, ...recovery }], true)
            .catch(error => this.pause(error.message));
        } else if (this.segmentEnd !== Infinity) {
          this.segmentEnd = Infinity;
          void this.link.stop().catch(error => this.pause(error.message));
        }
      }
    }
    this.timer = this.schedule(() => this.tick(), 8);
  }
  beginSeek() {
    if (this.seeking) return;
    this.changingRange = false; this.resumeAfterRange = false;
    this.resumeAfterSeek = this.wanted || !this.media.paused;
    this.seeking = true; this.wanted = false; this.invalidate();
    this.mode = 'seeking'; this.media.pause(); this.status('Seeking');
    if (this.link.connected) void this.link.stop().catch(error => this.status(error.message, true));
  }
  seekTo(seconds) {
    this.beginSeek();
    this.media.currentTime = Math.max(0, Math.min(seconds, this.media.duration || 0));
  }
  beginScrub() { this.scrubbing = true; this.beginSeek(); }
  endScrub() { this.scrubbing = false; if (!this.media.seeking) this.seeked(); }
  seeked() {
    if (!this.seeking || this.scrubbing) return;
    this.seeking = false; const resume = this.resumeAfterSeek; this.resumeAfterSeek = false;
    this.mode = 'paused'; this.status('Paused');
    if (resume) void this.play();
  }
  buffering() {
    if (!['playing', 'starting'].includes(this.mode)) return;
    this.resumeAfterBuffer = this.wanted; this.invalidate(); this.mode = 'buffering';
    this.media.pause(); this.status('Video buffering · motion stopped');
    if (this.link.connected) void this.link.stop().catch(error => this.status(error.message, true));
  }
  canPlay() { if (this.mode === 'buffering' && this.resumeAfterBuffer) void this.play(); }
  rateChanged() { if (this.wanted) void this.play(); }
  setRange(min, max) {
    if (!Number.isInteger(min) || !Number.isInteger(max) || min < 0 || max > 100 || min > max) {
      throw Error('Depth limits must be ordered percentages from 0 to 100.');
    }
    if (min === this.range.min && max === this.range.max) return;
    if (!this.changingRange) {
      const resume = this.wanted || !this.media.paused;
      void this.pause('Adjusting depth range · motion stopped');
      this.changingRange = true; this.resumeAfterRange = resume; this.mode = 'range';
    }
    this.range = { min, max };
  }
  endRangeChange() {
    if (!this.changingRange) return;
    const resume = this.resumeAfterRange;
    this.changingRange = false; this.resumeAfterRange = false; this.mode = 'paused';
    this.status('Depth range applied');
    if (resume) void this.play();
  }
}
