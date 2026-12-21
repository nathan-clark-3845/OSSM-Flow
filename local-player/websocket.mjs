import { BluetoothLink } from './bluetooth.mjs';

// Firefox uses a same-origin WebSocket; Python owns the Bluetooth radio.
// Reuse the direct Bluetooth link's reply validation and motion backpressure.
export class WebSocketLink extends BluetoothLink {
  constructor({ Socket = globalThis.WebSocket, fetchSession = async () => {
    const response = await fetch('./__session', { cache: 'no-store', signal: AbortSignal.timeout(1500) });
    if (!response.ok) throw Error('Restart the player using Start Player.bat.');
    return (await response.json()).id;
  }, base = globalThis.location?.href } = {}) {
    super(null); Object.assign(this, { Socket, fetchSession, base });
    this.acks = new Map(); this.nextId = 0;
  }
  async connect() {
    this.closing = false; this.initializing = true; this.diagnostic = null; this.failure = null;
    this.lastReceived = performance.now();
    try {
      const session = await this.fetchSession();
      if (!/^[a-f0-9]{32}$/.test(session)) throw Error('Invalid player session. Restart Start Player.bat.');
      const url = new URL('./__bridge', this.base); url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
      this.socket = new this.Socket(url.href, ['ossm-' + session]);
      const ready = this.waitFor('bridge-ready', 40000);
      const opened = new Promise((resolve, reject) => {
        const timeout = setTimeout(() => reject(Error('Local WebSocket connection timed out. Restart Start Player.bat.')), 5000);
        this.socket.onopen = () => { clearTimeout(timeout); resolve(); };
        this.socket.onerror = () => { clearTimeout(timeout); reject(Error('WebSocket unavailable. Restart the server with Start Player.bat.')); };
      });
      this.socket.onmessage = event => {
        try {
          const message = JSON.parse(event.data);
          if (message.type === 'error') throw Error(message.message || 'Wireless bridge failed.');
          if (message.type === 'ready') {
            if (message.version?.api !== '2.0' || message.version.bluetoothFraming !== 1) throw Error('Bluetooth firmware update required.');
            this.receive(JSON.stringify([message.version]));
            this.waiters.get('bridge-ready')?.resolve(message.version);
          } else if (message.type === 'reply') this.receive(JSON.stringify(message.replies));
          else if (message.type === 'ack') this.acks.get(message.id)?.resolve(message.ok);
        } catch (error) { void this.fail(error); }
      };
      this.socket.onclose = () => {
        if (!this.closing) void this.fail(Error('WebSocket disconnected. Reconnect and home again.'));
      };
      await opened;
      this.connected = true;
      this.queue = this.createQueue(commands => this.writeSocket(commands));
      this.ping = setInterval(() => {
        try { if (this.socket?.readyState === 1) this.socket.send('{"type":"ping"}'); }
        catch (error) { void this.fail(error); }
      }, 1000);
      const reply = await ready;
      this.initializing = false;
      this.heartbeat = setInterval(() => {
        if (!this.connected || this.closing) return;
        if (performance.now() - this.lastReceived > 12000) void this.fail(Error('OSSM stopped responding. Reconnect and home again.'));
        else void this.send([{ action: 'version' }]).catch(error => this.fail(error));
      }, 3000);
      this.emit('connected', reply);
    } catch (error) { await this.close(); throw this.failure || error; }
  }
  writeSocket(commands) {
    if (this.socket?.readyState !== 1) return Promise.reject(Error('WebSocket is disconnected.'));
    const id = ++this.nextId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.acks.delete(id);
        const error = Error('Wireless command acknowledgement timed out.');
        reject(error); if (!this.closing) void this.fail(error);
      }, 5000);
      const finish = callback => value => { clearTimeout(timer); this.acks.delete(id); callback(value); };
      this.acks.set(id, { resolve: finish(resolve), reject: finish(reject) });
      try { this.socket.send(JSON.stringify({ type: 'commands', id, commands })); }
      catch (error) { this.acks.get(id)?.reject(error); if (!this.closing) void this.fail(error); }
    });
  }
  async fail(error) {
    if (!this.closing && this.socket?.readyState === 1) {
      try { this.socket.send(JSON.stringify({ type: 'clientFault', message: error.message })); }
      catch { /* The server may already have disappeared. */ }
    }
    return super.fail(error);
  }
  async close() {
    if (this.closing) return;
    this.closing = true; clearInterval(this.heartbeat); clearInterval(this.ping);
    // Best effort disable, bounded even when the local server has gone away.
    let timer;
    try { await Promise.race([this.stop(true), new Promise(resolve => { timer = setTimeout(resolve, 2500); })]); }
    catch { /* Bridge disconnect also invalidates home in the firmware. */ }
    finally { clearTimeout(timer); }
    this.connected = false;
    for (const waiter of [...this.waiters.values()]) waiter.reject(this.failure || Error('OSSM disconnected.'));
    for (const ack of [...this.acks.values()]) ack.reject(this.failure || Error('OSSM disconnected.'));
    if (this.socket) {
      this.socket.onclose = this.socket.onmessage = this.socket.onerror = this.socket.onopen = null;
      this.socket.close(); this.socket = null;
    }
    this.queue = null; this.emit('disconnected');
  }
}
