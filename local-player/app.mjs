import { parseFunscript, PlaybackController } from './core.mjs';
import { buildLibrary, folderEntries, breadcrumbs } from './library.mjs';
import { DeviceLink } from './device-link.mjs';
import { HomingDialog } from './homing-dialog.mjs';
import { FirmwareInstaller } from './firmware-installer.mjs';
import { ServerWatch } from './server-watch.mjs';
import { Heatmap } from './heatmap.mjs';
import { DirectionPreferences } from './direction-preferences.mjs';
import { CurrentPanel } from './current-panel.mjs';
import { CurrentHistory } from './current-history.mjs';
import { AdaptiveDepthControl } from './adaptive-depth.mjs';
import { requestedMotion } from './motion-comparison.mjs';

const $ = id => document.getElementById(id);
const video = $('video');
const link = new DeviceLink();
const directions = new DirectionPreferences();
const timingStorageKey = 'ossm.timingAdvanceMs.v1';
let library = null, folderPath = '', selectedPair = null, opening = 0;
let objectURL = null, homed = false, homing = false, loading = 0, parkingTimer, connectionFault = null;
let serverReady = false, serverClosed = false, connecting = false, firmwareOpen = false, homeRequired = false;
function showConnectionError(message) {
  connectionFault = message || null;
  $('connection-error').textContent = message || '';
  $('connection-error').hidden = !message;
}
function status(message, error = false) {
  if (serverClosed) { message = 'Server stopped · start Start Player.bat and reload'; error = true; }
  $('status').textContent = message; $('status').classList.toggle('error', error);
}
const controller = new PlaybackController({ media: video, link, ready: () => serverReady && !firmwareOpen && !homeRequired && homed && !homing, status });
const heatmap = new Heatmap($('intensity'), clock);
let adaptiveDepth = null;
const currentHistory = new CurrentHistory($('current-history'), () => {
  if (!link.connected || !homed || homing || !controller.wanted || controller.mode !== 'playing' || video.paused) return null;
  const effective = adaptiveDepth?.effectiveRange() ?? controller.range;
  const settings = { minimum: effective.min, maximum: effective.max,
    reversed: controller.reversed, rate: video.playbackRate };
  const geometry = requestedMotion(controller.actions, controller.scriptTime(controller.streamAdvanceMs), settings);
  return geometry ? { ...settings, ...geometry, source: controller.actions,
    profile: JSON.stringify([settings.minimum, settings.maximum, settings.reversed, settings.rate,
      controller.smoothing, Math.round(controller.streamAdvanceMs)]) } : null;
});
const currentPanel = new CurrentPanel($('current-panel'), link,
  () => ({ active: controller.wanted || homing }), currentHistory);
adaptiveDepth = new AdaptiveDepthControl($('current-history'), link, controller, now => currentPanel.enabled
  ? currentHistory.detector.status(now) : { detected: null });
function updateHeatmap() {
  heatmap.update(controller.sourceActions, video.duration, video.playbackRate);
  heatmap.setTime(video.currentTime || 0);
}

function updateControls() {
  const loaded = Boolean(objectURL);
  const ready = serverReady && !firmwareOpen && !homeRequired;
  $('firmware-open').disabled = !ready || connecting || homing;
  $('play').disabled = !ready || !loaded || homing || (link.connected && (!homed || !controller.actions));
  const active = controller.wanted || !video.paused;
  $('play').textContent = active ? 'Ⅱ' : '▶';
  $('play').setAttribute('aria-label', active ? 'Pause' : 'Play');
  $('seek').disabled = !ready || !loaded || !Number.isFinite(video.duration) || homing;
  $('stop').disabled = !link.connected && video.paused;
  $('connect').textContent = link.connected ? 'Disconnect' : 'Connect OSSM';
  $('connect').disabled = !ready || connecting;
  $('connection-type').disabled = !ready || connecting || link.connected;
  $('depth-min').disabled = !ready || homing; $('depth-max').disabled = !ready || homing;
  $('timing-advance').disabled = !ready || homing;
  $('reverse-direction').disabled = !ready || homing || !controller.actions;
  $('reverse-direction').checked = controller.reversed;
  $('direction-state').value = controller.reversed ? 'Reversed' : 'Normal';
  $('smooth-strokes').disabled = !ready || homing || !controller.sourceActions;
  $('smooth-strokes').checked = controller.smoothing;
  $('smoothing-state').value = controller.smoothing ? 'On' : 'Off';
  const originalCount = controller.sourceActions?.length;
  $('smoothing-hint').textContent = originalCount
    ? controller.smoothing
      ? `${controller.actions.length.toLocaleString()} targets from ${originalCount.toLocaleString()}. Combines intermediate points into full strokes; keeps sustained pauses. Motion easing changes.`
      : `${originalCount.toLocaleString()} targets · original script positions and timing. Turn on to reduce dense-target stutter.`
    : 'Combines intermediate points into full strokes; keeps sustained pauses. Turn off to use the original script.';
  for (const id of ['open', 'library-open', 'choose-files']) $(id).disabled = !ready || homing;
  for (const button of $('library-entries').querySelectorAll('[data-video]')) button.disabled = !ready || homing;
}

