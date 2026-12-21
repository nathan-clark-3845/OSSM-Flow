#pragma once
#include <Arduino.h>
class FastAccelStepper {
public:
    bool enabled = false, running = false, stuckStop = false, holdMoves = false;
    int32_t position = 0, lastTarget = 0;
    uint32_t speed = 1000, acceleration = 1000;
    int32_t actualSpeedMilliHz = 0, queuedPosition = 0;
    unsigned int moveCalls = 0, forceStops = 0;
    void setDirectionPin(int, bool) {}
    void setEnablePin(int, bool) {}
    void setAutoEnable(bool) {}
    void disableOutputs() { enabled = false; }
    void enableOutputs() { enabled = true; }
    void setCurrentPosition(int32_t value) { position = value; }
    int32_t getCurrentPosition() { return position; }
    int32_t getCurrentSpeedInMilliHz() { return actualSpeedMilliHz; }
    int32_t getPositionAfterCommandsCompleted() { return running ? queuedPosition : position; }
    void setSpeedInHz(uint32_t value) { speed = value; }
    uint32_t getSpeedInMilliHz() { return speed * 1000; }
    void setAcceleration(uint32_t value) { acceleration = value; }
    uint32_t getAcceleration() { return acceleration; }
    void applySpeedAcceleration() {}
    bool isRunning() { return running; }
    void stopMove() { if (!stuckStop) running = false; }
    void forceStopAndNewPosition(uint32_t value) { running = false; position = int32_t(value); ++forceStops; }
    void moveTo(int32_t value) { ++moveCalls; lastTarget = value; if (!holdMoves) position = value; }
    void move(int32_t value) { moveTo(position + value); }
    void runForward() { running = true; }
    void runBackward() { running = true; }
};
inline FastAccelStepper mockServo;
class FastAccelStepperEngine {
public:
    void init() {}
    FastAccelStepper* stepperConnectToPin(int) { return &mockServo; }
};
