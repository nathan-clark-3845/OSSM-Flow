import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { webcrypto, createHash } from 'node:crypto';
import { runInNewContext } from 'node:vm';
import { validateManifest, loadFirmware, flashFirmware } from '../firmware-package.mjs';

const directory = new URL('../firmware/', import.meta.url);
const manifest = JSON.parse(await readFile(new URL('manifest.json', directory), 'utf8'));
const base = 'https://flow.example/player/index.html';
const fetcher = async url => {
  assert.equal(url.origin, 'https://flow.example');
  assert.ok(url.pathname.startsWith('/player/firmware/'));
  const data = await readFile(new URL(url.pathname.split('/').at(-1), directory));
  return { ok: true, json: async () => JSON.parse(data), arrayBuffer: async () => Uint8Array.from(data).buffer };
};

test('release includes a complete ESP32 installation and every image matches its published digest', async () => {
  const release = await loadFirmware(base, fetcher, webcrypto.subtle);
  assert.equal(release.manifest.version, '2.0.10-adaptive-window');
  assert.deepEqual(release.images.map(image => image.address), [0x1000, 0x8000, 0xe000, 0x10000]);
  assert.equal(release.images[3].data[0], 0xe9);
});

test('wrong profile, offsets, external paths, malformed and oversized releases are refused', () => {
  for (const change of [m => m.profile = 'other-motor', m => m.chip = 'ESP32-S3', m => m.flashSize = '4MB',
    m => m.stepsPerRevolution = 2000, m => m.parts[0].offset = 0, m => m.parts[0].path = 'https://other.invalid/image.bin',
    m => m.parts[3].size = 0x300001, m => m.parts[1].sha256 = 'bad', m => m.parts.pop()]) {
    const changed = structuredClone(manifest); change(changed);
    assert.throws(() => validateManifest(changed));
  }
});

test('download failures, missing firmware and corrupt bytes stop before accessing hardware', async () => {
  await assert.rejects(loadFirmware(base, async () => ({ ok: false }), webcrypto.subtle), /unavailable/);
  await assert.rejects(loadFirmware(base, async url => url.pathname.endsWith('.json') ? fetcher(url) : { ok: false }, webcrypto.subtle), /download/);
  await assert.rejects(loadFirmware(base, async url => {
    const response = await fetcher(url);
    if (url.pathname.endsWith('.bin')) response.arrayBuffer = async () => new Uint8Array([0]).buffer;
    return response;
  }, webcrypto.subtle), /integrity/);
});

function setup({ chip = 'ESP32', size = '16MB', stub = true, secure = false, writeError, resetError, disconnectError } = {}) {
  const calls = [];
  let options;
  const library = {
    md5: data => createHash('md5').update(data).digest('hex'),
    Transport: class {
      constructor(port) { assert.equal(port, 'selected-port'); }
      async disconnect() { calls.push('close'); if (disconnectError) throw disconnectError; }
    },
    ESPLoader: class {
      constructor() { this.chip = { CHIP_NAME: chip }; this.IS_STUB = stub; this.secureDownloadMode = secure; }
      async main() { calls.push('connect'); }
      async detectFlashSize() { calls.push('size'); return size; }
      async writeFlash(value) { calls.push('write'); options = value; if (writeError) throw writeError; value.reportProgress(3, 10, 10); }
      async after() { calls.push('reset'); if (resetError) throw resetError; }
    },
  };
  return { library, calls, get options() { return options; } };
}
const images = manifest.parts.map(part => ({ address: part.offset, data: new Uint8Array([1, 2, 3, 4]) }));

test('chip, flash size, protected mode and missing stub are rejected before any erase or write', async () => {
  for (const hardware of [{ chip: 'ESP32-S3' }, { size: '4MB' }, { size: undefined, chip: 'ESP32-C3' }, { stub: false }, { secure: true }]) {
    const fixture = setup(hardware);
    await assert.rejects(flashFirmware('selected-port', images, fixture.library));
    assert.ok(!fixture.calls.includes('write'));
    assert.ok(!fixture.calls.includes('reset'));
    assert.equal(fixture.calls.at(-1), 'close');
  }
});

test('confirmed installation uses bounded images, full erase and mandatory per-image verification, then resets and releases USB', async () => {
  const fixture = setup(); const progress = [];
  assert.deepEqual(await flashFirmware('selected-port', images, fixture.library, { progress: value => progress.push(value) }), { reset: true });
  assert.deepEqual(fixture.calls, ['connect', 'size', 'write', 'reset', 'close']);
  assert.equal(fixture.options.eraseAll, true);
  assert.equal(fixture.options.flashSize, '16MB');
  assert.equal(fixture.options.calculateMD5Hash(new Uint8Array([97, 98, 99])), '900150983cd24fb0d6963f7d28e17f72');
  assert.deepEqual(progress, [1]);
});

test('write or verification errors release USB and never reset into the incomplete firmware', async () => {
  const fixture = setup({ writeError: Error('checksum mismatch') });
  await assert.rejects(flashFirmware('selected-port', images, fixture.library), /checksum mismatch/);
  assert.deepEqual(fixture.calls, ['connect', 'size', 'write', 'close']);
});

test('a successful write with failed reset reports that a manual restart is needed', async () => {
  const fixture = setup({ resetError: Error('unplugged') });
  assert.deepEqual(await flashFirmware('selected-port', images, fixture.library), { reset: false });
  assert.equal(fixture.calls.at(-1), 'close');
});

test('missing checksum support cannot silently install unverified firmware', async () => {
  const fixture = setup(); delete fixture.library.md5;
  await assert.rejects(flashFirmware('selected-port', images, fixture.library), /verification is unavailable/);
  assert.deepEqual(fixture.calls, []);
});

test('vendored MD5 verifies byte views and the flash library exports the expected API', async () => {
  const context = { window: {} };
  runInNewContext(await readFile(new URL('../vendor/spark-md5/spark-md5.min.js', import.meta.url), 'utf8'), context);
  const data = new Uint8Array([97, 98, 99]);
  assert.equal(context.window.SparkMD5.ArrayBuffer.hash(data.buffer), '900150983cd24fb0d6963f7d28e17f72');
  const library = await import('../vendor/esptool-js/bundle.mjs');
  assert.equal(typeof library.Transport, 'function');
  assert.equal(typeof library.ESPLoader.prototype.detectFlashSize, 'function');
  assert.equal(typeof library.ESPLoader.prototype.flashMd5sum, 'function');
});

test('the vendored writer actually rejects a device checksum mismatch', async () => {
  const { ESPLoader } = await import('../vendor/esptool-js/bundle.mjs');
  const loader = Object.assign(Object.create(ESPLoader.prototype), {
    IS_STUB: true, FLASH_WRITE_SIZE: 1024, ERASE_WRITE_TIMEOUT_PER_MB: 40000,
    transport: { trace() {} },
    debug() {}, info() {}, _updateImageFlashParams: async data => data,
    flashBegin: async () => 1, flashBlock: async () => {}, flashFinish: async () => {},
    flashMd5sum: async () => '0'.repeat(32),
  });
  const options = { fileArray: [images[0]], flashMode: 'keep', flashFreq: 'keep', flashSize: '16MB',
    eraseAll: false, compress: false, calculateMD5Hash: data => createHash('md5').update(data).digest('hex') };
  await assert.rejects(loader.writeFlash(options), /MD5 of file does not match/);
  loader.flashMd5sum = async () => options.calculateMD5Hash(images[0].data);
  await loader.writeFlash(options);
});
