import { ResistanceDetector } from './resistance-detector.mjs';
import { MotionHistory } from './motion-comparison.mjs';

// Keep the established visualization alignment without a user-facing adjustment.
const CURRENT_GRAPH_DELAY_MS = 150;

// Browser-time strip. Current timestamps are shifted by an explicit approximate
// sensor delay; requested motion uses the same clock, not the video's heatmap.
export class CurrentHistoryBuffer {
  constructor(windowMs = 30000) { this.windowMs = windowMs; this.clear(); }
  clear() { this.samples = []; this.reference = null; }
  add(sample, reference = null, analysis = null, delayMs = 0) {
    if (reference !== this.reference) { this.clear(); this.reference = reference; }
    this.samples.push({ at: sample.receivedAt - delayMs,
      value: sample.valid ? (sample.ema - (reference ?? 0)) * 100 / 4096 : null,
      threshold: sample.valid && analysis?.detection?.ready && Number.isFinite(analysis.detection.onAdc)
        ? (analysis.detection.onAdc - (reference ?? 0)) * 100 / 4096 : null });
    if (this.samples.length > 1024) this.samples.shift();
    this.prune(sample.receivedAt);
  }
  prune(now) { while (this.samples.length && this.samples[0].at <= now - this.windowMs) this.samples.shift(); }
  frame(now) {
    this.prune(now);
    const segments = [], thresholdSegments = []; let segment = null, thresholdSegment = null, previousAt = null;
    let low = Infinity, high = -Infinity;
    for (const sample of this.samples) {
      if (sample.at > now) continue;
      if (sample.value === null) { segment = thresholdSegment = null; previousAt = null; continue; }
      const gap = previousAt === null || sample.at - previousAt > 1500;
      if (!segment || gap) { segment = []; segments.push(segment); }
      const x = 1 - (now - sample.at) / this.windowMs;
      segment.push({ x, value: sample.value });
      low = Math.min(low, sample.value); high = Math.max(high, sample.value);
      if (Number.isFinite(sample.threshold)) {
        if (!thresholdSegment || gap) { thresholdSegment = []; thresholdSegments.push(thresholdSegment); }
        thresholdSegment.push({ x, value: sample.threshold });
        low = Math.min(low, sample.threshold); high = Math.max(high, sample.threshold);
      } else thresholdSegment = null;
      previousAt = sample.at;
    }
    if (this.reference !== null) {
      high = Math.max(0.5, Math.abs(low === Infinity ? 0 : low) * 1.15, Math.abs(high === -Infinity ? 0 : high) * 1.15); low = -high;
    } else {
      if (low === Infinity) { low = 0; high = 1; }
      const middle = (low + high) / 2, span = Math.max(1, (high - low) * 1.2);
      low = Math.max(0, middle - span / 2); high = Math.min(100, Math.max(low + 1, middle + span / 2));
    }
    return { segments, thresholdSegments, low, high };
  }
}

