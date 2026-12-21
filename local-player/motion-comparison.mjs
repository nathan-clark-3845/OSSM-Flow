import { positionAt, upperBound } from './core.mjs';

// Requested script geometry only. Servo ramps, clipping and tracking error are
// not inferred from a funscript. Speeds are % of usable travel per real second.
export function requestedMotion(actions, scriptMs, { minimum = 0, maximum = 100, reversed = false, rate = 1 } = {}) {
  if (!actions?.length || !Number.isFinite(scriptMs) || !(rate > 0) || maximum < minimum) return null;
  const index = upperBound(actions, scriptMs), span = (maximum - minimum) / 100;
  const position = minimum + (reversed ? 100 - positionAt(actions, scriptMs) : positionAt(actions, scriptMs)) * span;
  let velocity = 0;
  if (index > 0 && index < actions.length) {
    const a = actions[index - 1], b = actions[index];
    velocity = (b.pos - a.pos) / (b.at - a.at) * 1000 * rate * span * (reversed ? -1 : 1);
  }
  let reversing = false;
  for (const i of [index - 1, index]) {
    if (i < 1 || i >= actions.length - 1) continue;
    if ((actions[i].pos - actions[i - 1].pos) * (actions[i + 1].pos - actions[i].pos) < 0
      && span > 0 && Math.abs(scriptMs - actions[i].at) <= 150 * rate) reversing = true;
  }
  return { position, velocity, speed: Math.abs(velocity), reversing,
    phase: velocity === 0 ? 'hold' : velocity > 0 ? 'extend' : 'retract', scriptMs };
}

// Browser-time observations of the effective script (including smoothing,
// direction, depth, playback rate and the player's blended timing advance).
export class MotionHistory {
  constructor() { this.clear(); }
  clear() { this.samples = []; this.previous = null; }
  add(now, motion) {
    const previous = this.previous;
    const continuous = motion && previous && motion.source === previous.motion?.source
      && motion.profile === previous.motion.profile && now - previous.at <= 250
      && Math.abs(motion.scriptMs - previous.motion.scriptMs - (now - previous.at) * motion.rate) <= 200;
    const record = { at: now, motion, continuous: Boolean(continuous) };
    this.samples.push(record); this.previous = record;
    while (this.samples.length > 1024 || (this.samples.length && this.samples[0].at < now - 32000)) this.samples.shift();
  }
  frame(now, windowMs = 30000) {
    const segments = []; let segment = null;
    for (const sample of this.samples) {
      if (sample.at <= now - windowMs || sample.at > now) continue;
      if (!sample.motion) { segment = null; continue; }
      if (!segment || !sample.continuous) { segment = []; segments.push(segment); }
      segment.push({ x: 1 - (now - sample.at) / windowMs, ...sample.motion });
    }
    return segments;
  }
}
