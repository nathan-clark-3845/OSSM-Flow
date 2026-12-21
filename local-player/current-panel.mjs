import { CurrentReadings, validCurrentSample } from './current-readings.mjs';

export class CurrentPanel {
  constructor(root, link, context, history = null, { now = () => performance.now(),
    schedule = fn => setInterval(fn, 250) } = {}) {
    this.now = now; this.request = 0; this.pendingRequest = null; this.lastRequestAt = -Infinity;
    this.history = history;
    this.link = link; this.context = context; this.readings = new CurrentReadings();
    const find = id => root.querySelector('#' + id);
    this.toggle = find('current-enabled'); this.zero = find('current-zero');
    this.signal = find('current-signal'); this.delta = find('current-delta');
    this.state = find('current-state'); this.count = find('current-count');
    this.toggle.onchange = () => void this.enable(this.toggle.checked);
    this.zero.onclick = () => {
      if (!this.context().active && this.readings.setReference()) {
        if (this.history) { this.history.buffer.clear(); this.history.buffer.reference = this.readings.reference; this.history.draw(); }
      }
      this.render();
    };
    link.addEventListener('commands-sent', event => {
      for (const command of event.detail.commands) {
        if (command.action === 'stop') this.history?.setCapturing(false);
        if (command.action === 'startStreaming') this.history?.setCapturing(true);
      }
      if (event.detail.commands.some(c => ['home', 'disable', 'setPhysicalTravel'].includes(c.action))) {
        this.history?.resetDetector();
      }
    });
    link.addEventListener('connected', event => {
      this.generation = (this.generation || 0) + 1;
      this.pendingRequest = null;
      this.readings.reset(); this.history?.resetSession(); this.supported = event.detail.currentMonitor === 1; this.error = null;
      if (this.supported) void this.enable(true); else this.render();
    });
    const disconnected = () => {
      this.generation = (this.generation || 0) + 1; this.supported = this.enabled = false;
      this.pendingRequest = null;
      this.history?.resetDetector();
      this.error = null; this.readings.latest = null; this.readings.reference = null; this.render();
    };
    link.addEventListener('disconnected', disconnected); link.addEventListener('fault', disconnected);
    link.addEventListener('current', event => {
      if (!this.enabled || !validCurrentSample(event.detail)) return;
      const now = this.now();
      const analysis = this.history?.analysisFor(event.detail, now);
      if (this.enabled && this.readings.accept(event.detail, now)) {
        this.history?.add(this.readings.latest, this.readings.reference, analysis); this.render();
      }
    });
    this.timer = schedule(() => this.refresh());
    this.render();
  }
  async enable(value) {
    if (!this.supported || !this.link.connected) return;
    this.enabled = value; this.error = null; this.readings.latest = null;
    this.history?.detector.abandon();
    this.readings.stationarySince = null; this.readings.reference = null; this.render();
    await this.requestMonitoring(value);
  }
  refresh() {
    // A control disconnect can clear firmware monitoring while USB stays open.
    // Re-arm observation only; never queue repeated requests behind a slow write.
    if (this.supported && this.enabled && this.link.connected && !this.error
      && this.pendingRequest === null && !this.readings.fresh(this.now())
      && this.now() - this.lastRequestAt >= 3000) void this.requestMonitoring(true);
    this.render();
  }
  async requestMonitoring(value) {
    const generation = this.generation, request = ++this.request;
    this.pendingRequest = request; this.lastRequestAt = this.now();
    try {
      const accepted = await this.link.send([{ action: 'monitorCurrent', enabled: value }]);
      if (generation === this.generation && request === this.pendingRequest && accepted === false) {
        this.enabled = false; this.error = 'Monitoring request cancelled. Toggle monitoring to retry.';
      }
    } catch (error) {
      if (generation === this.generation && request === this.pendingRequest) { this.enabled = false; this.error = error.message; }
    } finally {
      if (request === this.pendingRequest) this.pendingRequest = null;
    }
    this.render();
  }
  render() {
    const fresh = this.enabled && this.readings.fresh(this.now());
    const sample = this.readings.latest;
    this.toggle.checked = Boolean(this.enabled); this.toggle.disabled = !this.supported;
    this.zero.disabled = !this.enabled || Boolean(this.context().active) || !this.readings.canReference();
    this.count.textContent = `${this.readings.count.toLocaleString()} readings`;
    this.signal.value = fresh && sample.valid ? `Raw ${sample.adc} · filtered ${sample.ema.toFixed(1)} / 4095` : '—';
    const delta = this.enabled ? this.readings.delta() : null;
    this.delta.value = delta === null ? '—' : `${delta >= 0 ? '+' : ''}${delta.toFixed(2)} pp`;
    this.state.textContent = this.error || (!this.link.connected ? 'Connect OSSM to monitor current.'
      : !this.supported ? 'Firmware update required for current monitoring.'
      : !this.enabled ? 'Monitoring off.'
      : !fresh ? 'Waiting for fresh readings…'
      : !sample.valid ? 'Homing · current monitoring suspended.'
      : sample.pos === null ? 'Home the OSSM, then set an idle reference while stopped.'
      : sample.moving ? 'Moving · speed and reversals also affect this signal.'
      : this.readings.reference === null ? 'Stopped · set an idle reference after the reading settles.'
      : 'Stopped · idle reference set.');
    this.history?.setStatus({ text: this.state.textContent, sample: fresh && sample.valid ? sample : null });
  }
}
