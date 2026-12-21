#pragma once
#include <stddef.h>
#include <stdint.h>
#include "CommandProtocol.h"

// Incremental framing supports adjacent arrays and newlines, including quoted
// brackets. A timed-out/oversized frame is discarded through its closing bracket.
class SerialFramer {
public:
    enum class Result { None, Complete, Rejected };
    Result feed(char c, uint32_t now) {
        Result result = Result::None;
        if (_discard && (c == '\n' || c == '\r')) { reset(); return Result::None; }
        if (_depth == 0) {
            if (c != '[') return Result::None;
            _length = 0; _quoted = _escaped = _discard = false;
        }
        _lastByteAt = now;
        if (_length < CommandProtocol::maxMessageBytes && !_discard) _data[_length++] = c;
        else if (!_discard) { _discard = true; result = Result::Rejected; }
        if (_quoted) {
            if (_escaped) _escaped = false;
            else if (c == '\\') _escaped = true;
            else if (c == '"') _quoted = false;
        } else if (c == '"') _quoted = true;
        else if (c == '[' || c == '{') ++_depth;
        else if (c == ']' || c == '}') {
            if (--_depth == 0) {
                _data[_length] = '\0';
                return _discard ? result : Result::Complete;
            }
        }
        return result;
    }
    bool expire(uint32_t now, uint32_t timeout) {
        if (_depth && !_discard && uint32_t(now - _lastByteAt) >= timeout) {
            _discard = true;
            return true;
        }
        return false;
    }
    void reset() { _depth = 0; _length = 0; _discard = _quoted = _escaped = false; }
    const char* data() const { return _data; }
    size_t size() const { return _length; }
private:
    char _data[CommandProtocol::maxMessageBytes + 1]{};
    size_t _length = 0;
    uint32_t _depth = 0;
    uint32_t _lastByteAt = 0;
    bool _discard = false, _quoted = false, _escaped = false;
};
