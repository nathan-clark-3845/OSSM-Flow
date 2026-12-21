export const FIRMWARE_PROFILE = 'gold-ble-800-16mb';
const parts = [
  ['bootloader', 0x1000, 0x7000], ['partitions', 0x8000, 0x1000],
  ['boot_app0', 0xe000, 0x2000], ['application', 0x10000, 0x300000],
];

export function validateManifest(manifest) {
  if (manifest?.schema !== 1 || manifest.profile !== FIRMWARE_PROFILE
    || manifest.chip !== 'ESP32' || manifest.flashSize !== '16MB' || manifest.stepsPerRevolution !== 800
    || typeof manifest.version !== 'string' || !/^[\w.-]{1,64}$/.test(manifest.version)
    || !Array.isArray(manifest.parts) || manifest.parts.length !== parts.length) {
    throw Error('This firmware package does not match the supported hardware profile.');
  }
  parts.forEach(([name, offset, maximum], index) => {
    const part = manifest.parts[index];
    if (part?.name !== name || part.offset !== offset
      || part.path !== `${FIRMWARE_PROFILE}-${name}.bin`
      || !Number.isInteger(part.size) || part.size <= 0 || part.size > maximum
      || !/^[a-f0-9]{64}$/.test(part.sha256)) throw Error('Invalid firmware package layout.');
  });
  return manifest;
}

export async function loadFirmware(base, fetcher = globalThis.fetch, subtle = globalThis.crypto.subtle) {
  const manifestURL = new URL('./firmware/manifest.json', base);
  const response = await fetcher(manifestURL, { cache: 'no-store', signal: AbortSignal.timeout(30000) });
  if (!response.ok) throw Error('Firmware package unavailable. Please reload or contact the release maintainer.');
  const manifest = validateManifest(await response.json());
  const images = await Promise.all(manifest.parts.map(async part => {
    const response = await fetcher(new URL(part.path, manifestURL), { cache: 'no-store', signal: AbortSignal.timeout(30000) });
    if (!response.ok) throw Error(`Could not download ${part.name}. No firmware was written.`);
    const data = new Uint8Array(await response.arrayBuffer());
    const digest = new Uint8Array(await subtle.digest('SHA-256', data));
    const hash = Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('');
    if (data.length !== part.size || hash !== part.sha256) throw Error(`Firmware integrity check failed for ${part.name}. No firmware was written.`);
    return { data, address: part.offset };
  }));
  return { manifest, images };
}

export async function loadFlashLibrary() {
  const [library] = await Promise.all([
    import('./vendor/esptool-js/bundle.mjs'), import('./vendor/spark-md5/spark-md5.min.js'),
  ]);
  return { ...library, md5: data => globalThis.SparkMD5.ArrayBuffer.hash(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength)) };
}

export async function flashFirmware(port, images, library, { stage = () => {}, progress = () => {}, log = () => {} } = {}) {
  if (typeof library.md5 !== 'function') throw Error('Flash verification is unavailable. Nothing was erased.');
  const transport = new library.Transport(port);
  const loader = new library.ESPLoader({ transport, baudrate: 115200,
    terminal: { clean() {}, write: log, writeLine: log } });
  let reset = true, failure;
  try {
    stage('Connecting to the ESP32 bootloader… Hold BOOT if connecting does not complete.');
    await loader.main();
    if (loader.chip?.CHIP_NAME !== 'ESP32') throw Error('Unsupported controller. This package requires a classic ESP32. Nothing was erased.');
    if (loader.secureDownloadMode || loader.IS_STUB !== true) throw Error('This controller cannot use the verified installer. Nothing was erased.');
    if (await loader.detectFlashSize() !== '16MB') throw Error('Flash size mismatch. This package requires 16 MB. Nothing was erased.');
    stage('Erasing saved settings and installing firmware… Keep USB connected.');
    await loader.writeFlash({ fileArray: images, flashMode: 'keep', flashFreq: 'keep', flashSize: '16MB',
      eraseAll: true, compress: true, calculateMD5Hash: library.md5,
      reportProgress(index, written, total) { progress((index + (total ? written / total : 0)) / images.length); } });
    // writeFlash checks every written image against the device's flash checksum.
    stage('Firmware verified. Restarting the controller…');
    try { await loader.after('hard_reset'); } catch { reset = false; }
  } catch (error) { failure = error; }
  try { await transport.disconnect(); }
  catch (error) {
    if (port.readable || port.writable) failure ??= Error(`Could not release USB: ${error.message}. Unplug and reconnect the controller.`);
  }
  if (failure) throw failure;
  return { reset };
}