function clock(seconds) {
  const value = Math.max(0, Math.floor(seconds || 0));
  const h = Math.floor(value / 3600), m = Math.floor(value / 60) % 60, s = value % 60;
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}`;
}

function quantity(count, noun) { return `${count} ${noun}${count === 1 ? '' : 's'}`; }

async function loadPair(pair) {
  const token = ++loading;
  await controller.pause();
  if (!pair) return;
  try {
    let actions = null;
    if (pair.ambiguous) throw Error('Multiple files have this stem. Select one video and one matching funscript.');
    if (pair.script) {
      if (pair.script.size > 20 * 1024 * 1024) throw Error('The funscript is too large.');
      actions = parseFunscript(await pair.script.text());
    }
    if (token !== loading) return;
    controller.setScript(actions, Boolean(actions) && directions.get(pair.video.name));
    if (objectURL) URL.revokeObjectURL(objectURL);
    objectURL = URL.createObjectURL(pair.video);
    selectedPair = pair;
    $('selected-video').textContent = pair.video.name;
    $('selected-video').title = pair.key;
    video.src = objectURL; video.load();
    updateHeatmap();
    $('empty').hidden = true;
    $('match').textContent = actions ? '✓ Funscript matched' : 'No exact funscript match · video only';
    $('match').classList.toggle('matched', Boolean(actions));
    status(actions ? 'Ready · video and funscript matched' : 'No matching funscript. Select both files or their folder.');
    updateControls();
    renderFolder();
  } catch (error) {
    if (token === loading) {
      controller.setScript(null);
      if (objectURL) URL.revokeObjectURL(objectURL);
      objectURL = null; video.removeAttribute('src'); video.load();
      updateHeatmap();
      selectedPair = null; $('selected-video').textContent = 'No video selected';
      $('empty').hidden = false; $('match').textContent = 'No usable video / funscript pair';
      $('match').classList.remove('matched'); status(error.message, true); updateControls();
      renderFolder();
    }
  }
}

async function openFiles(files) {
  if (serverClosed || firmwareOpen) return;
  const items = Array.from(files);
  if (!items.length) return;
  const token = ++opening;
  ++loading;
  await controller.pause();
  if (token !== opening || serverClosed || firmwareOpen) return;
  controller.setScript(null);
  if (objectURL) URL.revokeObjectURL(objectURL);
  objectURL = null; selectedPair = null;
  video.removeAttribute('src'); video.load();
  updateHeatmap();
  $('empty').hidden = false;
  $('selected-video').textContent = 'No video selected'; $('selected-video').removeAttribute('title');
  $('match').textContent = 'No funscript loaded'; $('match').classList.remove('matched');
  library = buildLibrary(items); folderPath = library.root.path;
  $('library-search').value = ''; $('library-search').disabled = false;
  renderFolder(); updateControls();
  status(`Library opened · ${quantity(library.root.total, 'video')} · choose a video to load`);
  // Explicitly selected loose files remain the quick-open workflow.
  if (!items.some(file => file.webkitRelativePath) && library.pairs.length === 1) await loadPair(library.pairs[0]);
}

function navigateFolder(path) {
  folderPath = path; $('library-search').value = ''; renderFolder();
}

function renderFolder() {
  if (!library) return;
  const { folder, folders, videos } = folderEntries(library, folderPath, $('library-search').value);
  $('folder-up').disabled = !folder.parent;
  $('breadcrumbs').replaceChildren(...breadcrumbs(folder).map((node, index, trail) => {
    const button = document.createElement('button'); button.className = 'crumb'; button.textContent = node.name;
    button.title = node.path || node.name;
    if (index === trail.length - 1) button.setAttribute('aria-current', 'location');
    button.onclick = () => navigateFolder(node.path);
    return button;
  }));
  const query = $('library-search').value.trim();
  $('library-summary').textContent = query ? `${quantity(folders.length + videos.length, 'result')} in this folder`
    : `${quantity(folder.folders.length, 'folder')} · ${quantity(folder.videos.length, 'video')}`;
  const entries = [];
  function row(name, detail, icon, className, action) {
    const item = document.createElement('li');
    const button = document.createElement('button'); button.className = `library-entry ${className}`;
    const symbol = document.createElement('span'); symbol.className = 'entry-icon'; symbol.textContent = icon; symbol.setAttribute('aria-hidden', 'true');
    const text = document.createElement('span'); text.className = 'entry-text';
    const title = document.createElement('span'); title.className = 'entry-name'; title.textContent = name;
    const subtitle = document.createElement('span'); subtitle.className = 'entry-detail'; subtitle.textContent = detail;
    text.append(title, subtitle); button.append(symbol, text); button.title = name; button.onclick = action;
    item.append(button); entries.push(item); return button;
  }
  for (const child of folders) row(child.name, quantity(child.total, 'video'), '📁', 'folder-entry', () => navigateFolder(child.path));
  for (const pair of videos) {
    const detail = pair.ambiguous ? 'Conflicting filenames' : pair.script ? 'Funscript matched' : 'Video only';
    const button = row(pair.video.name, detail, '▷', pair.script ? 'matched-entry' : '', () => void loadPair(pair));
    button.dataset.video = pair.key;
    if (pair === selectedPair) button.setAttribute('aria-current', 'true');
  }
  $('library-entries').replaceChildren(...entries);
  $('library-empty').hidden = Boolean(entries.length);
  $('library-empty').textContent = query ? 'No matching folders or videos.' : 'No videos in this folder. Open a subfolder or go back.';
  updateControls();
}

$('open').onclick = () => $('folder').click();
$('library-open').onclick = () => $('folder').click();
$('choose-files').onclick = () => $('files').click();
$('folder').onchange = event => { void openFiles(event.target.files); event.target.value = ''; };
$('files').onchange = event => { void openFiles(event.target.files); event.target.value = ''; };
$('folder-up').onclick = () => { const parent = library?.folders.get(folderPath)?.parent; if (parent) navigateFolder(parent.path); };
$('library-search').addEventListener('input', renderFolder);
for (const name of ['dragenter', 'dragover']) $('dropzone').addEventListener(name, event => {
  event.preventDefault(); $('dropzone').classList.add('drag');
});
$('dropzone').addEventListener('dragleave', () => $('dropzone').classList.remove('drag'));
$('dropzone').addEventListener('drop', event => {
  event.preventDefault(); $('dropzone').classList.remove('drag');
  void openFiles(event.dataTransfer.files);
});

$('play').onclick = async () => {
  if (controller.wanted || !video.paused) await controller.pause();
  else { if (video.ended) controller.seekTo(0); await controller.play(); }
  updateControls();
};
video.addEventListener('click', () => $('play').click());
$('stop').onclick = () => {
  if (homeRequired) { void homingDialog.stop(); return; }
  clearTimeout(parkingTimer);
  if (homing) { homed = false; homing = false; }
  void controller.pause('Stopped'); updateControls();
};
$('connect').onclick = async () => {
  if (link.connected) {
    await controller.pause(); homed = false; homing = false;
    await link.close(); updateControls(); return;
  }
  void controller.pause();
  connecting = true; status('Connecting to OSSM…'); updateControls();
  try { await link.connect($('connection-type').value); }
  catch (error) { if (error.name !== 'NotFoundError') { showConnectionError(error.message); status(error.message, true); } }
  finally { connecting = false; updateControls(); }
};
const homingDialog = new HomingDialog($('homing-dialog'), {
  prepare: () => controller.pause(),
  home: () => link.home(),
  async stop() { try { await controller.pause('Homing stopped'); } finally { await link.stop(true); } },
  async disconnect() { homed = false; try { await controller.pause(); } finally { await link.close(); } },
  completed(elapsed) {
    homed = true; status('Home found · parking');
    // Playback stops parking and realigns before the video starts.
    parkingTimer = setTimeout(() => {
      if (homed && !controller.wanted) status('Ready · OSSM homed');
    }, Math.min(65000, Math.max(15000, elapsed + 5000)));
  },
  changed(phase) {
    homeRequired = phase !== 'closed';
    homing = ['homing', 'stopping', 'disconnecting'].includes(phase);
    if (!['complete', 'closed'].includes(phase)) homed = false;
    updateControls();
  },
});

$('seek').addEventListener('pointerdown', () => controller.beginScrub());
$('seek').addEventListener('input', () => controller.seekTo(Number($('seek').value)));
$('seek').addEventListener('change', () => controller.endScrub());
$('seek').addEventListener('pointercancel', () => { controller.endScrub(); void controller.pause(); });
video.addEventListener('seeking', () => { controller.beginSeek(); updateControls(); });
video.addEventListener('seeked', () => { controller.seeked(); updateControls(); });
video.addEventListener('waiting', () => {
  if (link.connected && video.readyState < 3) controller.buffering();
  updateControls();
});
video.addEventListener('canplay', () => { controller.canPlay(); updateControls(); });
video.addEventListener('ratechange', () => { controller.rateChanged(); updateHeatmap(); });
video.addEventListener('ended', () => { void controller.pause('Finished'); updateControls(); });
video.addEventListener('pause', () => {
  // Media events are queued. A pause from before seeked can arrive after the
  // new play request: inspect the live state, not just the old event's type.
  if (video.paused && ['playing', 'starting'].includes(controller.mode)) void controller.pause();
  updateControls();
});
video.addEventListener('play', () => {
  if (!serverReady || firmwareOpen || homeRequired) { void controller.pause('Waiting for the player server'); return; }
  if (!video.paused && !['starting', 'playing'].includes(controller.mode)) void controller.play();
  updateControls();
});
video.addEventListener('error', () => {
  void controller.pause('This browser could not play the video. Try MP4 (H.264/AAC) or WebM.'); updateControls();
});
video.addEventListener('loadedmetadata', () => { $('seek').max = String(video.duration); updateHeatmap(); updateControls(); });

function updateTime() {
  if (!controller.scrubbing) $('seek').value = String(video.currentTime || 0);
  $('time').textContent = `${clock(video.currentTime)} / ${clock(video.duration)}`;
  heatmap.setTime(video.currentTime || 0);
  updateControls();
}
video.addEventListener('timeupdate', updateTime);
video.addEventListener('durationchange', updateTime);
video.addEventListener('durationchange', updateHeatmap);
$('reverse-direction').addEventListener('change', () => {
  if (selectedPair && controller.actions) directions.set(selectedPair.video.name, $('reverse-direction').checked);
  const changing = controller.setReversed($('reverse-direction').checked);
  updateControls();
  void changing.then(updateControls).catch(error => { status(error.message, true); updateControls(); });
});
$('smooth-strokes').addEventListener('change', () => {
  const changing = controller.setSmoothing($('smooth-strokes').checked);
  updateControls();
  void changing.then(updateControls).catch(error => { status(error.message, true); updateControls(); });
});
function updateRange() {
  const { min, max } = controller.range;
  $('depth-min').value = String(min); $('depth-max').value = String(max);
  $('depth-min-value').value = `${min}%`; $('depth-max-value').value = `${max}%`;
  $('depth-range').value = `${min}–${max}%`;
  $('depth-min').setAttribute('aria-valuetext', `${min}% of usable travel`);
  $('depth-max').setAttribute('aria-valuetext', `${max}% of usable travel`);
  updateControls();
}
for (const side of ['min', 'max']) {
  const slider = $(`depth-${side}`);
  slider.addEventListener('input', () => {
    const value = Number(slider.value), { min, max } = controller.range;
    controller.setRange(side === 'min' ? Math.min(value, max) : min,
      side === 'max' ? Math.max(value, min) : max);
    updateRange();
  });
  slider.addEventListener('change', () => { controller.endRangeChange(); updateControls(); });
  slider.addEventListener('pointercancel', () => { void controller.pause('Stopped'); updateControls(); });
}
function updateTiming() {
  const slider = $('timing-advance');
  $('timing-value').value = `${slider.value} ms`;
  slider.setAttribute('aria-valuetext', `${slider.value} milliseconds ahead of video`);
}
function applyTiming() {
  updateTiming();
  const value = Number($('timing-advance').value);
  void controller.setTimingAdvance(value).then(() => {
    try { localStorage.setItem(timingStorageKey, String(value)); }
    catch { /* Live adjustment still works if browser storage is unavailable. */ }
  }).catch(error => status(error.message, true));
}
$('timing-advance').addEventListener('input', applyTiming);
$('timing-advance').addEventListener('change', applyTiming);
$('timing-advance').addEventListener('pointercancel', () => {
  $('timing-advance').value = String(controller.timingAdvanceMs); updateTiming();
});
function restoreTiming() {
  let value = 100;
  try {
    const saved = localStorage.getItem(timingStorageKey);
    const parsed = saved === null || saved.trim() === '' ? NaN : Number(saved);
    if (Number.isInteger(parsed) && parsed >= 0 && parsed <= 1000 && parsed % 25 === 0) value = parsed;
  } catch { /* Use the default when browser storage is unavailable. */ }
  void controller.setTimingAdvance(value);
  $('timing-advance').value = String(value); updateTiming();
}
restoreTiming();
$('volume').oninput = () => {
  video.volume = Number($('volume').value);
  video.muted = false; $('volume-value').value = `${Math.round(video.volume * 100)}%`;
};
video.volume = 0.75;
const player = document.querySelector('.player');
const overlayControls = player.querySelector('.controls');
const monitorHome = currentHistory.root.parentElement;
let fullscreenIdleTimer, draggingControls = false, pointerInPlayer = true, keyboardControls = false;
const isPlayerFullscreen = () => document.fullscreenElement === player;
function hideFullscreenControls() {
  clearTimeout(fullscreenIdleTimer);
  if (!isPlayerFullscreen() || draggingControls) return;
  if (keyboardControls && overlayControls.contains(document.activeElement)) return;
  player.classList.add('controls-hidden');
  overlayControls.inert = true;
}
function revealFullscreenControls() {
  clearTimeout(fullscreenIdleTimer);
  player.classList.remove('controls-hidden');
  overlayControls.inert = false;
  if (isPlayerFullscreen() && !draggingControls) fullscreenIdleTimer = setTimeout(hideFullscreenControls, 2500);
}
$('fullscreen').onclick = async () => {
  try {
    if (isPlayerFullscreen()) await document.exitFullscreen();
    else await player.requestFullscreen();
  } catch (error) { status(`Fullscreen unavailable: ${error.message}`, true); }
};
document.addEventListener('fullscreenchange', () => {
  draggingControls = keyboardControls = false; pointerInPlayer = true;
  const active = isPlayerFullscreen();
  // Reuse the same controls in the fullscreen top layer; return them to Motor load on exit.
  (active ? player : monitorHome).append(currentHistory.root);
  $('fullscreen').setAttribute('aria-label', active ? 'Exit fullscreen' : 'Fullscreen');
  $('fullscreen').title = active ? 'Exit fullscreen' : 'Fullscreen';
  revealFullscreenControls();
});
for (const event of ['pointerenter', 'pointermove', 'pointerdown']) player.addEventListener(event, () => {
  if (!isPlayerFullscreen()) return;
  pointerInPlayer = true; keyboardControls = false; revealFullscreenControls();
});
player.addEventListener('pointerleave', () => {
  pointerInPlayer = false; keyboardControls = false; hideFullscreenControls();
});
overlayControls.addEventListener('pointerdown', () => { draggingControls = true; clearTimeout(fullscreenIdleTimer); });
for (const event of ['pointerup', 'pointercancel']) document.addEventListener(event, () => {
  if (!draggingControls) return;
  draggingControls = false;
  if (pointerInPlayer) revealFullscreenControls(); else hideFullscreenControls();
});
overlayControls.addEventListener('focusin', revealFullscreenControls);
overlayControls.addEventListener('focusout', () => {
  clearTimeout(fullscreenIdleTimer);
  if (isPlayerFullscreen() && !player.classList.contains('controls-hidden')) fullscreenIdleTimer = setTimeout(hideFullscreenControls, 2500);
});
window.addEventListener('blur', () => { keyboardControls = false; hideFullscreenControls(); });
document.addEventListener('keydown', () => {
  if (isPlayerFullscreen()) { keyboardControls = true; revealFullscreenControls(); }
});
document.addEventListener('keydown', event => {
  if (firmwareOpen || homeRequired) return;
  if (event.code === 'Escape') { void controller.pause('Stopped'); updateControls(); return; }
  if (['INPUT', 'SELECT', 'BUTTON'].includes(event.target.tagName)) return;
  if (event.code === 'Space' && objectURL) { event.preventDefault(); $('play').click(); }
});
document.addEventListener('visibilitychange', () => {
  if (document.hidden && (controller.wanted || controller.changingRange || homing)) {
    if (homing) { void homingDialog.stop('Homing stopped because the player was hidden. Clear the mechanism before retrying.'); return; }
    void controller.pause('Paused · player was hidden'); updateControls();
  }
});
window.addEventListener('pagehide', () => { void controller.pause('Stopped'); });

link.addEventListener('connected', event => {
  if (serverClosed || firmwareOpen) { void link.close(); return; }
  homed = false; ++loading; ++opening; clearTimeout(parkingTimer);
  void controller.pause('Connected · homing required');
  homingDialog.open();
  showConnectionError(null);
  $('device').textContent = `${link.label} connected · ${event.detail.firmware || 'OSSM'}`; updateControls();
  const margin = event.detail.endMarginMm;
  $('end-margin').textContent = Number.isFinite(margin) && margin >= 10
    ? `${margin} mm reserved at each rail end · sliders use the remaining travel. Homing still touches the ends.`
    : 'Firmware update needed for 10 mm end margins. Sliders use the current firmware’s usable travel.';
  $('end-margin').classList.toggle('verified', Number.isFinite(margin) && margin >= 10);
});
link.addEventListener('disconnected', () => {
  clearTimeout(parkingTimer); homed = false; homing = false;
  homingDialog.reset();
  void controller.pause(connectionFault || 'OSSM disconnected');
  if (connectionFault) status(connectionFault, true);
  $('device').textContent = 'OSSM disconnected'; updateControls();
  $('end-margin').textContent = 'Connect to check the firmware’s end margins.';
  $('end-margin').classList.remove('verified');
});
link.addEventListener('fault', event => {
  showConnectionError(event.detail.message);
  console.error('[OSSM connection]', event.detail);
  homed = false; homing = false;
  void controller.pause(); status(event.detail.message, true); updateControls();
});
if (!navigator.bluetooth) {
  $('connection-type').querySelector('[value="bluetooth"]').disabled = true;
}
if (!navigator.serial) $('connection-type').querySelector('[value="usb"]').disabled = true;
if (!navigator.serial && !navigator.bluetooth) status('Ready · use WebSocket for Bluetooth control in this browser.');
updateControls();

async function stopForServerClose() {
  serverClosed = true; serverReady = false;
  ++loading; clearTimeout(parkingTimer); homed = false; homing = false;
  homingDialog.reset();
  // Lock immediately, before awaiting USB writes. Stop invalidates pending
  // targets/alignment; closing the link also requests motor disable.
  const stopped = controller.pause();
  document.querySelector('main').inert = true;
  if (document.fullscreenElement) void document.exitFullscreen().catch(() => {});
  $('server-closed').hidden = false; updateControls();
  await stopped;
  await link.close();
  status('Server stopped', true); updateControls();
}
const firmwareInstaller = new FirmwareInstaller($('firmware-dialog'), {
  async prepare() {
    firmwareOpen = true; ++loading; ++opening; clearTimeout(parkingTimer);
    homingDialog.reset();
    homed = false; homing = false; updateControls();
    // Release both direct USB and the Bluetooth bridge before the installer owns USB.
    try { await controller.pause('Preparing firmware installer'); }
    finally { await link.close(); }
  },
  closed() { firmwareOpen = false; updateControls(); },
});
$('firmware-open').onclick = () => { void firmwareInstaller.open(); };

const serverWatch = new ServerWatch({
  onReady() { serverReady = true; updateControls(); },
  onClosed() { void stopForServerClose().catch(error => status(error.message, true)); },
});
serverWatch.start();
