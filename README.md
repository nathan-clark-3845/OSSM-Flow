<h1 align="center">OSSM Flow</h1>

<p align="center"><strong>Video + funscript, together.</strong><br>
A local player and XToys OSSM firmware fork for synchronized playback and experimental adaptive stroke control.</p>

<p align="center">
  <a href="#quick-start">Quick start</a> ·
  <a href="#supported-hardware">Supported hardware</a> ·
  <a href="#install-the-firmware">Firmware installer</a> ·
  <a href="local-player/README.md">Player guide</a>
</p>

Flow is a desktop-launched app with a browser interface, developed and tested on Windows. Your videos and funscripts stay on your computer, and the original files remain untouched.

> [!WARNING]
> Experimental hobby software controlling moving machinery. Use a physical motor-power cutoff. Motor-current feedback is not a calibrated force limit or an emergency stop. Only the hardware configuration listed below has been tested.

![OSSM Flow player with a folder library, bottom playback controls, direction and smoothing settings, and a script intensity heatmap.](docs/images/player-overview.png)

*The player with neutral sample media. Screenshots use simulated device readings; no hardware is connected.*

## What it does

- **Local media library:** browse folders and automatically match videos with their funscripts.
- **Synchronized playback:** smoothly realign the device when starting or seeking, and wait before resuming the video. Seeking while paused does not move it.
- **Motion adjustments:** change minimum/maximum depth, reverse direction with a preference remembered per video, and optionally smooth strokes and reduce datapoints for dense scripts.
- **Timeline tools:** see script intensity on a consistent heatmap scale and adjust device advance to compensate for a steady connection delay.
- **Three connection options:** USB, direct Bluetooth, or a local WebSocket-to-Bluetooth bridge for browsers such as Firefox.
- **Motor-load feedback:** view live current readings, resistance indication, and adaptive-stroke status together.
- **Required homing:** every connection opens a homing dialog with progress and elapsed time. You explicitly start homing, then acknowledge completion before playback unlocks.
- **Built-in firmware installer:** install the bundled firmware over USB without PlatformIO or firmware development tools.

## Adaptive stroke reduction

The feature at the heart of this fork is **Reduce stroke on resistance**. When the current-based detector sees persistent resistance, the firmware gradually shortens the stroke around the carriage's current position. As resistance clears, it gradually restores your selected range.

Shortening and recovery timing can be adjusted independently during playback, and your normal depth settings remain the outer limits. It uses the existing current-sensing signal, so no additional force sensor is required. The feature is optional and defaults off.

![Motor load panel showing simulated current readings, a resistance indicator, adaptive shortening and recovery controls, and a current-and-motion graph.](docs/images/motor-load.png)

*Simulated resistance and motion demonstrate the monitor and adaptive controls. Current also changes with speed, acceleration, friction, and mechanical setup.*

## Quick start

