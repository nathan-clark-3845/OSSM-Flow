import { intensityTimeline, intensityAt, intensityPeaks, intensityColor } from './intensity.mjs';

export class Heatmap {
  constructor(root, clock) {
    this.root = root; this.clock = clock;
    this.canvas = root.querySelector('canvas');
    this.cursor = root.querySelector('.intensity-cursor');
    this.scale = 1; this.time = 0;
    this.observer = new ResizeObserver(() => this.draw());
    this.observer.observe(this.canvas);
    this.canvas.addEventListener('pointermove', event => {
      if (!this.timeline) return;
      const rect = this.canvas.getBoundingClientRect();
      const time = Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width)) * this.durationMs;
      const value = intensityAt(this.timeline, time) * this.scale;
      this.canvas.title = `${this.clock(time / 1000)} · ${value.toFixed(2)} full strokes/s equivalent (1 s average)`;
    });
  }

  update(actions, durationSeconds, rate) {
    const durationMs = durationSeconds * 1000;
    if (actions !== this.actions || durationMs !== this.durationMs) {
      this.actions = actions; this.durationMs = durationMs;
      this.timeline = intensityTimeline(actions, durationMs);
      this.peaks = null;
    }
    this.scale = Math.abs(rate);
    this.root.hidden = !this.timeline;
    this.draw();
  }

  setTime(seconds) {
    this.time = seconds;
    const fraction = this.timeline ? Math.max(0, Math.min(1, seconds * 1000 / this.durationMs)) : 0;
    this.cursor.style.left = `${fraction * 100}%`;
  }

  draw() {
    if (!this.timeline || this.root.hidden) return;
    const width = Math.round(this.canvas.getBoundingClientRect().width * (window.devicePixelRatio || 1));
    if (!width) return;
    if (!this.peaks || this.peaks.length !== width) this.peaks = intensityPeaks(this.timeline, width);
    this.canvas.width = width; this.canvas.height = 12;
    const context = this.canvas.getContext('2d');
    for (let x = 0; x < width; x++) {
      context.fillStyle = intensityColor(this.peaks[x] * this.scale);
      context.fillRect(x, 0, 1, 12);
    }
    this.setTime(this.time);
  }
}
