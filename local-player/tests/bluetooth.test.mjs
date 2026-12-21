import test from 'node:test';
import assert from 'node:assert/strict';
import { BluetoothLink, ReplyFramer, OSSM_SERVICE } from '../bluetooth.mjs';
import { DeviceLink } from '../device-link.mjs';

globalThis.CustomEvent ??= class extends Event { constructor(type, options) { super(type); this.detail = options.detail; } };
const flush = () => new Promise(resolve => setImmediate(resolve));
const version = { action:'version', api:'2.0', firmware:'2.0.4-bluetooth', endMarginMm:10,
  bluetoothFraming:1, bluetoothWriteBytes:20, received:1, executed:1, rejected:0, motorFaults:0, heap:180000, largest:100000 };

function mockBluetooth(reply = version) {
  const packets = [], commands = []; let buffer = '', allowedBytes = 20; const encoder = new TextEncoder();
  const characteristic = new EventTarget();
  characteristic.startNotifications = async () => characteristic;
  characteristic.notify = text => {
    const bytes = encoder.encode(text);
    for (let offset = 0; offset < bytes.length; offset += 20) {
      const chunk = bytes.slice(offset, offset + 20);
      characteristic.value = new DataView(chunk.buffer);
      characteristic.dispatchEvent(new Event('characteristicvaluechanged'));
    }
  };
  characteristic.writeValueWithResponse = async bytes => {
    assert.ok(bytes.length <= allowedBytes); packets.push([...bytes]);
    buffer += new TextDecoder().decode(bytes);
    let batch;
    try { batch = JSON.parse(buffer); } catch { return; }
    buffer = ''; commands.push(batch);
    if (batch.some(c => c.action === 'version')) {
      characteristic.notify(JSON.stringify([reply])); allowedBytes = reply.bluetoothWriteBytes || 20;
    }
    if (batch.some(c => c.action === 'home')) characteristic.notify('[{"action":"home","success":true}]');
  };
  const device = new EventTarget();
  device.gatt = { connected:false, async connect() { this.connected = true; return this; },
    async getPrimaryService(uuid) { assert.equal(uuid, OSSM_SERVICE); return { async getCharacteristic() { return characteristic; } }; },
    disconnect() { this.connected = false; device.dispatchEvent(new Event('gattserverdisconnected')); } };
  return { packets, commands, characteristic, device,
    adapter:{ async requestDevice(options) { assert.equal(options.filters[0].services[0], OSSM_SERVICE); return device; } } };
}

test('fragmented notifications handle UTF-8, quoted brackets and multiple complete replies', () => {
  const received = [], framer = new ReplyFramer(text => received.push(JSON.parse(text)));
  const one = [{ action:'version', firmware:'test ["é"]' }], two = [{ action:'home', success:true }];
  const bytes = new TextEncoder().encode(JSON.stringify(one) + JSON.stringify(two));
  for (const byte of bytes) framer.feed(Uint8Array.of(byte));
  assert.deepEqual(received, [one, two]);
  assert.throws(() => new ReplyFramer(() => {}).feed(new TextEncoder().encode('garbage')));
  assert.throws(() => new ReplyFramer(() => {}).feed(new TextEncoder().encode('[' + ' '.repeat(4096))));
});

test('Bluetooth disables on connect, reads fragmented version replies and writes acknowledged 20-byte chunks', async () => {
  const mock = mockBluetooth(), link = new BluetoothLink(mock.adapter);
  try {
    await link.connect(); assert.equal(link.connected, true);
    assert.deepEqual(mock.commands[0], [{action:'disable'},{action:'version'}]);
    await link.send([{action:'setDepth',depth:80},{action:'setStroke',stroke:60},{action:'startStreaming'},
      {action:'move',position:100,time:5000,replace:true}], true);
    assert.equal(mock.commands.at(-1).at(-1).position, 100);
    assert.ok(mock.packets.length > mock.commands.length);
    assert.equal(link.diagnostic.heap, 180000);
  } finally { await link.close(); }
  assert.equal(mock.commands.at(-1)[0].action, 'disable'); assert.equal(mock.device.gatt.connected, false);
});

test('Bluetooth homing completion is delivered through notifications', async () => {
  const mock = mockBluetooth(), link = new BluetoothLink(mock.adapter);
  try { await link.connect(); assert.equal((await link.home()).success, true); }
  finally { await link.close(); }
});

