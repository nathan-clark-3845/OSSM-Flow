export function validCurrentSample(sample) {
  return !(sample?.action !== 'current' || !Number.isInteger(sample.ms) || sample.ms < 0 || sample.ms > 0xffffffff
      || !Number.isInteger(sample.adc) || sample.adc < 0 || sample.adc > 4095
      || !Number.isFinite(sample.ema) || sample.ema < 0 || sample.ema > 4095
      || !(sample.pos === null || (Number.isFinite(sample.pos) && Math.abs(sample.pos) <= 2000))
      || typeof sample.moving !== 'boolean' || typeof sample.valid !== 'boolean');
}

// Readings retain ADC units; the stationary reference only offsets the graph.
export class CurrentReadings {
  constructor() { this.reset(); }
  reset() { this.count = 0; this.latest = null; this.reference = null; this.stationarySince = null; }
  accept(sample, now = performance.now()) {
    if (!validCurrentSample(sample)) return false;
    const previous = this.latest;
    if (!sample.valid || sample.pos === null || sample.moving || !previous?.valid || previous.pos === null
      || previous.moving || now - previous.receivedAt > 1500
      || Math.abs(sample.pos - previous.pos) > 0.05) this.stationarySince = null;
    else if (this.stationarySince === null) this.stationarySince = previous.receivedAt;
    // Disabling/re-homing changes the operating condition of an idle reference.
    if (!sample.valid || sample.pos === null) this.reference = null;
    this.latest = { ...sample, receivedAt: now };
    ++this.count;
    return true;
  }
  fresh(now = performance.now()) { return Boolean(this.latest && now - this.latest.receivedAt <= 1500); }
  canReference(now = performance.now()) {
    return this.fresh(now) && this.latest.valid && this.latest.pos !== null && !this.latest.moving
      && this.stationarySince !== null && now - this.stationarySince >= 1000;
  }
  setReference(now = performance.now()) {
    if (!this.canReference(now)) return false;
    this.reference = this.latest.ema;
    return true;
  }
  delta(now = performance.now()) {
    return this.fresh(now) && this.latest.valid && this.reference !== null
      ? (this.latest.ema - this.reference) * 100 / 4096 : null;
  }
}
