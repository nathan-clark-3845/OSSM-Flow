// Capability-gated relay. The ESP32 owns the 1 s / 25% YES gate, range and profiles.
// One outstanding write, with fresh state selected before each send.
export class AdaptiveDepthControl {
  constructor(root, link, controller, getDetection, { now = () => performance.now(),
    schedule = fn => setInterval(fn, 100), cancel = id => clearInterval(id) } = {}) {
    Object.assign(this, { link, controller, getDetection, now, cancel });
    this.toggle = root.querySelector('#adaptive-depth-enabled'); this.label = root.querySelector('#adaptive-depth-state');
    this.down = root.querySelector('#adaptive-depth-down'); this.up = root.querySelector('#adaptive-depth-up');
    this.downValue = root.querySelector('#adaptive-depth-down-value'); this.upValue = root.querySelector('#adaptive-depth-up-value');
    this.downMs = 5000; this.upMs = 8000;
    for (const [slider, name] of [[this.down, 'downMs'], [this.up, 'upMs']]) {
      slider.oninput = () => {
        const ms = Math.round(Number(slider.value) * 1000);
        if (!Number.isFinite(ms) || ms < 1000 || ms > 30000) return;
        this[name] = ms; this.render(); void this.pump();
      };
    }
    this.supported = false; this.generation = 0; this.lastKey = null; this.lastAt = -Infinity; this.inflight = false;
    this.telemetry = null; this.error = null;
    this.toggle.onchange = () => { this.error = null; this.render(); void this.pump(); };
    link.addEventListener('connected', event => {
      ++this.generation; this.supported = event.detail.adaptiveDepth >= 3; this.toggle.checked = false;
      this.lastKey = null; this.telemetry = null; this.error = null; this.render();
    });
    for (const type of ['disconnected', 'fault']) link.addEventListener(type, () => {
      ++this.generation; this.supported = false; this.toggle.checked = false; this.lastKey = null; this.telemetry = null; this.render();
    });
    link.addEventListener('current', event => {
      const s = event.detail;
      if (s.valid && Number.isInteger(s.adaptiveState) && s.adaptiveState >= 0 && s.adaptiveState <= 3
        && Number.isFinite(s.adaptiveMin) && Number.isFinite(s.adaptiveMax)
        && s.adaptiveMin >= 0 && s.adaptiveMax <= 100 && s.adaptiveMin <= s.adaptiveMax) {
        this.telemetry = { phase: s.adaptiveState, min: s.adaptiveMin, max: s.adaptiveMax,
          scale: Number.isFinite(s.adaptiveScale) && s.adaptiveScale >= 0.0999 && s.adaptiveScale <= 1 ? s.adaptiveScale : null,
          duty: Number.isFinite(s.resistanceDuty) && s.resistanceDuty >= 0 && s.resistanceDuty <= 1 ? s.resistanceDuty : null,
          at: this.now() };
      }
      void this.pump();
    });
    this.timer = schedule(() => { void this.pump(); this.render(); }); this.render();
  }
  desired() {
    const enabled = this.toggle.checked && this.controller.wanted && this.controller.mode === 'playing'
      && !this.controller.media.paused && this.controller.ready();
    const command = { action: 'setAdaptiveDepth', enabled: Boolean(enabled), downMs: this.downMs, upMs: this.upMs };
    const detection = this.getDetection(this.now());
    if (enabled && typeof detection?.detected === 'boolean') command.detected = detection.detected;
    // Omitted detected means unknown: retain reduction instead of widening on
    // lost readings, monitor off or a baseline reset.
    return command;
  }
  async pump() {
    if (this.inflight || !this.supported || !this.link.connected) return;
    const command = this.desired(), key = JSON.stringify(command), at = this.now();
    if (this.lastKey === null && !command.enabled) return;
    if (key === this.lastKey && (!command.enabled || at - this.lastAt < 200)) return;
    const generation = this.generation; this.inflight = true;
    try {
      const accepted = await this.link.send([command], true);
      if (generation === this.generation && accepted !== false) { this.lastKey = key; this.lastAt = at; }
    } catch (error) {
      if (generation === this.generation) {
        this.error = error.message; this.toggle.checked = false;
        await this.controller.pause('Adaptive depth command failed · ' + error.message);
      }
    } finally { this.inflight = false; this.render(); }
  }
  effectiveRange() {
    return this.telemetry && this.now() - this.telemetry.at <= 600 && this.telemetry.phase !== 0
      ? { min: this.telemetry.min, max: this.telemetry.max } : this.controller.range;
  }
  render() {
    this.controller.adaptiveDepthEnabled = Boolean(this.supported && this.toggle.checked);
    this.toggle.disabled = !this.supported || !this.link.connected;
    const t = this.telemetry, fresh = t && this.now() - t.at <= 600;
    this.down.value = String(this.downMs / 1000); this.up.value = String(this.upMs / 1000);
    this.downValue.textContent = `${(this.downMs / 1000).toFixed(1)} s`; this.upValue.textContent = `${(this.upMs / 1000).toFixed(1)} s`;
    const phase = fresh ? ['Normal range', 'Shortening', 'Holding', 'Growing'][t.phase] : 'Waiting for controller';
    const progress = fresh ? `${t.scale !== null ? ` · stroke ${Math.round(t.scale * 100)}%` : ''}${t.duty !== null ? ` · YES ${Math.round(t.duty * 100)}% / 1 s valid` : ' · learning 1 s of YES/NO'}` : '';
    this.label.textContent = this.error || (!this.link.connected ? 'Connect OSSM to enable'
      : !this.supported ? 'Firmware update required'
      : this.toggle.checked || (fresh && t.phase !== 0)
        ? `${phase}${progress}` : 'Off');
  }
  destroy() { this.cancel(this.timer); }
}