1. **Get the project:** [download the ZIP](https://github.com/nathan-clark-3845/OSSM-Flow/archive/refs/heads/main.zip) and extract it, or clone this repository.
2. **Have Python available:** install Python 3.10 or newer with the Windows Python launcher if you do not already have it. Flow can also use an existing PlatformIO Python environment.
3. **Double-click `Start Player.bat`.** The first launch needs internet access to install dependencies outside the project folder. No npm installation or firmware build is needed to use the player.
4. **Keep the launcher window open.** The player opens at `http://127.0.0.1:8765`.
5. **Choose a connection and connect the OSSM.** Install the bundled firmware first if needed, following the hardware and installer instructions below.
6. **Complete the required homing dialog.** Clear the mechanism, click **Start homing**, and click **Continue** after success. Connecting alone does not start homing or movement.
7. **Open a folder and select a video.** A funscript with the same filename stem in the same folder is matched automatically. Adjust your range and start playback.

### Choose a connection

| Connection | Browser on the tested Windows setup | How it connects |
| --- | --- | --- |
| USB cable | Chrome / Edge | Browser Web Serial → controller |
| Bluetooth (direct) | Chrome / Edge | Browser Web Bluetooth → OSSM |
| WebSocket (Bluetooth bridge) | Firefox, Chrome / Edge | Browser → local server → PC Bluetooth → OSSM |

The bridge uses the PC's Bluetooth radio; it is not a Wi-Fi connection to the ESP32. Disconnect before switching transports.

Closing the launcher pauses playback, requests stop/disable, and disconnects the player. Keep the physical cutoff available: software stop delivery depends on the control connection. Later launches can work offline once dependencies are installed. After updating, restart the launcher and reload the page.

See the [player guide](local-player/README.md) for all playback settings, connection details, and troubleshooting.

## Supported hardware

**Tested configuration:**

| Component | Configuration |
| --- | --- |
| Motor | R+D preconfigured 57AIM30 “Gold” |
| Motor scaling | 800 steps/revolution |
| Controller | Classic ESP32 with 16 MB flash |
| Bundled firmware | `2.0.10-adaptive-window` |
| Installer build | `gold_ble_diagnostic` — USB + Bluetooth |

Other motor/controller variants are untested and may need different firmware settings, especially motor scaling and current-based resistance detection. The generic legacy build uses 2000 steps/revolution and must not be assumed to match the Gold motor. BLE and Wi-Fi firmware builds are mutually exclusive.

## Install the firmware

Open Flow in Chrome or Edge and click **Flash firmware**. The built-in installer uses the prebuilt package for the hardware profile above; you do not need PlatformIO or firmware development tools. The player itself still needs its local launcher.

1. Confirm that your hardware matches the bundled profile.
2. Switch **motor power off**, keeping the controller powered through a USB data cable.
3. Select the profile and confirm firmware replacement and erasure of saved controller settings.
4. Choose the USB port and keep the cable connected until installation finishes.
5. Close the installer and reconnect. Homing remains a separate, explicit action.

The installer stops playback, releases the active connection, checks the package, rejects a different chip or flash size before erasing, and verifies each image after writing. It cannot identify the motor or its switch settings. Installation never starts homing or playback automatically.

> [!NOTE]
> Physical testing of the browser installer is still outstanding. Its automated checks use simulated USB hardware.

Read the [full installer instructions](local-player/README.md#usb-firmware-installer) before proceeding. The XToys website's automatic installer installs upstream firmware and replaces this fork's changes.

## Safety and testing limits

The firmware reserves **10 mm at each rail end after homing**, but sensorless homing still touches the physical ends to measure travel. Correct geometry and motor scaling are essential. Keep the mechanism clear during homing, and complete a fresh home after every reconnect.

Adaptive depth is a rough response to motor-current changes, not a calibrated force measurement or a substitute for an emergency stop. Speed, acceleration, friction, and setup changes affect the signal. A physical motor-power cutoff remains necessary; software cannot guarantee stop delivery after a browser crash, computer sleep, or a failed connection.

Multiple hour-long scripts have completed successfully on the developer's setup, with no unexpected movements or disconnects during those runs. That experience only covers the tested configuration and conditions; it does not establish reliability on other hardware.

## Privacy and local data

Video and script contents are processed in the browser and are not uploaded to the local Python server or a cloud service. Per-video direction preferences and timing settings are stored in that browser.

Dependencies and rotating connection logs are stored outside the project under `%USERPROFILE%\.ossm-flow` on Windows (`runtime` and `logs`), or `~/.ossm-flow` on other systems. Logs do not intentionally record media or script contents, but error messages can include device or system details, so treat them as private.

<details>
<summary>Sharing source files and firmware</summary>

Keep recovery flash dumps, device backups, audit records, compiled debug artifacts, local media, caches, and credentials outside the project. Ignore/export rules help, but a manually created ZIP does not automatically respect `.gitignore`.

The bundled firmware is a fresh build, not a readback from a configured controller. Build-time path mapping removes local home/checkout paths from distributed firmware, and the exporter rejects images containing those paths. Wi-Fi examples are placeholders. Public upstream authorship and third-party license notices are retained.

</details>

## Development and AI involvement

This project is **heavily AI-assisted / vibecoded**, including the player, firmware changes, and automated tests. The developer directs the features and performs the hands-on hardware testing.

Automated checks cover playback timing, cancellation, transports, current monitoring, adaptive control, firmware packaging, and simulated installation. Browser checks use neutral media and simulated readings. These checks do not prove physical safety.

<details>
<summary>Run checks and build the firmware package</summary>

From the repository root:

```powershell
node --test local-player/tests
python -B -m unittest discover -s local-player/tests -p test_bridge.py
```

The Python tests require the player's installed dependencies; run the launcher once first. Native firmware tests are in [`test/native`](test/native) and currently require the Visual Studio Build Tools setup referenced by [`run.cmd`](test/native/run.cmd).

Maintainers can build and export the installer package with PlatformIO's Python environment:

```powershell
python -B local-player/package-firmware.py
```

This builds and packages only; it does not upload to hardware. Rebuild and export together when firmware changes, and distribute the manifest and binaries together.

</details>

| Documentation | Contents |
| --- | --- |
| [Player guide](local-player/README.md) | Connections, playback, motion settings, current monitoring, and installer details |
| [Firmware changes](STABILITY-FIXES.md) | Implementation and stability notes |
| [Command protocol](PROTOCOL.md) | Firmware command reference |

## Feedback

Feature requests, bug reports, and implementation reviews are welcome in [GitHub Issues](https://github.com/nathan-clark-3845/OSSM-Flow/issues). Feedback on other OSSM motor/controller variants is especially useful. Include your hardware, firmware version, connection method, and steps to reproduce; leave out private media and personal logs.

## Credits

Based on [XToys OSSM firmware](https://github.com/denialtek/XToys-OSSM-Firmware) for the [KinkyMakers OSSM](https://github.com/KinkyMakers/OSSM-hardware), with a local fork of [StrokeEngine](https://github.com/denialtek/StrokeEngine).

Browser flashing uses [Espressif esptool-js](https://github.com/espressif/esptool-js) and [SparkMD5](https://github.com/satazor/js-spark-md5). Their licenses are included in [`local-player/vendor`](local-player/vendor); StrokeEngine's license is included in [`lib/StrokeEngine`](lib/StrokeEngine).
