import { CommandQueue } from './core.mjs';

export class SerialLink extends EventTarget {
  constructor(serial = globalThis.navigator?.serial) {
    super(); this.serial = serial; this.connected = false; this.closing = false;
    this.port = null; this.waiters = new Map(); this.lastReceived = 0;
    this.diagnostic = null; this.homePending = false;
    this.failure = null;
  }
  emit(type, detail) { this.dispatchEvent(new CustomEvent(type, { detail })); }
  createQueue(write) {
    return new CommandQueue(write, (commands, sentAt) => this.emit('commands-sent', {
      commands: commands.map(command => ({ ...command })), sentAt,
    }));
  }
  async connect() {
    if (!this.serial) throw Error('USB control needs Chrome or Edge. Video playback still works here.');
    // The picker must be invoked directly from the user's Connect gesture.
    const port = await this.serial.requestPort();
    try {
      this.closing = false; this.initializing = true; this.diagnostic = null; this.failure = null; this.lastReceived = performance.now();
      await port.open({ baudRate: 115200 }); this.port = port;
      await port.setSignals({ dataTerminalReady: false, requestToSend: false });
      this.writer = port.writable.getWriter();
      this.queue = this.createQueue(commands => this.writer.write(new TextEncoder().encode(JSON.stringify(commands) + '\n')));
      this.connected = true; this.readTask = this.readLoop();
      const version = this.waitFor('version', 6000);
      const retry = setInterval(() => {
        void this.send([{ action: 'disable' }, { action: 'version' }]).catch(() => {});
      }, 500);
      let reply;
      try {
        await this.queue.send([{ action: 'disable' }, { action: 'version' }]);
        reply = await version;
      } finally { clearInterval(retry); }
      if (reply.api !== '2.0') throw Error('This player requires OSSM command API 2.0.');
      this.initializing = false;
      this.heartbeat = setInterval(() => {
        if (!this.connected || this.closing) return;
        if (performance.now() - this.lastReceived > 12000) {
          void this.fail(Error('OSSM stopped responding. Use the motor-power cutoff if needed.'));
        } else {
          void this.send([{ action: 'version' }]).catch(error => this.fail(error));
        }
      }, 3000);
      this.emit('connected', reply);
    } catch (error) { await this.close(); throw this.failure || error; }
  }
  waitFor(action, timeout) {
    const promise = new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.waiters.delete(action); reject(Error(`${action} reply timed out.`)); }, timeout);
      this.waiters.set(action, {
        resolve: value => { clearTimeout(timer); this.waiters.delete(action); resolve(value); },
        reject: error => { clearTimeout(timer); this.waiters.delete(action); reject(error); },
      });
    });
    // A write failure can close the port before its corresponding await begins.
    promise.catch(() => {});
    return promise;
  }
  send(commands, motion = false) {
    if (this.closing || !this.connected || !this.queue) return Promise.reject(Error('OSSM is disconnected or closing.'));
    return this.queue.send(commands, motion);
  }
  stop(disable = false) {
    this.homeEpoch = (this.homeEpoch || 0) + 1;
    if (this.homePending) {
      this.homePending = false;
      this.waiters.get('home')?.reject(new DOMException('Homing cancelled.', 'AbortError'));
    }
    return this.connected && this.queue ? this.queue.stop(disable) : Promise.resolve(false);
  }
  async home() {
    if (this.closing || !this.connected || this.initializing) throw Error('Wait for the OSSM connection to finish before homing.');
    // A user Stop while this first write is pending must prevent a later home.
    const stopped = this.stop();
    const epoch = this.homeEpoch;
    await stopped;
    if (epoch !== this.homeEpoch || this.closing || !this.connected) throw new DOMException('Homing cancelled.', 'AbortError');
    this.homePending = true;
    const result = this.waitFor('home', 65000);
    try {
      await this.send([{ action: 'home', type: 'sensorless' }]);
      const reply = await result;
      if (!reply.success) throw Error('Homing failed. Check the mechanism before trying again.');
      return reply;
    } catch (error) {
      if (error.name !== 'AbortError') await this.stop(true);
      throw error;
    } finally { this.homePending = false; }
  }
  async readLoop() {
    let buffer = ''; const decoder = new TextDecoder();
    try {
      this.reader = this.port.readable.getReader();
      while (this.connected && !this.closing) {
        const { value, done } = await this.reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        if (buffer.length > 8192) throw Error('Unexpected serial output.');
        let newline;
        while ((newline = buffer.indexOf('\n')) !== -1) {
          const line = buffer.slice(0, newline).trim(); buffer = buffer.slice(newline + 1);
          if (line) this.receive(line);
        }
      }
      if (!this.closing) throw Error('USB connection closed.');
    } catch (error) { if (!this.closing) void this.fail(error); }
    finally { this.reader?.releaseLock(); this.reader = null; }
  }
  receive(line) {
    if (/rst:|Guru Meditation|Brownout|abort\(\) was called|^Servo initialized/i.test(line)) {
      if (this.initializing && /rst:|^Servo initialized/i.test(line)) return;
      throw Error('The controller restarted. Reconnect and home again.');
    }
    const diagnostic = /heap=(\d+) largest=(\d+) min=(\d+) received=(\d+) executed=(\d+) rejected=(\d+) motorFaults=(\d+)/.exec(line);
    if (diagnostic) {
      const values = diagnostic.slice(1).map(Number);
      const previous = this.diagnostic;
      this.diagnostic = { heap: values[0], largest: values[1], min: values[2], received: values[3], executed: values[4], rejected: values[5], motorFaults: values[6] };
      this.lastReceived = performance.now();
      console.info('[OSSM]', this.diagnostic);
      this.emit('diagnostic', this.diagnostic);
      if (previous && (values[5] > previous.rejected || values[6] > previous.motorFaults)) {
        throw Error('OSSM reported a control fault. Home again before playback.');
      }
    }
    let replies;
    try { replies = JSON.parse(line); } catch { return; }
    if (!Array.isArray(replies)) return;
    this.lastReceived = performance.now();
    for (const reply of replies) {
      if (reply && typeof reply.action === 'string') {
        this.waiters.get(reply.action)?.resolve(reply);
        if (reply.action === 'current') this.emit('current', reply);
      }
    }
  }
  async fail(error) {
    if (this.closing || !this.connected) return;
    this.failure = error;
    this.emit('fault', error);
    await this.close();
  }
  async close() {
    if (this.closing) return;
    this.closing = true; clearInterval(this.heartbeat);
    try { await this.stop(true); } catch { /* A failed USB link may not accept stop. */ }
    this.connected = false;
    for (const waiter of [...this.waiters.values()]) waiter.reject(this.failure || Error('OSSM disconnected.'));
    try { await this.reader?.cancel(); } catch { /* Port may already have gone. */ }
    try { await this.readTask; } catch { /* Read failures are already reported. */ }
    try { this.writer?.releaseLock(); } catch { /* Already released. */ }
    try { await this.port?.close(); } catch { /* Device removal closes it. */ }
    this.port = null; this.queue = null; this.writer = null;
    this.emit('disconnected');
  }
}
