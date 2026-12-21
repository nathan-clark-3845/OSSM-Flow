#pragma once
#include <algorithm>
#include <cstdlib>
#include <stdint.h>
template <typename T> T constrain(T value, T low, T high) { return std::min(std::max(value, low), high); }
struct motionParameter { int stroke = 0, speed = 0, acceleration = 0; bool skip = false; };
class Pattern {
public:
    explicit Pattern(const char*) {}
    virtual void setTimeOfStroke(float value) { _timeOfStroke = value; }
    virtual motionParameter nextTarget(unsigned int) { return _nextMove; }
    void setDepth(int value) { _depth = value; }
    void setStroke(int value) { _stroke = value; }
protected:
    int _depth = 4500, _stroke = 1500, _index = -1;
    float _timeOfStroke = 1;
    motionParameter _nextMove;
};
