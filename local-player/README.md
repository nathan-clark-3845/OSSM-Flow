# OSSM Flow

A local video/funscript player paired with an XToys OSSM firmware fork. The player runs in your browser; the desktop launcher owns its local server and Bluetooth bridge.

## Start and connect

Double-click **Start Player.bat** in the repository root. Keep its terminal open while using the player. The interface opens at `http://127.0.0.1:8765`. Closing the terminal ends the server; the page detects this, pauses playback, requests stop/disable, and disconnects. Restart the launcher and reload to use it again. The older `Start Player.cmd` remains a launcher alias.

The launcher uses the existing PlatformIO Python or `py -3`. On the first run it installs the pinned dependencies into `%USERPROFILE%\.ossm-flow\runtime` on Windows, outside the project folder. Later runs work offline. No npm install or build is required, and no system Python packages are changed. Only one server can own the player port.

Choose one connection:

- **WebSocket (Bluetooth bridge):** the local Python server uses the PC's Bluetooth connection. This supports Firefox without browser Bluetooth support. It is not a Wi-Fi connection to the ESP32.
- **Bluetooth (direct):** browser Web Bluetooth, supported by Chrome/Edge on the tested Windows setup.
- **USB cable:** browser Web Serial, supported by Chrome/Edge on the tested Windows setup.

Click **Connect OSSM**. A required homing dialog opens automatically. Clear the mechanism and click **Start homing**. It shows live elapsed time and an activity indicator while waiting for the controller’s result; no percentage is estimated. Click **Continue** after success. **Stop homing** or Escape cancels an active attempt and keeps playback locked until a successful retry; **Disconnect** leaves without homing. Failure and timeout show an error with a retry option. Every reconnect opens a fresh dialog. Connecting disables the motor and requires a fresh home. Disconnect before switching transports; the player never reconnects automatically. The firmware keeps BLE and Wi-Fi builds mutually exclusive.

The tested hardware is an R+D preconfigured 57AIM30 Gold motor at 800 steps/revolution and a classic ESP32 with 16 MB flash. Other hardware configurations require separate verification.

## USB firmware installer

Click **Flash firmware** in the header to install this fork without a firmware development environment. The installer pauses playback, disconnects the player transport, and keeps player controls locked until its dialog closes. Chrome/Edge with Web Serial on Windows are the initial target; HTTPS or localhost is required. Unsupported browsers show an explanation. This feature does not change the player's existing launcher requirements.

Choose **Gold motor · 800 steps/rev · classic ESP32 · 16 MB** only when it matches your hardware. Switch motor power off while leaving the controller powered by a USB data cable, then confirm that the installation will replace the old firmware and erase saved controller settings. Click **Choose USB port and install**. Keep USB connected until completion; hold BOOT during connection if the board does not enter its bootloader automatically. Close the installer and reconnect afterward. Homing is always a separate user action.

The bundled firmware is `2.0.10-adaptive-window`, built with `gold_ble_diagnostic` (USB + Bluetooth). Before any device access, the installer downloads and checks all four images against the release manifest. It rejects a chip other than classic ESP32 or flash other than 16 MB before erase/write. This identifies the controller, not the motor, motor switch settings, or mechanical geometry. The installer performs a full flash erase and writes the bootloader, partition table, OTA initialization data, and application at their documented offsets. Each write is verified against the device checksum. A failed write does not reset into the incomplete firmware. Successful installation never reconnects, homes, or resumes playback automatically.

Flashing uses locally bundled `esptool-js` 0.7.1 and SparkMD5 3.0.2; there are no CDN requests. The installer and `firmware/` assets can be served over HTTPS as static files. The rest of the player still uses its existing local-session lifecycle until a hosted-player mode is added.

For maintainers, run `python local-player/package-firmware.py` using a Python environment containing PlatformIO. It builds `gold_ble_diagnostic` and exports the four images and `firmware/manifest.json`; it never uploads. `--skip-build` exports an existing build only if current. The exporter checks the hardware flags, image type, and application partition layout. Users consume these prebuilt files and do not run the exporter. Rebuild and export together when firmware changes, and deploy the manifest and binaries together. Do not substitute `firmware_merged.bin`: that legacy image is padded across the entire flash.

## Media and playback

Open a folder, browse its subfolders, and choose a video. A funscript with the same case-sensitive filename stem in the same folder is matched automatically. You can also select/drop a video and script together. Unmatched videos can play without motion. Folder browsing does not modify files or interrupt the current video; selecting another video pauses old motion.

Use a browser-supported video format. Video and script files remain on your computer, and the original scripts are never rewritten. Media contents are not sent to the local Python server or a cloud service.

The seek bar, play/pause, volume and fullscreen controls sit directly beneath the video. Clicking the video or pressing Space toggles playback. Escape and Stop pause playback and stop motion. Seeking while paused does not move the device. Starting or seeking during playback waits for a three-second alignment and a 250 ms settling interval before video resumes. Stop cancels pending alignment and queued targets.

