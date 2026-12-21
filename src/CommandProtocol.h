#pragma once
#include <ArduinoJson.h>
#include <cmath>
#include <cstring>

namespace CommandProtocol {
constexpr size_t maxMessageBytes = 2048;
constexpr size_t documentCapacity = 4096;
constexpr size_t maxCommands = 32;

inline bool number(JsonVariantConst value, float minimum, float maximum) {
    if (!value.is<float>()) return false;
    const float parsed = value.as<float>();
    return std::isfinite(parsed) && parsed >= minimum && parsed <= maximum;
}
inline bool integer(JsonVariantConst value, int minimum, int maximum) {
    return value.is<int>() && value.as<int>() >= minimum && value.as<int>() <= maximum;
}
inline bool text(JsonVariantConst value, size_t minimum, size_t maximum) {
    if (!value.is<const char*>()) return false;
    const JsonString string = value.as<JsonString>();
    const size_t length = std::strlen(string.c_str());
    if (string.size() != length) return false;
    return length >= minimum && length <= maximum;
}
inline bool isAction(JsonObjectConst command, const char* action) {
    const char* actual = command["action"];
    return actual && std::strcmp(actual, action) == 0;
}
inline bool validateCommand(JsonObjectConst command, unsigned int patterns, float maximumSpeed, float minimumTravel = 10.01f) {
    if (!text(command["action"], 1, 32)) return false;
    if (isAction(command, "move")) {
        return integer(command["position"], 0, 100) && integer(command["time"], 0, 120000)
            && (!command.containsKey("replace") || command["replace"].is<bool>())
            && ((!command.containsKey("strokeEnd") && !command.containsKey("strokeTime"))
                || (integer(command["strokeEnd"], 0, 100) && integer(command["strokeTime"], 10, 120000)));
    }
    if (isAction(command, "home")) {
        const char* type = command["type"];
        if (!type || !text(command["type"], 1, 10)) return false;
        if (std::strcmp(type, "sensorless") == 0) return true;
        if (std::strcmp(type, "manual") == 0) return number(command["length"], minimumTravel, 1000);
        if (std::strcmp(type, "sensor") == 0) {
            const char* side = command["side"];
            return side && (std::strcmp(side, "front") == 0 || std::strcmp(side, "back") == 0)
                && (!command.containsKey("length") || number(command["length"], minimumTravel, 1000));
        }
        return false;
    }
    if (isAction(command, "setAdaptiveDepth")) return command["enabled"].is<bool>()
        && (!command.containsKey("detected") || command["detected"].is<bool>())
        && (!command.containsKey("downMs") || integer(command["downMs"], 1000, 60000))
        && (!command.containsKey("upMs") || integer(command["upMs"], 1000, 60000));
    if (isAction(command, "monitorCurrent")) return command["enabled"].is<bool>();
    if (isAction(command, "setPattern")) return integer(command["pattern"], 0, int(patterns) - 1);
    if (isAction(command, "setSpeed")) return number(command["speed"], 0, 100);
    if (isAction(command, "setStroke")) return number(command["stroke"], 0, 100);
    if (isAction(command, "setDepth")) return number(command["depth"], 0, 100);
    if (isAction(command, "setSensation")) return number(command["sensation"], -100, 100);
    if (isAction(command, "setPhysicalTravel")) return number(command["travel"], minimumTravel, 1000);
    if (isAction(command, "setup") || isAction(command, "retract") || isAction(command, "extend")) {
        return !command.containsKey("speed") || number(command["speed"], 0.01f, maximumSpeed);
    }
    if (isAction(command, "configureBluetooth")) return text(command["name"], 1, 29);
    if (isAction(command, "configureWebsocket")) {
        return text(command["ssid"], 1, 32) && text(command["password"], 0, 63);
    }
    return isAction(command, "startStreaming") || isAction(command, "stop")
        || isAction(command, "connected") || isAction(command, "disable")
        || isAction(command, "version") || isAction(command, "getPatternList");
}

inline bool parse(JsonDocument& document, const char* data, size_t length,
                  unsigned int patterns, float maximumSpeed, float minimumTravel = 10.01f) {
    if (!data || length == 0 || length > maxMessageBytes || std::memchr(data, '\0', length)) return false;
    // ArduinoJson stops at the first complete document. Check framing too, so a
    // valid array followed by garbage or another array cannot execute a prefix.
    unsigned int depth = 0;
    bool quoted = false, escaped = false, started = false, finished = false;
    for (size_t i = 0; i < length; ++i) {
        const char c = data[i];
        if (finished) { if (c != ' ' && c != '\r' && c != '\n' && c != '\t') return false; continue; }
        if (!started) {
            if (c == ' ' || c == '\r' || c == '\n' || c == '\t') continue;
            if (c != '[') return false;
            started = true;
        }
        if (quoted) {
            if (escaped) escaped = false;
            else if (c == '\\') escaped = true;
            else if (c == '"') quoted = false;
        } else if (c == '"') quoted = true;
        else if (c == '[' || c == '{') ++depth;
        else if (c == ']' || c == '}') { if (depth == 0) return false; if (--depth == 0) finished = true; }
    }
    if (!started || !finished || quoted) return false;
    const auto error = deserializeJson(document, data, length);
    if (error || document.overflowed() || !document.is<JsonArray>()) return false;
    const JsonArrayConst commands = document.as<JsonArrayConst>();
    if (commands.size() == 0 || commands.size() > maxCommands) return false;
    for (JsonVariantConst item : commands) {
        if (!item.is<JsonObjectConst>() || !validateCommand(item.as<JsonObjectConst>(), patterns, maximumSpeed, minimumTravel)) return false;
    }
    return true;
}
} // namespace CommandProtocol