test('negotiated payload keeps a normal position target in one acknowledged GATT write', async () => {
  const mock = mockBluetooth({...version,bluetoothWriteBytes:244}), link = new BluetoothLink(mock.adapter);
  try {
    await link.connect(); const before = mock.packets.length;
    await link.send([{action:'move',position:100,time:200}],true);
    assert.equal(mock.packets.length - before, 1);
  } finally { await link.close(); }
});

test('a slow Bluetooth connection faults rather than accumulating delayed motion indefinitely', async () => {
  const mock = mockBluetooth(), link = new BluetoothLink(mock.adapter); await link.connect();
  const originalWrite = mock.characteristic.writeValueWithResponse; let release;
  mock.characteristic.writeValueWithResponse = async bytes => {
    if (!release) await new Promise(resolve => { release = resolve; });
    return originalWrite(bytes);
  };
  const disconnected = new Promise(resolve => link.addEventListener('disconnected', resolve, {once:true}));
  const pending = [];
  for (let i=0;i<5;++i) pending.push(link.send([{action:'move',position:i,time:200}],true));
  await assert.rejects(link.send([{action:'move',position:99,time:200}],true), /cannot keep up/);
  release(); await Promise.allSettled(pending); await disconnected;
  assert.equal(link.connected,false);
  assert.equal(mock.commands.at(-1)[0].action,'disable');
});

test('old firmware and missing diagnostics fail the Bluetooth handshake', async () => {
  for (const reply of [{...version,bluetoothFraming:0},{action:'version',api:'2.0'}]) {
    const mock = mockBluetooth(reply), link = new BluetoothLink(mock.adapter);
    await assert.rejects(link.connect()); await link.close();
    assert.equal(link.connected, false); assert.equal(mock.device.gatt.connected, false);
  }
});

test('Bluetooth disconnect faults the session and never reconnects automatically', async () => {
  const mock = mockBluetooth(), link = new BluetoothLink(mock.adapter);
  await link.connect(); let faults = 0;
  link.addEventListener('fault', () => ++faults);
  const disconnected = new Promise(resolve => link.addEventListener('disconnected', resolve, {once:true}));
  mock.device.gatt.disconnect(); await disconnected;
  assert.equal(faults, 1); assert.equal(link.connected, false);
});

test('a firmware rejection or motor fault over Bluetooth invalidates the session', async () => {
  const mock = mockBluetooth(), link = new BluetoothLink(mock.adapter);
  await link.connect();
  const disconnected = new Promise(resolve => link.addEventListener('disconnected', resolve, {once:true}));
  mock.characteristic.notify(JSON.stringify([{...version,rejected:1}])); await disconnected;
  assert.equal(link.connected, false);
});

test('Bluetooth Stop drops unsent stale targets while an earlier GATT write completes', async () => {
  const mock = mockBluetooth(), link = new BluetoothLink(mock.adapter); await link.connect();
  const originalWrite = mock.characteristic.writeValueWithResponse; let release;
  mock.characteristic.writeValueWithResponse = async bytes => {
    if (!release) await new Promise(resolve => { release = resolve; });
    return originalWrite(bytes);
  };
  const first = link.send([{action:'move',position:1,time:500}], true);
  const stale = link.send([{action:'move',position:2,time:500}], true);
  const stopped = link.stop(); release(); await Promise.all([first,stale,stopped]);
  assert.equal(await stale, false);
  assert.deepEqual(mock.commands.slice(1).map(batch => batch[0].position ?? batch[0].action), [1,'stop']);
  await link.close();
});

test('transport selection forwards only the active link events and keeps one connection', async () => {
  const links = [];
  const facade = new DeviceLink(kind => {
    const link = new EventTarget(); link.connected = false;
    link.connect = async () => { link.connected = true; link.dispatchEvent(new CustomEvent('connected', {detail:{kind}})); };
    link.close = async () => { link.connected = false; };
    links.push(link); return link;
  });
  const events = []; facade.addEventListener('connected', event => events.push(event.detail.kind));
  await facade.connect('bluetooth'); assert.equal(facade.label, 'Bluetooth');
  await assert.rejects(facade.connect('usb')); await facade.close(); await facade.connect('usb');
  links[0].dispatchEvent(new CustomEvent('connected',{detail:{kind:'stale'}}));
  assert.deepEqual(events, ['bluetooth','usb']); assert.equal(facade.label, 'USB'); await facade.close();
});
