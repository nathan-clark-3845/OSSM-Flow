import { SerialLink } from './serial.mjs';
import { BluetoothLink } from './bluetooth.mjs';
import { WebSocketLink } from './websocket.mjs';

export class DeviceLink extends EventTarget {
  constructor(factory = kind => kind === 'websocket' ? new WebSocketLink() : kind === 'bluetooth' ? new BluetoothLink() : new SerialLink()) {
    super(); this.factory = factory; this.current = null; this.kind = 'usb';
  }
  get connected() { return this.current?.connected || false; }
  get label() { return this.kind === 'websocket' ? 'WebSocket → Bluetooth' : this.kind === 'bluetooth' ? 'Bluetooth' : 'USB'; }
  async connect(kind = 'usb') {
    if (!['usb', 'bluetooth', 'websocket'].includes(kind)) throw Error('Unknown connection type.');
    if (this.connected || this.connecting) throw Error('Disconnect the current device first.');
    this.connecting = true;
    this.kind = kind;
    const current = this.factory(kind); this.current = current;
    for (const type of ['connected', 'disconnected', 'fault', 'diagnostic', 'current', 'commands-sent']) {
      current.addEventListener(type, event => {
        if (this.current === current) this.dispatchEvent(new CustomEvent(type, { detail: event.detail }));
      });
    }
    try { return await current.connect(); } finally { this.connecting = false; }
  }
  send(...args) { return this.current ? this.current.send(...args) : Promise.reject(Error('OSSM is disconnected.')); }
  stop(...args) { return this.current?.stop(...args) || Promise.resolve(false); }
  home() { return this.current ? this.current.home() : Promise.reject(Error('Connect the OSSM first.')); }
  close() { return this.current?.close() || Promise.resolve(); }
}
