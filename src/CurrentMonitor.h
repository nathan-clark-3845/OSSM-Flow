#pragma once
#include <cstdint>

// Observation only: this class never changes motor commands or homing limits.
// Units are 12-bit ADC counts, not amperes, torque or force.
class CurrentMonitor {
public:
    static constexpr uint32_t sampleIntervalMs = 10;
    static constexpr uint32_t reportIntervalMs = 40;
    bool enabled = false;
    bool ready = false;
    int raw = 0;
    float filtered = 0;
    uint32_t sampledAt = 0;
    uint32_t reportedAt = 0;

    void enable(bool value, uint32_t now) {
        enabled = value;
        ready = false;
        reportedAt = now;
    }
    bool sampleDue(uint32_t now) const {
        return enabled && (!ready || uint32_t(now - sampledAt) >= sampleIntervalMs);
    }
    void sample(int value, uint32_t now) {
        raw = value < 0 ? 0 : (value > 4095 ? 4095 : value);
        const uint32_t elapsed = now - sampledAt;
        // Restart after homing or a scheduling gap; don't blend stale history.
        if (!ready || elapsed > 250) filtered = float(raw);
        else filtered += (float(raw) - filtered) * (float(elapsed) / (150.0f + float(elapsed)));
        sampledAt = now;
        ready = true;
    }
    bool reportDue(uint32_t now) const {
        return enabled && uint32_t(now - reportedAt) >= reportIntervalMs;
    }
};
