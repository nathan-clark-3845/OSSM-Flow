import test from 'node:test';
import assert from 'node:assert/strict';
import { CommandQueue } from '../core.mjs';
import { SerialLink } from '../serial.mjs';
import { BluetoothLink } from '../bluetooth.mjs';
import { WebSocketLink } from '../websocket.mjs';
import { DeviceLink } from '../device-link.mjs';

globalThis.CustomEvent ??= class extends Event { constructor(type, options) { super(type); this.detail = options.detail; } };
const move = (position, time = 1000, replace = false) => ({ action: 'move', position, time, replace });

test('only successful writes notify debug observers; stop discards unsent observations, failures stay failures', async () => {
  const seen=[];let release;const q=new CommandQueue(async commands=>{if(commands[0].position===1)await new Promise(r=>release=r);},commands=>seen.push(commands));
  const first=q.send([move(1)],true),stale=q.send([move(2)],true),stop=q.stop();
  assert.equal(seen.length,0);release();await Promise.all([first,stale,stop]);assert.equal(await stale,false);
  assert.deepEqual(seen.map(batch=>batch[0].action),['move','stop']);
  const failed=new CommandQueue(async()=>{throw Error('link failed');},()=>seen.push('failed'));
  await assert.rejects(failed.send([move(3)]),/link failed/);assert.equal(seen.length,2);
  const throwingObserver=new CommandQueue(async()=>{},()=>{throw Error('observer');});assert.equal(await throwingObserver.send([move(4)]),true);
});
test('USB, BLE and WebSocket share completed-write observations and DeviceLink forwards them', async () => {
  for(const link of [new SerialLink(null),new BluetoothLink(null),new WebSocketLink()]) {
    const seen=[];link.addEventListener('commands-sent',e=>seen.push(e.detail));
    const commands=[move(25)];await link.createQueue(async()=>{}).send(commands,true);
    assert.equal(seen.length,1);assert.deepEqual(seen[0].commands,commands);assert.notEqual(seen[0].commands[0],commands[0]);assert.ok(Number.isFinite(seen[0].sentAt));
  }
  const transport=new SerialLink(null);transport.connect=async()=>{};
  const link=new DeviceLink(()=>transport),seen=[];link.addEventListener('commands-sent',e=>seen.push(e.detail));await link.connect();
  await transport.createQueue(async()=>{}).send([move(50)]);assert.equal(seen.length,1);
});
