#pragma once
#include <algorithm>
#include <cmath>
#include <cstdint>

// Last second of VALID YES/NO time, independent of report rate. Unknown time
// advances neither history nor adjustment. Retain the completed window over gaps
// so valid input can resume immediately without another history warmup.
class ResistanceWindow {
    struct Segment { uint32_t ms; int state; } segments[256];
    unsigned int head = 0, count = 0;
    void remove(uint32_t ms) {
        Segment& s = segments[head];
        duration -= ms; if (s.state >= 0) known -= ms; if (s.state == 1) red -= ms;
        s.ms -= ms; if (!s.ms) { head = (head + 1) % 256; --count; }
    }
public:
    static constexpr uint32_t windowMs = 1000, triggerYesMs = 250;
    uint32_t duration = 0, known = 0, red = 0;
    void reset() { head = count = 0; duration = known = red = 0; }
    void add(int state, uint32_t ms) {
        if (!ms || state < 0) return;
        if (ms >= windowMs) { reset(); ms = windowMs; }
        if (count && segments[(head + count - 1) % 256].state == state) {
            segments[(head + count - 1) % 256].ms += ms;
        } else {
            if (count == 256) remove(segments[head].ms);
            segments[(head + count) % 256] = {ms, state}; ++count;
        }
        duration += ms; if (state >= 0) known += ms; if (state == 1) red += ms;
        while (duration > windowMs) remove(std::min(segments[head].ms, duration - windowMs));
    }
    bool ready() const { return duration == windowMs; }
    int drive() const { return !ready() ? 0 : red >= triggerYesMs ? 1 : -1; }
    float duty() const { return ready() ? float(red) / float(windowMs) : -1.0f; }
};

// The chosen range is a ceiling. Both endpoints move continuously, around the
// current carriage position, with a 10% minimum span and no forced full stroke.
class AdaptiveRange {
public:
    enum Phase { Normal = 0, Reduced = 1, Holding = 2, Recovering = 3 };
    Phase phase = Normal;
    bool enabled = false, started = false, everActive = false, afterHold = false;
    int input = -1, direction = 0, low = 0, high = 0;
    double lower = 0, upper = 0;
    uint32_t updatedAt = 0, lastAt = 0, downMs = 5000, upMs = 8000;
    ResistanceWindow window;
    void reset() { *this = AdaptiveRange(); }
    double scale() const { return high > low ? (upper - lower) / (high - low) : 1.0; }
    void tick(uint32_t now, int current, int minimum, int maximum) {
        if (!started || minimum != low || maximum != high) {
            low = minimum; high = maximum; lower = low; upper = high;
            lastAt = now; started = true; window.reset(); phase = Normal;
            return;
        }
        const uint32_t elapsed = now - lastAt;
        if (!elapsed) return;
        const uint32_t age = lastAt - updatedAt;
        const uint32_t knownMs = enabled && input >= 0 && age < 600 ? std::min(elapsed, 600 - age) : 0;
        if (knownMs) window.add(input, knownMs);
        lastAt = now;
        const bool fresh = input >= 0 && uint32_t(now - updatedAt) <= 600;
        const int drive = !enabled ? -1 : fresh ? window.drive() : 0;
        const double normalSpan = high - low, span = upper - lower;
        if (!(normalSpan > 0) || !(span > 0)) { phase = Normal; return; }
        // Never catch up a scheduling gap with one large range jump.
        const double dt = std::min(uint32_t(50), enabled ? knownMs : elapsed);
        const double change = normalSpan * 0.9 * dt / (drive > 0 ? downMs : upMs);
        const double c = std::max(lower, std::min(upper, double(current)));
        const double share = (c - lower) / span;
        if (drive > 0) {
            const double amount = std::min(change, std::max(0.0, span - normalSpan * 0.1));
            lower += amount * share; upper -= amount * (1 - share);
            if (amount > 0) everActive = true;
        } else if (drive < 0) {
            const double amount = std::min(change, std::max(0.0, normalSpan - span));
            lower -= amount * share; upper += amount * (1 - share);
            // Redistribute expansion when one endpoint reaches a normal limit.
            if (lower < low) { upper += low - lower; lower = low; }
            if (upper > high) { lower -= upper - high; upper = high; }
            lower = std::max(double(low), lower); upper = std::min(double(high), upper);
        }
        if (scale() >= 1 - 1e-9) { lower = low; upper = high; phase = Normal; }
        else if (drive > 0 && scale() > 0.100001) phase = Reduced;
        else if (drive < 0) phase = Recovering;
        else phase = Holding;
    }
    bool update(bool on, int detected, uint32_t now, int current, int minimum, int maximum,
                uint32_t shortenMs = 5000, uint32_t recoverMs = 8000) {
        tick(now, current, minimum, maximum);
        if (on != enabled) window.reset();
        enabled = on; input = detected; updatedAt = now;
        downMs = std::max(uint32_t(1000), std::min(uint32_t(60000), shortenMs));
        upMs = std::max(uint32_t(1000), std::min(uint32_t(60000), recoverMs));
        return false; // The worker safely retargets only forward shortenings.
    }
    void next(int original, int previous, uint32_t, uint32_t, int = INT32_MIN, int = INT32_MIN) {
        const int nextDirection = (original > previous) - (original < previous);
        afterHold = nextDirection == 0;
        if (nextDirection) direction = nextDirection;
    }
    int map(int original) const {
        if (!started || high <= low) return original;
        const double t = double(original - low) / (high - low);
        return int(std::lround(lower + t * (upper - lower)));
    }
    int mapAt(int original, uint32_t) const { return map(original); }
    int boundary(int original, uint32_t) const { return map(original); }
    // Never ask a moving driver to reverse for the sake of shrinking. Already
    // queued pulses and the maximum legal braking distance take precedence.
    static int safeShortening(int current, int queued, int originalTarget, int desired,
                              double velocity, int maxAcceleration) {
        const int sign = (originalTarget > current) - (originalTarget < current);
        if (!sign) return current;
        const double forwardSpeed = std::max(0.0, velocity * sign);
        const int braking = int(std::ceil(forwardSpeed * forwardSpeed / (2.0 * std::max(1, maxAcceleration)))) + 2;
        const int frontier = sign > 0 ? std::max(current, queued) : std::min(current, queued);
        const int safe = frontier + sign * braking;
        return sign > 0 ? std::min(originalTarget, std::max(desired, safe))
                        : std::max(originalTarget, std::min(desired, safe));
    }
};
