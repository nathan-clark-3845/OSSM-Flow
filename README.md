# OSSM Flow

A local video and funscript player with an XToys OSSM firmware fork, focused on synchronized playback and experimental adaptive stroke control.

Flow is a desktop-launched app with a browser interface. It is developed and tested on Windows. Videos and funscripts stay on your computer, and the original files remain unchanged.

## Features

- Folder library with automatic matching of videos and funscripts.
- Direction inversion remembered per video, adjustable minimum/maximum depth, and optional stroke smoothing and datapoint reduction.
- Synchronized seeking: playback waits for controlled device realignment; seeking while paused does not move the device.
- An intensity heatmap with a consistent scale across scripts, plus adjustable device advance for steady connection delay.
- USB, direct Bluetooth, and a local WebSocket-to-Bluetooth bridge.
- Live motor-current graph and resistance indication, grouped with adaptive-stroke controls.
- Experimental stroke reduction and recovery based on current feedback, with independently adjustable timing.
- A built-in USB firmware installer using a prebuilt package for the supported hardware profile.

## Start the player

1. Install Python 3.10 or newer if neither Python nor PlatformIO's Python environment is available.
2. Double-click **Start Player.bat**. The first launch installs dependencies in the current user's application-data directory and needs internet access. No npm installation or firmware build is required to use the player.
3. Keep the launcher window open. The interface opens at `http://127.0.0.1:8765`.
4. Open a folder, select a video and matching funscript, choose the connection, and connect the OSSM.
5. Complete the required homing dialog after connection: clear the mechanism, click **Start homing**, then **Continue** after completion.

Chrome/Edge on the tested Windows setup support direct USB and Bluetooth. The local Bluetooth bridge allows playback control in Firefox without browser Bluetooth support. The bridge connects through the PC's Bluetooth radio; it is not a Wi-Fi connection to the ESP32.

Closing the launcher pauses playback, requests stop/disable, and disconnects the player. Restart the launcher and reload the page after updating the project. Later launches can work offline once dependencies are installed.

See the [player guide](local-player/README.md) for playback, connection, and troubleshooting details.

## Supported hardware

The tested configuration is:

| Component | Configuration |
| --- | --- |
| Motor | R+D preconfigured 57AIM30 “Gold” |
| Motor scaling | 800 steps/revolution |
| Controller | Classic ESP32 with 16 MB flash |
| Bundled firmware | `2.0.10-adaptive-window` |
| Installer build | `gold_ble_diagnostic`: USB + Bluetooth |

Other motor/controller variants are untested and may need different firmware settings, especially motor scaling and current-based resistance detection. The generic legacy build uses 2000 steps/revolution and must not be assumed to match the Gold motor. BLE and Wi-Fi firmware builds are mutually exclusive.

## Install the firmware

Open Flow and click **Flash firmware**. This installs the fork over USB without PlatformIO or other firmware development tools. The player itself still uses the local launcher described above.

The installer stops playback and releases the active connection. Select the matching hardware profile, switch motor power off while keeping the controller powered through a USB data cable, and confirm replacement of the firmware and erasure of saved controller settings. Then choose the USB port and install.

The installer checks the package before accessing USB, rejects a different chip or flash size before erasing, and verifies each image after writing. It cannot identify the motor or its switch settings. Installation never starts homing or playback automatically. Physical testing of the browser installer is still outstanding; its automated checks use simulated USB hardware.

The XToys website's automatic installer installs upstream firmware, replacing the changes in this fork. Use Flow's installer for the bundled build. Read the [installer instructions](local-player/README.md#usb-firmware-installer) before proceeding.

## Adaptive stroke control and safety

Flow's detector uses motor current as a rough indication of resistance. Persistent resistance gradually shortens the stroke; as resistance clears, the firmware restores the selected range. Normal depth settings remain the outer limits. No additional force sensor is required.

Motor current also changes with speed, acceleration, friction, and mechanical setup. Adaptive reduction is not a calibrated force limit or an emergency stop. The firmware reserves 10 mm at each rail end after homing, but sensorless homing still touches the physical ends. Correct geometry and motor scaling are essential.

This is experimental hobby software controlling moving machinery. Use a physical motor-power cutoff; software stop delivery depends on the control connection. Keep the mechanism clear while homing, and require a fresh home after reconnecting. Tests only cover the configuration and conditions tested.

## Development and validation

This project is heavily AI-assisted, including player code, firmware changes, and automated tests. Feature decisions and hands-on hardware testing have been directed by the developer. Successful runs of multiple hour-long scripts on the tested setup had no unexpected movements or disconnects; that experience does not establish reliability on other hardware.

Automated checks cover playback timing, cancellation, transports, current monitoring, adaptive control, firmware packaging, and simulated installation. Browser checks use neutral media and simulated device readings. They do not prove physical safety.

```powershell
node --test local-player/tests
python -B -m unittest discover -s local-player/tests -p test_bridge.py
```

The Python tests require the player's installed dependencies; run the launcher once first. Native firmware tests are in `test/native` and currently require the Visual Studio Build Tools setup referenced by `run.cmd`.

Maintainers can build and export the installer package with PlatformIO's Python environment:

```powershell
python -B local-player/package-firmware.py
```

This command builds and packages only; it does not upload to hardware. Build-time path mapping removes local home/checkout paths from distributed firmware, and the exporter rejects images containing those paths.

See [firmware changes](STABILITY-FIXES.md), the [command protocol](PROTOCOL.md), and the [player guide](local-player/README.md) for implementation details.

## Privacy and sharing

Media and script contents are processed in the browser. Per-video direction preferences and timing settings are stored in that browser. Local dependencies and rotating connection logs are stored outside the project folder under `%USERPROFILE%\.ossm-flow` on Windows (`runtime` and `logs`), or `~/.ossm-flow` on other systems. Logs do not intentionally record media or script contents, but error messages can include device or system details; treat them as private.

Recovery flash dumps, device backups, development audit records, compiled debug artifacts, local media, caches, and credentials do not belong in a public release. Keep them outside the project. Ignore/export rules provide a second layer of protection; a manually created ZIP does not automatically respect `.gitignore`.

The firmware package contains a fresh build, not a readback from a configured controller. Wi-Fi examples in source and documentation are placeholders. The repository retains public upstream authorship and third-party license notices.

## Credits

Based on the [XToys](https://xtoys.app) firmware interface for the [KinkyMakers OSSM](https://github.com/KinkyMakers/OSSM-hardware), with a local fork of [StrokeEngine](https://github.com/denialtek/StrokeEngine). Browser flashing uses [Espressif esptool-js](https://github.com/espressif/esptool-js) and SparkMD5; their licenses are included in `local-player/vendor`.
