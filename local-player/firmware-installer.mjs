import { FIRMWARE_PROFILE, loadFirmware, loadFlashLibrary, flashFirmware } from './firmware-package.mjs';

export class FirmwareInstaller {
  constructor(root, { prepare, closed, serial = globalThis.navigator?.serial,
    load = () => loadFirmware(globalThis.location.href), library = loadFlashLibrary,
    flash = flashFirmware, supported = globalThis.isSecureContext && Boolean(serial) } = {}) {
    Object.assign(this, { root, prepare, closed, serial, load, library, flash, supported });
    this.profile = root.querySelector('#firmware-profile');
    this.power = root.querySelector('#firmware-power');
    this.erase = root.querySelector('#firmware-erase');
    this.start = root.querySelector('#firmware-start');
    this.close = root.querySelector('#firmware-close');
    this.state = root.querySelector('#firmware-status');
    this.version = root.querySelector('#firmware-version');
    this.progress = root.querySelector('#firmware-progress');
    this.log = root.querySelector('#firmware-log');
    for (const input of [this.profile, this.power, this.erase]) input.addEventListener('change', () => this.update());
    this.start.addEventListener('click', () => { void this.install(); });
    this.close.addEventListener('click', () => this.dismiss());
    root.addEventListener('cancel', event => { event.preventDefault(); this.dismiss(); });
    this.beforeUnload = event => { if (this.busy) { event.preventDefault(); event.returnValue = ''; } };
    globalThis.addEventListener('beforeunload', this.beforeUnload);
  }

  update() {
    this.start.disabled = !this.package || !this.flashLibrary || this.busy || this.finished
      || this.profile.value !== FIRMWARE_PROFILE || !this.power.checked || !this.erase.checked;
    this.close.disabled = Boolean(this.busy);
    for (const input of [this.profile, this.power, this.erase]) input.disabled = Boolean(this.busy || this.finished);
  }

  async open() {
    if (this.root.open) return;
    const epoch = this.epoch = (this.epoch || 0) + 1;
    this.package = this.flashLibrary = null; this.busy = true; this.finished = false;
    this.profile.value = ''; this.power.checked = this.erase.checked = false;
    this.progress.hidden = true; this.progress.value = 0; this.log.textContent = '';
    this.version.textContent = 'Loading firmware package…';
    this.root.showModal(); this.update();
    try {
      this.state.textContent = 'Stopping playback and releasing the device connection…';
      await this.prepare();
      if (!this.supported) throw Error('USB installation needs a browser with Web Serial, such as Chrome or Edge, using HTTPS or localhost.');
      this.state.textContent = 'Checking the firmware package…';
      const [firmware, library] = await Promise.all([this.load(), this.library()]);
      if (epoch !== this.epoch) return;
      this.package = firmware; this.flashLibrary = library;
      this.version.textContent = firmware.manifest.version;
      this.state.textContent = 'Confirm the hardware profile and both items to enable installation.';
    } catch (error) {
      this.version.textContent = 'Installer unavailable';
      this.state.textContent = error.message;
    } finally { this.busy = false; this.update(); }
  }

  dismiss() {
    if (this.busy || !this.root.open) return;
    ++this.epoch; this.root.close(); this.package = this.flashLibrary = null;
    this.closed();
  }

  async install() {
    this.update();
    if (this.start.disabled) return;
    this.busy = true; this.update();
    let port;
    try {
      // Keep the picker in the click gesture; downloads and player shutdown are already complete.
      const picking = this.serial.requestPort();
      this.state.textContent = 'Choose the controller’s USB serial port.';
      port = await picking;
      this.progress.hidden = false;
      const result = await this.flash(port, this.package.images, this.flashLibrary, {
        stage: message => { this.state.textContent = message; },
        progress: value => { this.progress.value = Math.max(0, Math.min(1, value)); },
        log: message => { this.log.textContent = (this.log.textContent + message + '\n').slice(-12000); },
      });
      this.finished = true; this.progress.value = 1;
      this.state.textContent = result.reset
        ? 'Firmware installed and verified. Close this window, reconnect in Flow, then home when you are ready.'
        : 'Firmware installed and verified. Unplug and reconnect USB to restart, then reconnect in Flow and home when ready.';
    } catch (error) {
      this.progress.hidden = true;
      this.state.textContent = error.name === 'NotFoundError' && !port ? 'Port selection cancelled. Nothing was flashed.'
        : `Installation stopped: ${error.message} Keep motor power off. Check the USB connection and retry; hold BOOT if needed.`;
    } finally { this.busy = false; this.update(); }
  }
}
