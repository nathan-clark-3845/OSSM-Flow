// Direct threshold on the same filtered ADC shown in the current graph.
// This is an experimental load indicator; speed changes can also raise current.
export class ResistanceDetector {
  constructor() { this.reset(); }
  reset() { this.samples = []; this.duration = 0; this.total = 0; this.abandon(); }
  abandon() {
    this.previous = null; this.clock = 0; this.active = false; this.rising = this.falling = null;
    this.latest = { ...this.thresholds(), detected: null, reason: 'Waiting for moving current readings' };
  }
  thresholds() {
    const averageAdc = this.duration ? this.total / this.duration : null;
    // Minimum margin: 0.6 ADC percentage points, or 1.5% of the moving mean.
    const marginAdc = averageAdc === null ? null : Math.max(4096 * 0.006, averageAdc * 0.015);
    return { method: 'rolling_current_average', averageAdc,
      onAdc: marginAdc === null ? null : averageAdc + marginAdc,
      offAdc: marginAdc === null ? null : averageAdc + marginAdc * 0.5,
      onPp: marginAdc === null ? null : marginAdc * 100 / 4096,
      offPp: marginAdc === null ? null : marginAdc * 50 / 4096,
      ready: this.duration >= 800 && this.samples.length >= 5, windowMs: 5000, learnedMs: this.duration };
  }
  learn(adc, elapsed) {
    if (elapsed <= 0) return;
    this.samples.push({ adc, duration: elapsed }); this.duration += elapsed; this.total += adc * elapsed;
    while (this.duration > 5000 || this.samples.length > 512) {
      const first = this.samples[0], remove = this.samples.length > 512 ? first.duration : Math.min(first.duration, this.duration - 5000);
      first.duration -= remove; this.duration -= remove; this.total -= first.adc * remove;
      if (first.duration <= 0) this.samples.shift();
    }
  }
  status(now) {
    if (this.latest.detected !== null && now - this.latest.receivedAt > 600) {
      return { ...this.latest, detected: null, reason: 'Waiting for fresh current readings' };
    }
    return this.latest;
  }
  consume(sample, now) {
    if (!sample?.valid || !Number.isFinite(sample.pos)) {
      this.reset(); return this.latest = { ...this.latest, reason: 'Waiting for homed current readings', receivedAt: now };
    }
    if (!Number.isInteger(sample.ms) || sample.ms < 0 || sample.ms > 0xffffffff
      || !Number.isFinite(sample.ema) || sample.ema < 0 || sample.ema > 4095) {
      this.abandon(); return this.latest = { ...this.latest, reason: 'Invalid current reading', receivedAt: now };
    }
    let elapsed = this.previous ? (sample.ms - this.previous.ms) >>> 0 : 0;
    // Duplicates cannot add evidence or keep a stale YES alive.
    if (this.previous && elapsed === 0) return this.status(now);
    if (this.previous && (elapsed > 250 || now - this.previous.receivedAt > 600)) {
      this.abandon(); elapsed = 0;
    }
    this.clock += elapsed;
    const moving = sample.moving || (this.previous && Math.abs(sample.pos - this.previous.pos) >= 0.025);
    this.previous = { ms: sample.ms, pos: sample.pos, receivedAt: now };
    let threshold = this.thresholds();
    const finish = (detected, reason) => this.latest = { ...threshold, detected, reason, currentAdc: sample.ema, receivedAt: now };
    if (!moving) {
      this.active = false; this.rising = this.falling = null;
      return finish(null, 'Holding · no moving-current judgement');
    }
    if (!threshold.ready) {
      this.learn(sample.ema, elapsed);
      threshold = this.thresholds();
      return finish(null, 'Learning moving average · about one second of motion');
    }
    // Predict BEFORE learning this sample. Freeze the average during both the
    // pending rise and YES, so a sustained load cannot raise its own threshold.
    if (!this.active) {
      this.falling = null;
      if (sample.ema >= threshold.onAdc) {
        this.rising ??= { at: this.clock, count: 0 }; ++this.rising.count;
        if (this.clock - this.rising.at >= 40 && this.rising.count >= 2) {
          this.active = true; this.rising = null;
        }
      } else this.rising = null;
    } else {
      this.rising = null;
      if (sample.ema <= threshold.offAdc) {
        this.falling ??= { at: this.clock, count: 0 }; ++this.falling.count;
        if (this.clock - this.falling.at >= 200 && this.falling.count >= 2) {
          this.active = false; this.falling = null;
        }
      } else this.falling = null;
    }
    if (!this.active && !this.rising) this.learn(sample.ema, elapsed);
    return finish(this.active, this.active ? 'Current above rolling-average threshold'
      : this.rising ? 'Checking current rise…' : 'Current below rolling-average threshold');
  }
}
