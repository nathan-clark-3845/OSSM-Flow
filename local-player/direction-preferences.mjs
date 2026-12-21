const PREFIX = 'ossm.reverse.v1:';

export class DirectionPreferences {
  constructor(storage = () => globalThis.localStorage) {
    this.storage = storage;
    this.session = new Map();
  }

  get(filename) {
    if (this.session.has(filename)) return this.session.get(filename);
    try { return this.storage().getItem(PREFIX + filename) === 'true'; }
    catch { return false; }
  }

  set(filename, reversed) {
    this.session.set(filename, reversed);
    // Keep the current session usable if browser storage is blocked or full.
    try { this.storage().setItem(PREFIX + filename, String(reversed)); }
    catch { /* The in-memory choice still applies until this page closes. */ }
  }
}