Buffering, playback-rate changes and hiding the page pause/resynchronize motion. Timing uses the video's clock and native funscript endpoints, including fractional timestamps; outgoing durations are rounded to the firmware's integer milliseconds.

## Motion settings

- **Minimum / maximum depth:** map the script into a selected range of usable travel. Changing the range pauses, realigns, and resumes when appropriate. Equal limits hold a fixed position.
- **Reverse direction:** mirrors the script inside the selected range. Changes resynchronize playback. The preference is remembered per exact video filename in this browser.
- **Smooth strokes:** optionally removes intermediate monotonic points and short reversal jitter, preserving major endpoints and sustained holds. This changes easing; turn it off to use the original targets.
- **Intensity:** a fixed timeline scale across scripts, from blue for stillness to red at one full out-and-back stroke per second. It reflects the original script and playback rate.
- **Device advance:** 0–1000 ms, default 100 ms. Sends upcoming motion ahead of the video to compensate for a steady control delay. Changes blend into upcoming strokes without restarting playback. The setting is remembered in the browser.

## Current monitoring and adaptive depth

Supported firmware enables current reporting automatically on connection. USB, direct Bluetooth and the bridge share the same monitoring path. A silent subscription is retried at most once every three seconds, with one request outstanding. Turning monitoring off, disconnecting, or encountering a write error prevents automatic retries.

The Motor load · experimental panel groups the current readings, resistance indicator, adaptive controls, and a 30-second graph of filtered current, the YES cutoff, and requested position/speed. Current telemetry is reported at 25 Hz. The signal uses ADC units; it is not calibrated force or torque.

The detector compares filtered current with a time-weighted average of up to five seconds of accepted moving readings. It warms up after 800 ms and at least five observations. The YES margin is the larger of 0.6 ADC percentage points or 1.5% of the moving mean. Two readings above the threshold over at least 40 ms activate YES. Release requires 200 ms below the smaller release threshold. Learning pauses during a pending rise or YES so sustained higher current does not raise its own threshold.

Holds and stale data produce an unknown state. Duplicate reports cannot refresh YES. Pause/Stop clears evidence while retaining the learned average. Homing and reconnecting clear learning. The detector runs directly on current samples; the retired motion-matching, whole-stroke peak, manual average-freeze and unloaded-reference experiments are removed.

**Reduce stroke on resistance** defaults off and requires firmware capability `adaptiveDepth: 3` (2.0.10-adaptive-window). The browser relays the direct YES/NO decision; the controller owns the adaptive range and timing. After gathering one second of valid history, at least 250 ms YES in the last second of valid input shortens the stroke; less YES grows it. Unknown input pauses the history clock and adjustment. Missing relay heartbeats freeze adjustment after 600 ms.

Shortening and recovery rates are independently adjustable between 1 and 30 seconds. They describe the full transition between 100% and 10% of the selected range; partial adjustments take proportionally less time. The range follows carriage position within the normal depth limits. Active targets may shorten within braking constraints; expansion applies to subsequent moves. Adaptive mapping does not invent a reversal or recenter the carriage.

In the regular view the graph and adaptive controls live inside Motor load. Fullscreen temporarily moves these same controls into its overlay, then restores them on exit. Fullscreen shows the compact YES/NO indicator, adaptive toggle and timing sliders, plus the bottom playback controls. Graphs, ADC values, averages, threshold statistics and detailed adaptive diagnostics are hidden. The indicator and adaptive relay continue updating while the graph is hidden.

Set an idle reference only while stopped and homed; it offsets the plot. The graph retains its established fixed 150 ms visualization alignment.

## Diagnostics

The monitor retains the latest reading and a running count. The graph keeps its bounded 30-second history. CSV export and sample-recording storage have been removed.

The local bridge logs connection errors and write timing in `%USERPROFILE%\.ossm-flow\logs\bridge.jsonl` on Windows, rotated at 1 MB. It does not log media or script contents. Device faults, radio loss, unresponsive firmware or an excessive command backlog stop the session and require reconnection/homing.

## Limits and safety

The firmware reserves 10 mm at each rail end after homing. Sensorless homing still touches the physical ends to measure travel. These limits depend on correct geometry and motor scaling; queued pulses, calibration error and mechanical overshoot still matter.

This is experimental software controlling moving machinery. Speed, acceleration, friction and setup changes affect motor current. Adaptive depth is not a calibrated force limit or an emergency stop. Software cannot guarantee stop delivery after a browser crash, computer sleep or failed control link. Use Stop before closing the page and keep a physical motor-power cutoff available.

## Verification

Run `node --test local-player/tests` from the repository root, or `npm test` in this directory. Tests cover playback timing and cancellation, all three transports, direct current detection, pause/home/reset boundaries, telemetry recovery, adaptive relay behavior, bounded storage, firmware package integrity, hardware mismatch rejection, write verification and error cleanup.

Python mock-radio tests: `python -B -m unittest discover -s local-player/tests -p test_bridge.py` after running the launcher once to install its dependencies. Browser checks use neutral media and simulated telemetry, including actual fullscreen transitions, a hidden graph with a live indicator, and narrow layouts. These checks do not connect to hardware.