export class CurrentHistory {
  constructor(root, getMotion = () => null) {
    this.root = root; this.indicator = root.querySelector('.resistance-indicator'); this.getMotion = getMotion; this.canvas = root.querySelector('canvas');
    this.value = root.querySelector('.current-history-value'); this.empty = root.querySelector('.current-history-empty');
    this.units = root.querySelector('.current-history-units'); this.motionUnits = root.querySelector('.current-history-motion-units');
    this.thresholdValue = root.querySelector('.current-history-threshold');
    this.buffer = new CurrentHistoryBuffer(); this.motion = new MotionHistory();
    this.detector = new ResistanceDetector(); this.capturing = true;
    this.lastCapture = -Infinity;
    this.status = { text: 'Connect OSSM to see live current.', sample: null };
    this.observer = new ResizeObserver(() => this.draw()); this.observer.observe(this.canvas);
    this.reducedMotion = matchMedia('(prefers-reduced-motion: reduce)'); this.lastDraw = -Infinity;
    const animate = now => {
      if (now - this.lastCapture >= 50) { this.lastCapture = now; this.motion.add(now, this.getMotion()); }
      if (now - this.lastDraw >= (this.reducedMotion.matches ? 500 : 1000 / 30)) { this.lastDraw = now; this.draw(now); }
      this.animation = requestAnimationFrame(animate);
    };
    this.animation = requestAnimationFrame(animate);
  }
  analysisFor(sample, now = performance.now()) {
    const detection = this.capturing || !sample.valid || sample.pos === null
      ? this.detector.consume(sample, now)
      : { ...this.detector.thresholds(), ready: false, detected: null, reason: 'Stopped · waiting for motion' };
    return { detection };
  }
  add(sample, reference, analysis = this.analysisFor(sample, sample.receivedAt)) {
    this.buffer.add(sample, reference, analysis, CURRENT_GRAPH_DELAY_MS);
  }
  setCapturing(value) { this.capturing = Boolean(value); this.detector.abandon(); }
  resetDetector() { this.detector.reset(); this.capturing = true; }
  clear(reference = null) { this.buffer.clear(); this.buffer.reference = reference; this.draw(); }
  resetSession() { this.resetDetector(); this.clear(); this.motion.clear(); }
  setStatus(status) { this.status = status; }
  destroy() { cancelAnimationFrame(this.animation); this.observer.disconnect(); }
  renderStatus(now) {
    const fresh = this.status.sample && now - this.status.sample.receivedAt <= 1500;
    this.root.dataset.live = String(Boolean(fresh));
    const relative = this.buffer.reference !== null;
    const value = fresh ? (this.status.sample.ema - (this.buffer.reference ?? 0)) * 100 / 4096 : null;
    this.value.value = fresh ? `${relative && value > 0 ? '+' : ''}${value.toFixed(2)} ${relative ? 'pp' : '% ADC'}` : 'No fresh readings';
    const detection = this.detector.status(now);
    const threshold = detection.ready
      ? `Average ${(detection.averageAdc * 100 / 4096).toFixed(2)}% · YES ≥ ${(detection.onAdc * 100 / 4096).toFixed(2)}% ADC`
      : detection.reason || 'Learning moving current average';
    this.thresholdValue.value = fresh ? threshold : 'Waiting for fresh current readings';
    if (this.indicator) {
      this.indicator.dataset.state = detection.detected === null ? 'unknown' : detection.detected ? 'yes' : 'no';
      this.indicator.querySelector('.resistance-indicator-state').textContent = detection.detected === null ? '—' : detection.detected ? 'YES' : 'NO';
      this.indicator.querySelector('.resistance-indicator-detail').textContent = detection.detected !== null ? threshold : detection.reason;
    }
  }
  draw(now = performance.now()) {
    // Fullscreen hides the canvas, but the live YES/NO indicator must still update.
    this.renderStatus(now);
    const rect = this.canvas.getBoundingClientRect(); if (!rect.width || !rect.height) return;
    const ratio = window.devicePixelRatio || 1, width = Math.round(rect.width * ratio), height = Math.round(rect.height * ratio);
    if (this.canvas.width !== width || this.canvas.height !== height) { this.canvas.width = width; this.canvas.height = height; }
    const ctx = this.canvas.getContext('2d'); ctx.setTransform(ratio, 0, 0, ratio, 0, 0); ctx.clearRect(0, 0, rect.width, rect.height);
    const frame = this.buffer.frame(now), w = rect.width, h = rect.height, lowerH = Math.min(64, h * 0.53), currentH = h - lowerH;
    const y = value => currentH - 5 - (value - frame.low) * (currentH - 10) / (frame.high - frame.low);
    ctx.strokeStyle = '#303d46'; ctx.lineWidth = 1;
    for (const x of [0.25, 0.5, 0.75]) { ctx.beginPath(); ctx.moveTo(w * x, 0); ctx.lineTo(w * x, h); ctx.stroke(); }
    if (this.buffer.reference !== null) {
      ctx.setLineDash([3, 5]); ctx.beginPath(); ctx.moveTo(0, y(0)); ctx.lineTo(w, y(0)); ctx.stroke(); ctx.setLineDash([]);
    }
    const drawSegments = (segments, getY, color, dashed = false) => {
      ctx.strokeStyle = color; ctx.lineWidth = dashed ? 1.4 : 1.8; ctx.lineJoin = 'round'; ctx.setLineDash(dashed ? [4, 4] : []);
      for (const segment of segments) {
        ctx.beginPath(); segment.forEach((point, index) => index ? ctx.lineTo(point.x * w, getY(point)) : ctx.moveTo(point.x * w, getY(point))); ctx.stroke();
      }
      ctx.setLineDash([]);
    };
    drawSegments(frame.segments, p => y(p.value), '#8adbc7');
    drawSegments(frame.thresholdSegments, p => y(p.value), '#ff9a86', true);
    const last = frame.segments.at(-1)?.at(-1);
    if (last) { ctx.beginPath(); ctx.arc(last.x * w, y(last.value), 2.5, 0, Math.PI * 2); ctx.fillStyle = '#bcf8e6'; ctx.fill(); }
    const motion = this.motion.frame(now), positionY = currentH + lowerH * 0.22, speedY = currentH + lowerH * 0.69;
    let speedMax = 10;
    for (const segment of motion) for (const point of segment) speedMax = Math.max(speedMax, point.speed);
    ctx.strokeStyle = '#303d46';
    for (const line of [currentH + 4, speedY - 5]) { ctx.beginPath(); ctx.moveTo(0, line); ctx.lineTo(w, line); ctx.stroke(); }
    drawSegments(motion, p => positionY + lowerH * 0.28 * (1 - p.position / 100), '#b39bff');
    drawSegments(motion, p => speedY + lowerH * 0.22 * (1 - p.speed / speedMax), '#d9af68');
    for (const segment of motion) {
      let previous = false;
      for (const point of segment) {
        if (point.reversing && !previous) {
          ctx.strokeStyle = '#d9af6866'; ctx.beginPath(); ctx.moveTo(point.x * w, 0); ctx.lineTo(point.x * w, currentH); ctx.stroke();
        }
        previous = point.reversing;
      }
    }
    const relative = this.buffer.reference !== null, suffix = relative ? 'pp' : '% ADC';
    const format = n => `${relative && n > 0 ? '+' : ''}${n.toFixed(2)}`;
    this.units.textContent = `${format(frame.low)} to ${format(frame.high)} ${suffix} · auto scale`;
    if (this.motionUnits) this.motionUnits.textContent = `Position 0–100% · speed 0–${speedMax.toFixed(0)}% travel/s`;
    this.empty.hidden = Boolean(last); this.empty.textContent = this.status.text;
    this.canvas.setAttribute('aria-label', 'Last 30 seconds, newest at right: current in mint, YES threshold dashed coral, requested script position in purple and requested speed in amber. Amber marks indicate proximity to a script reversal. Alignment is approximate; gaps indicate missing data.');
  }
}
