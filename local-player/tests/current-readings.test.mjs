import test from 'node:test';
import assert from 'node:assert/strict';
import { CurrentReadings } from '../current-readings.mjs';
import { SerialLink } from '../serial.mjs';
import { BluetoothLink, ReplyFramer } from '../bluetooth.mjs';

globalThis.CustomEvent ??= class extends Event { constructor(type, options) { super(type); this.detail = options.detail; } };
const sample = { action: 'current', ms: 500, adc: 512, ema: 512, pos: 20, moving: false, valid: true };

test('idle reference requires fresh, homed, stationary observations and delta uses ADC percentage points', () => {
  const readings = new CurrentReadings();
  assert.equal(readings.setReference(0), false);
  for (const now of [0, 500, 1000]) readings.accept({ ...sample, ms: now }, now);
  assert.equal(readings.setReference(1000), true);
  readings.accept({ ...sample, ms: 1500, ema: 612, moving: true }, 1500);
  assert.equal(readings.delta(1500), 100 * 100 / 4096);
  assert.equal(readings.setReference(1500), false);
  assert.equal(readings.delta(3001), null);
  assert.equal(readings.setReference(3001), false);

});

test('homing and unknown position invalidate reference, and gaps require stationary observations again', () => {
  const readings = new CurrentReadings();
  for (const now of [0, 500, 1000]) readings.accept({ ...sample, ms: now }, now);
  readings.setReference(1000);
  readings.accept({ ...sample, valid: false }, 1500);
  assert.equal(readings.reference, null); assert.equal(readings.canReference(1500), false);
  for (const now of [2000, 2500, 3000]) readings.accept({ ...sample, ms: now }, now);
  readings.setReference(3000);
  readings.accept({ ...sample, pos: null }, 3500);
  assert.equal(readings.reference, null);
  readings.accept(sample, 6000);
  assert.equal(readings.canReference(6000), false);
  readings.reset(); assert.equal(readings.latest, null); assert.equal(readings.reference, null);
});

test('invalid readings never become fresh; valid reports update only the latest reading and count', () => {
  const readings = new CurrentReadings();
  for (const bad of [{ adc: -1 }, { adc: 4096 }, { ema: Infinity }, { pos: NaN }, { moving: 1 }, { ms: -1 }, { valid: 'true' }]) {
    assert.equal(readings.accept({ ...sample, ...bad }, 0), false);
  }
  assert.equal(readings.latest, null);
  for (const ms of [0xffffff00, 0xfffffff0, 1]) readings.accept({ ...sample, ms }, 0);
  assert.equal(readings.count, 3);
  assert.equal(readings.latest.ms, 1);
  assert.equal('rows' in readings, false);
  readings.reset(); assert.equal(readings.count, 0);

});

test('current observations reach USB and fragmented Bluetooth subscribers without resolving home', () => {
  for (const link of [new SerialLink(null), new BluetoothLink(null)]) {
    const received = []; let homed = false;
    link.addEventListener('current', event => received.push(event.detail));
    link.waiters.set('home', { resolve() { homed = true; } });
    const framer = new ReplyFramer(text => link.receive(text));
    const bytes = new TextEncoder().encode(JSON.stringify([sample]));
    for (let offset = 0; offset < bytes.length; offset += 20) framer.feed(bytes.subarray(offset, offset + 20));
    assert.deepEqual(received, [sample]); assert.equal(homed, false);
  }
});
