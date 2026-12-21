async function probeServer() {
  const response = await fetch('./__session', { cache: 'no-store', signal: AbortSignal.timeout(1500) });
  if (!response.ok) throw Error('Player server unavailable.');
  return (await response.json()).id;
}

// Each terminal owns a unique session. A restarted server cannot silently
// revive a page that was connected to the old process.
export class ServerWatch {
  constructor({ onReady = () => {}, onClosed, probe = probeServer,
    schedule = (fn, ms) => globalThis.setTimeout(fn, ms), cancel = id => globalThis.clearTimeout(id) }) {
    Object.assign(this, { onReady, onClosed, probe, schedule, cancel });
    this.epoch = 0; this.active = false; this.session = null; this.timer = null;
  }
  start() {
    if (this.active) return;
    this.active = true; this.session = null;
    void this.check(++this.epoch);
  }
  stop() {
    this.active = false; ++this.epoch;
    if (this.timer !== null) this.cancel(this.timer);
    this.timer = null;
  }
  async check(epoch) {
    try {
      const session = await this.probe();
      if (!this.active || epoch !== this.epoch) return;
      if (typeof session !== 'string' || !/^[0-9a-f]{32}$/.test(session)
        || (this.session !== null && this.session !== session)) throw Error('Player server session ended.');
      const first = this.session === null;
      this.session = session;
      if (first) this.onReady();
    } catch {
      if (!this.active || epoch !== this.epoch) return;
      this.stop();
      this.onClosed();
      return;
    }
    if (this.active && epoch === this.epoch) this.timer = this.schedule(() => this.check(epoch), 1000);
  }
}
