export class HomingDialog {
  constructor(root, { prepare, home, stop, disconnect, completed, changed,
    now = () => performance.now(), schedule = fn => setInterval(fn, 250), cancel = id => clearInterval(id) }) {
    Object.assign(this, { root, prepare, home, stopDevice: stop, disconnectDevice: disconnect, completed, changed, now, schedule, cancel });
    this.message = root.querySelector('#homing-status');
    this.progress = root.querySelector('#homing-progress');
    this.elapsed = root.querySelector('#homing-elapsed');
    this.startButton = root.querySelector('#homing-start');
    this.stopButton = root.querySelector('#homing-stop');
    this.disconnectButton = root.querySelector('#homing-disconnect');
    this.generation = 0; this.phase = 'closed';
    this.startButton.addEventListener('click', () => {
      if (this.phase === 'complete') this.reset();
      else void this.start();
    });
    this.stopButton.addEventListener('click', () => { void this.stop(); });
    this.disconnectButton.addEventListener('click', () => { void this.disconnect(); });
    root.addEventListener('cancel', event => {
      event.preventDefault();
      if (this.phase === 'complete') this.reset();
      else if (this.phase === 'homing') void this.stop();
    });
  }

  clearTimer() {
    if (this.timer !== undefined) this.cancel(this.timer);
    this.timer = undefined;
  }

  setPhase(phase, message) {
    this.phase = phase; this.message.textContent = message;
    const active = phase === 'homing' || phase === 'stopping' || phase === 'disconnecting';
    this.startButton.hidden = active;
    this.startButton.textContent = phase === 'complete' ? 'Continue' : phase === 'failed' ? 'Retry homing' : 'Start homing';
    this.stopButton.hidden = phase !== 'homing';
    this.disconnectButton.disabled = phase === 'disconnecting';
    this.progress.hidden = phase !== 'homing' && phase !== 'complete';
    if (phase === 'homing') this.progress.removeAttribute('value');
    else this.progress.value = phase === 'complete' ? 1 : 0;
    this.changed(phase);
  }

  open() {
    ++this.generation; this.clearTimer(); this.elapsed.textContent = '';
    if (!this.root.open) this.root.showModal();
    this.setPhase('ready', 'Homing is required after every connection. Clear the mechanism, then start homing.');
    this.startButton.focus();
  }

  async start() {
    if (!['ready', 'failed'].includes(this.phase)) return;
    const generation = ++this.generation;
    this.started = this.now();
    const tick = () => { this.elapsed.textContent = `${((this.now() - this.started) / 1000).toFixed(1)} s elapsed`; };
    this.setPhase('homing', 'Finding the travel limits… Keep the mechanism clear. Waiting for the controller to confirm completion.');
    tick(); this.timer = this.schedule(tick);
    try {
      await this.prepare();
      if (generation !== this.generation) return;
      await this.home();
      if (generation !== this.generation) return;
      this.clearTimer(); tick();
      this.completed(this.now() - this.started);
      this.setPhase('complete', 'Homing complete. The carriage may still be parking; playback will realign before starting.');
      this.startButton.focus();
    } catch (error) {
      if (generation !== this.generation) return;
      this.clearTimer(); tick();
      this.setPhase('failed', error.name === 'AbortError' ? 'Homing stopped. Clear the mechanism before retrying.' : error.message);
    }
  }

  async stop(message = 'Homing stopped. Clear the mechanism before retrying.') {
    if (this.phase !== 'homing') return;
    const generation = ++this.generation;
    this.clearTimer(); this.setPhase('stopping', 'Stopping homing…');
    try {
      await this.stopDevice();
      if (generation === this.generation) this.setPhase('failed', message);
    } catch (error) {
      if (generation === this.generation) this.setPhase('failed', error.message);
    }
  }

  async disconnect() {
    if (this.phase === 'closed' || this.phase === 'disconnecting') return;
    const generation = ++this.generation;
    this.clearTimer(); this.setPhase('disconnecting', 'Stopping and disconnecting…');
    try {
      await this.disconnectDevice();
      if (generation === this.generation) this.reset();
    } catch (error) {
      if (generation === this.generation) this.setPhase('failed', error.message);
    }
  }

  reset() {
    ++this.generation; this.clearTimer();
    if (this.root.open) this.root.close();
    this.setPhase('closed', '');
  }
}
