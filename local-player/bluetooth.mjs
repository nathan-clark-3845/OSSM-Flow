import { SerialLink } from './serial.mjs';

export const OSSM_SERVICE = 'e5560000-6a2d-436f-a43d-82eab88dcefd';
export const OSSM_CONTROL = 'e5560001-6a2d-436f-a43d-82eab88dcefd';

async function bounded(promise, milliseconds = 2500) {
  let timer;
  try {
    return await Promise.race([promise, new Promise((_, reject) => {
      timer = setTimeout(() => reject(Error('Bluetooth operation timed out.')), milliseconds);
    })]);
  } finally { clearTimeout(timer); }
}

export class ReplyFramer {
  constructor(receive) { this.receive = receive; this.decoder = new TextDecoder(); this.text = ''; this.depth = 0; this.quoted = false; this.escaped = false; }
  feed(bytes) {
    for (const char of this.decoder.decode(bytes, { stream: true })) {
      if (!this.depth) {
        if (/\s/.test(char)) continue;
        if (char !== '[') throw Error('Unexpected Bluetooth reply.');
        this.text = ''; this.quoted = this.escaped = false;
      }
      this.text += char;
      if (this.text.length > 4096) throw Error('Bluetooth reply is too large.');
      if (this.quoted) {
        if (this.escaped) this.escaped = false;
        else if (char === '\\') this.escaped = true;
        else if (char === '"') this.quoted = false;
      } else if (char === '"') this.quoted = true;
      else if (char === '[' || char === '{') ++this.depth;
      else if (char === ']' || char === '}') {
        if (--this.depth === 0) { const complete = this.text; this.text = ''; this.receive(complete); }
      }
    }
  }
}

// Reuse command queue, homing waiters, stop semantics and fault handling from
// the USB link. Only connection setup, GATT I/O and cleanup differ.
export class BluetoothLink extends SerialLink {
  constructor(bluetooth = globalThis.navigator?.bluetooth) {
    super(null); this.bluetooth = bluetooth; this.device = null; this.characteristic = null; this.generation = 0; this.writeBytes = 20;
    this.onDisconnected = () => { if (!this.closing) void this.fail(Error('Bluetooth disconnected. Reconnect and home again.')); };
    this.onNotification = event => {
      try { this.framer.feed(event.target.value); } catch (error) { void this.fail(error); }
    };
  }
  async connect() {
    if (!this.bluetooth) throw Error('Bluetooth control needs a browser with Web Bluetooth, such as Chrome or Edge.');
    // Keep the device picker directly in the user's click gesture.
    const device = await this.bluetooth.requestDevice({ filters: [{ services: [OSSM_SERVICE] }] });
    try {
      this.closing = false; this.initializing = true; this.diagnostic = null; this.failure = null;
      this.writeBytes = 20;
      this.lastReceived = performance.now(); this.device = device;
      this.framer = new ReplyFramer(text => this.receive(text));
      device.addEventListener('gattserverdisconnected', this.onDisconnected);
      const server = await bounded(device.gatt.connect(), 10000);
      const service = await bounded(server.getPrimaryService(OSSM_SERVICE));
      this.characteristic = await bounded(service.getCharacteristic(OSSM_CONTROL));
      this.characteristic.addEventListener('characteristicvaluechanged', this.onNotification);
      await bounded(this.characteristic.startNotifications());
      if (!device.gatt.connected) throw Error('Bluetooth disconnected during setup.');
      const generation = ++this.generation;
      this.queue = this.createQueue(commands => this.write(commands, generation));
      this.connected = true;
      const version = this.waitFor('version', 7000);
      await this.send([{ action: 'disable' }, { action: 'version' }]);
      const reply = await version;
      if (reply.api !== '2.0' || reply.bluetoothFraming !== 1) throw Error('Install the Bluetooth firmware update before using this player wirelessly.');
      this.initializing = false;
      this.heartbeat = setInterval(() => {
        if (!this.connected || this.closing) return;
        if (performance.now() - this.lastReceived > 12000) {
          void this.fail(Error('OSSM stopped responding over Bluetooth. Use the motor-power cutoff if needed.'));
        } else void this.send([{ action: 'version' }]).catch(error => this.fail(error));
      }, 3000);
      this.emit('connected', reply);
    } catch (error) { await this.close(); throw this.failure || error; }
  }
  async write(commands, generation) {
    const bytes = new TextEncoder().encode(JSON.stringify(commands));
    if (bytes.length > 2048) throw Error('Bluetooth command is too large.');
    try {
      // Start with the minimum MTU, then use the payload reported by the
      // firmware to avoid fragmenting normal position targets unnecessarily.
      const payload = this.writeBytes;
      for (let offset = 0; offset < bytes.length; offset += payload) {
        if (!this.connected || generation !== this.generation || !this.device.gatt.connected) throw Error('Bluetooth is disconnected.');
        await bounded(this.characteristic.writeValueWithResponse(bytes.subarray(offset, offset + payload)));
      }
    } catch (error) { if (!this.closing) void this.fail(error); throw error; }
  }
  send(commands, motion = false) {
    if (motion && this.queue?.pending.length >= 4) {
      const error = Error('Bluetooth cannot keep up with this stream. Playback stopped to avoid delayed motion.');
      void this.fail(error); return Promise.reject(error);
    }
    return super.send(commands, motion);
  }
  receive(text) {
    const replies = JSON.parse(text);
    if (!Array.isArray(replies)) throw Error('Unexpected Bluetooth reply.');
    for (const reply of replies) {
      if (reply?.action !== 'version') continue;
      if (Number.isInteger(reply.bluetoothWriteBytes) && reply.bluetoothWriteBytes >= 20 && reply.bluetoothWriteBytes <= 512) {
        this.writeBytes = reply.bluetoothWriteBytes;
      }
      if (!Number.isInteger(reply.rejected) || !Number.isInteger(reply.motorFaults)) throw Error('Bluetooth firmware diagnostics are missing.');
      const previous = this.diagnostic;
      this.diagnostic = { heap: reply.heap, largest: reply.largest, received: reply.received,
        executed: reply.executed, rejected: reply.rejected, motorFaults: reply.motorFaults };
      this.emit('diagnostic', this.diagnostic);
      if (previous && (reply.rejected > previous.rejected || reply.motorFaults > previous.motorFaults)) throw Error('OSSM reported a Bluetooth control fault. Reconnect and home again.');
    }
    super.receive(text);
  }
  async close() {
    if (this.closing) return;
    this.closing = true; clearInterval(this.heartbeat);
    try { await bounded(this.stop(true)); } catch { /* A broken radio cannot deliver disable. */ }
    this.connected = false; ++this.generation;
    for (const waiter of [...this.waiters.values()]) waiter.reject(this.failure || Error('OSSM disconnected.'));
    this.characteristic?.removeEventListener('characteristicvaluechanged', this.onNotification);
    this.device?.removeEventListener('gattserverdisconnected', this.onDisconnected);
    try { this.device?.gatt.disconnect(); } catch { /* Already disconnected. */ }
    this.characteristic = null; this.device = null; this.queue = null;
    this.emit('disconnected');
  }
}
