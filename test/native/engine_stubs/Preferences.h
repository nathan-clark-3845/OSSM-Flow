#pragma once
#include <Arduino.h>
class Preferences {
public:
    void begin(const char*, bool) {}
    bool getBool(const char*, bool fallback) { return fallback; }
    size_t putString(const char*, const char* value) { return std::strlen(value); }
    size_t putBool(const char*, bool) { return 1; }
    void end() {}
};
