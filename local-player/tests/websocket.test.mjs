import test from 'node:test';
import assert from 'node:assert/strict';
import { WebSocketLink } from '../websocket.mjs';
import { DeviceLink } from '../device-link.mjs';

globalThis.CustomEvent ??= class extends Event { constructor(type, options) { super(type); this.detail = options.detail; } };
const flush = () => new Promise(resolve => setImmediate(resolve));
const version = { action:'version', api:'2.0', firmware:'2.0.4-bluetooth', endMarginMm:10,
  bluetoothFraming:1, bluetoothWriteBytes:244, rejected:0, motorFaults:0 };
function setup({ ready = version, error = null, hold = false } = {}) {
  const commands = [], sockets = [], events = []; let held = null;
  class Socket {
    constructor(url, protocols) {
      assert.equal(url, 'ws://127.0.0.1:8765/__bridge');
      assert.deepEqual(protocols, ['ossm-' + 'a'.repeat(32)]);
      this.readyState = 0; sockets.push(this);
      queueMicrotask(() => {
        this.readyState = 1; this.onopen();
        queueMicrotask(() => this.message(error ? {type:'error',message:error} : {type:'ready',version:ready}));
      });
    }
    message(value) { this.onmessage?.({ data:JSON.stringify(value) }); }
    send(text) {
      const message = JSON.parse(text);
      events.push(message);
      if (message.type !== 'commands') return;
      commands.push(message.commands);
      const ack = () => this.message({type:'ack',id:message.id,ok:true});
      if (hold && message.commands[0].action === 'move') held = ack;
      else {
        queueMicrotask(ack);
        if (message.commands.some(c => c.action === 'home')) queueMicrotask(() => this.message({type:'reply',replies:[{action:'home',success:true}]}));
      }
    }
    close() { this.readyState = 3; this.onclose?.(); }
  }
  return { commands, sockets, events, release:() => held?.(), link:new WebSocketLink({ Socket,
    fetchSession:async () => 'a'.repeat(32), base:'http://127.0.0.1:8765/' }) };
}

test('WebSocket bridge works without browser Bluetooth, validates firmware and acknowledges commands', async () => {
  const mock = setup();
  try {
    await mock.link.connect(); assert.equal(mock.link.connected, true);
    await mock.link.home();
    await mock.link.send([{action:'move',position:20,time:2000,replace:true}], true);
    assert.equal(mock.commands.at(-1)[0].time, 2000);
  } finally { await mock.link.close(); }
  assert.equal(mock.commands.at(-1)[0].action, 'disable');
  assert.equal(mock.sockets[0].readyState, 3);
});

test('bridge startup errors are surfaced and leave no live socket', async () => {
  for (const options of [{error:'OSSM not found'}, {ready:{...version, bluetoothFraming:0}}, {ready:{...version,rejected:undefined}}]) {
    const mock = setup(options);
    const expected = options.error ? /OSSM not found/ : options.ready.bluetoothFraming === 0 ? /firmware/ : /diagnostics/;
    await assert.rejects(mock.link.connect(), expected);
    assert.equal(mock.link.connected, false); assert.equal(mock.sockets[0].readyState, 3);
  }
});

test('bridge Stop discards unsent targets while preserving native durations', async () => {
  const mock = setup({hold:true});
  try {
    await mock.link.connect();
    const first = mock.link.send([{action:'move',position:10,time:900}], true);
    const stale = mock.link.send([{action:'move',position:99,time:40}], true);
    const stop = mock.link.stop(); mock.release();
    await first; assert.equal(await stale, false); await stop;
    assert.deepEqual(mock.commands.map(c => c[0].action), ['move','stop']);
    assert.equal(mock.commands[0][0].time, 900);
  } finally { await mock.link.close(); }
});

test('bridge disconnect and increasing motor fault counters stop the link without reconnecting', async () => {
  for (const disconnect of [true,false]) {
    const mock = setup(); let faults = 0;
    mock.link.addEventListener('fault', () => ++faults);
    await mock.link.connect();
    if (disconnect) mock.sockets[0].close();
    else mock.sockets[0].message({type:'reply',replies:[{...version,motorFaults:1}]});
    await flush(); await flush();
    assert.equal(faults, 1); assert.equal(mock.link.connected, false); assert.equal(mock.sockets.length, 1);
    if (!disconnect) assert.match(mock.events.find(e => e.type === 'clientFault').message, /control fault/);
  }
});

test('DeviceLink supports the WebSocket choice and prevents a second concurrent transport', async () => {
  const mock = setup(), device = new DeviceLink(kind => { assert.equal(kind,'websocket'); return mock.link; });
  await device.connect('websocket');
  assert.equal(device.label, 'WebSocket → Bluetooth');
  await assert.rejects(device.connect('bluetooth'), /Disconnect/);
  await device.close(); assert.equal(device.connected, false);
});

test('closing a wireless link rejects new home and move commands while disable drains', async () => {
  const mock = setup({hold:true});
  await mock.link.connect();
  const writing = mock.link.send([{action:'move',position:10,time:900}],true);
  const closing = mock.link.close();
  await assert.rejects(mock.link.home(), /connection/);
  await assert.rejects(mock.link.send([{action:'move',position:99,time:10}],true), /closing/);
  mock.release(); await writing; await closing;
  assert.deepEqual(mock.commands.map(c => c[0].action), ['move','disable']);
});
