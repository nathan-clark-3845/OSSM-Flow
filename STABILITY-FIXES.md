# Firmware changes and validation

The current fork reports firmware `2.0.10-adaptive-window` and command API `2.0`. This document describes the implementation. Local hardware identifiers, recovery dumps, installation records, and development transcripts are kept outside the public project.

## Streaming and command handling

- StrokeEngine uses fixed movement slots and bounded queues. Repeated positions do not submit zero speed or acceleration.
- Commands are parsed and validated as complete batches before dispatch. Invalid fields, ranges, oversized input, malformed frames, and queue exhaustion are rejected.
- Serial framing is incremental, with bounded work per loop and a partial-frame timeout. Bluetooth supports fragmented array messages.
- Transport callbacks enqueue commands; the main loop owns ordinary parsing and dispatch. Homing tasks publish results to the main loop.
- Stop/disable cancels pending targets. Normal stop retains home and streaming mode; reconnects, faults, resets, and fresh homing invalidate stale motion.
- Motor initialization precedes transport setup. Homing has cooperative cancellation and a deadline. Task creation and driver faults fail disabled.
- BLE and Wi-Fi cannot be compiled into the same build. Both can coexist with USB in their respective profiles.

## Current monitoring and adaptive depth

Current telemetry is available over USB and Bluetooth. The player retries a silent current subscription with bounded requests and compares filtered current against a rolling moving-current average. Unknown, stale, and paused readings do not become evidence of resistance.

The browser relays the direct YES/NO indication. The firmware owns stroke reduction and recovery, stays within the selected depth limits, and freezes adjustment if relay input becomes stale. Adaptation follows carriage position without introducing a reversal or recentering. See the [player guide](local-player/README.md#current-monitoring-and-adaptive-depth) for timing and threshold details.

## Hardware profiles

| Environment | Transport and configuration |
| --- | --- |
| `esp32dev` | Legacy 2000-step scaling, USB + Bluetooth |
| `serial` | Legacy scaling, USB only |
| `wifi` | Legacy scaling, USB + Wi-Fi WebSocket |
| `gold_ble_diagnostic` | Tested Gold/800-step/16 MB profile, USB + Bluetooth |
| `gold_serial_diagnostic` | Gold/800-step/16 MB profile, USB only |
| `gold_serial_bench` | Gold USB diagnostic profile with reduced speed/acceleration for bench work |

Only the configuration documented in the [README](README.md#supported-hardware) has hands-on playback coverage. The generic environments are not interchangeable with the Gold profile. Physical limits depend on correct geometry and motor settings.

Build-only commands, with PlatformIO available:

```powershell
pio run -e gold_ble_diagnostic
```

Builds never upload by themselves. Compiler prefix maps remove the builder's checkout and PlatformIO home paths from firmware strings. `local-player/package-firmware.py` exports the browser installer package and rejects local paths in the images.

The legacy `firmware_merged.bin` is padded to the full flash size and is not a recovery backup. The browser installer instead distributes four separate images and explicitly confirms a full erase. Preserve device recovery copies privately before replacing an existing installation.

## Validation and limits

Automated player tests exercise playback timing, cancellation, all transports, monitoring, detector state, adaptive relay behavior, package integrity, mismatch rejection, and simulated flashing. Mock-radio tests cover bridge lifecycle and asset routing. Native tests exercise firmware parsing, framing, queue behavior, and engine state boundaries. Browser checks exercise real layout/fullscreen transitions using neutral media and simulated telemetry.

Multiple hour-long playback sessions completed on the tested setup without unexpected movements or disconnects. That observation is limited to the tested hardware and conditions. Browser-installer tests use simulated USB; a physical installation test remains outstanding.

Motor-current detection is not calibrated force sensing. The 10 mm end margins, command validation, homing rules, and software stopping do not replace a physical motor-power cutoff. Review the [safety notes](README.md#adaptive-stroke-control-and-safety) before use.
