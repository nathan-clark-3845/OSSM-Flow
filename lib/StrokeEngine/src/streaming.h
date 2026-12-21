#pragma once
#include <pattern.h>
#include <stdint.h>

struct Movement {
    unsigned int position = 0;
    unsigned int time = 0;
    unsigned int strokeEnd = 101, strokeTime = 0;
};

class LivePosition : public Pattern {
public:
    static constexpr unsigned int capacity = 10;
    LivePosition() : Pattern("") {}

    // Preserve the original overflow policy: retain the ten newest commands.
    bool addPosition(unsigned int position, unsigned int time, unsigned int strokeEnd = 101, unsigned int strokeTime = 0) {
        if (position > 100 || time > 120000) return false;
        if (strokeEnd != 101 && (strokeEnd > 100 || strokeTime < 10 || strokeTime > 120000)) return false;
        if (_count == capacity) {
            _head = (_head + 1) % capacity;
            --_count;
            ++_overflows;
        }
        const unsigned int tail = (_head + _count) % capacity;
        _pending[tail].position = position;
        _pending[tail].time = time;
        _pending[tail].strokeEnd = strokeEnd; _pending[tail].strokeTime = strokeTime;
        ++_count;
        return true;
    }

    void clear() { _head = _count = 0; _nextMove.skip = true; }
    void reset(int actualPosition) { clear(); _lastPos = actualPosition; _index = -1; }
    unsigned int pending() const { return _count; }
    uint32_t overflows() const { return _overflows; }
    void setTimeOfStroke(float = 0) override {}
    unsigned int lastDurationMs() const { return _lastDurationMs; }
    unsigned int lastStrokeTime() const { return _lastStrokeTime; }
    int lastStrokeEnd() const { return _lastStrokeEnd; }
    void setCurrentPosition(int position) { _lastPos = position; }

    motionParameter nextTarget(unsigned int index) override {
        _nextMove.skip = true;
        if (_count == 0) return _nextMove;
        const Movement movement = _pending[_head];
        _head = (_head + 1) % capacity;
        --_count;
        _lastDurationMs = movement.time;
        _timeOfStroke = static_cast<float>(constrain(movement.time / 1000.0, 0.01, 120.0));
        const int newPos = static_cast<int>(movement.position * _stroke / 100) + (_depth - _stroke);
        _lastStrokeEnd = movement.strokeEnd <= 100 ? int(movement.strokeEnd * _stroke / 100) + (_depth - _stroke) : newPos;
        _lastStrokeTime = movement.strokeEnd <= 100 ? movement.strokeTime : (movement.time < 10 ? 10 : movement.time);
        const int distance = abs(_lastPos - newPos);
        _nextMove.stroke = newPos;
        _nextMove.speed = distance == 0 ? 1 : int(1.5 * distance / _timeOfStroke);
        if (_nextMove.speed < 1) _nextMove.speed = 1;
        _nextMove.acceleration = int(3.0 * _nextMove.speed / _timeOfStroke);
        if (_nextMove.acceleration < 1) _nextMove.acceleration = 1;
        _nextMove.skip = false;
        _lastPos = newPos;
        _index = index;
        return _nextMove;
    }

private:
    unsigned int _lastDurationMs = 10, _lastStrokeTime = 10;
    int _lastStrokeEnd = 0;
    Movement _pending[capacity];
    unsigned int _head = 0;
    unsigned int _count = 0;
    uint32_t _overflows = 0;
    int _lastPos = 0;
};

extern LivePosition* const livePosition;
