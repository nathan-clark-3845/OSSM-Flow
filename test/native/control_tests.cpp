#include <FastAccelStepper.h>
#include "../../src/main.cpp"
#include <cstdio>
#include <cstdlib>
static void check(bool condition, const char* description) {
    if (!condition) { std::fprintf(stderr, "FAIL: %s\n", description); std::exit(1); }
}
static void message(const char* text) {
    check(enqueueControlMessage(ControlSource::Serial, text, std::strlen(text)), "message enqueued");
    loop();
}
static void homeAndStart() {
    message("[{\"action\":\"home\",\"type\":\"manual\",\"length\":100}]");
    check(Stroker.getState() == READY && mockServo.enabled, "valid home executes");
    message("[{\"action\":\"startStreaming\"},{\"action\":\"move\",\"position\":50,\"time\":200}]");
    check(Stroker.getState() == STREAMING && livePosition->pending() == 1, "valid streaming batch executes in order");
}
int main() {
    setup();
    check(Stroker.getState() == UNDEFINED && !mockServo.enabled, "firmware boots disabled");
    check(KEEPOUT_TRAVEL == 10 && Stroker.getMaxDepth() == 80,
        "firmware reserves 10 mm at each end of the initial 100 mm geometry");
    const auto beforeShortHome = executedMessages;
    message("[{\"action\":\"home\",\"type\":\"manual\",\"length\":20}]");
    check(executedMessages == beforeShortHome && Stroker.getState() == UNDEFINED && !mockServo.enabled,
        "homing length cannot consume both 10 mm margins");
    message("[{\"action\":\"home\",\"type\":\"manual\",\"length\":100},{\"action\":\"startStreaming\"},{\"action\":\"move\",\"position\":50,\"time\":200}]");
    check(Stroker.getState() == STREAMING && livePosition->pending() == 1, "deferred home completion preserves subsequent batched motion");
    message("[{\"action\":\"disable\"}]");
    homeAndStart();
    message("[{\"action\":\"setStroke\",\"stroke\":50}]");
    check(Stroker.getState() == STREAMING, "position-mode stroke adjustment preserves streaming");
    const char* stale = "[{\"action\":\"home\",\"type\":\"manual\",\"length\":100},{\"action\":\"startStreaming\"}]";
    enqueueControlMessage(ControlSource::Bluetooth, stale, std::strlen(stale));
    const auto beforeDisconnect = mockServo.moveCalls;
    controlDisconnected(ControlSource::Bluetooth);
    loop();
    check(Stroker.getState() == UNDEFINED && !mockServo.enabled && livePosition->pending() == 0
        && mockServo.moveCalls == beforeDisconnect, "disconnect discards commands queued before it");
    message("[{\"action\":\"startStreaming\"},{\"action\":\"move\",\"position\":50,\"time\":200}]");
    check(Stroker.getState() == UNDEFINED && !mockServo.enabled && livePosition->pending() == 0,
        "position commands cannot resume after a disconnect without homing");
    message("[{\"action\":\"home\",\"type\":\"manual\",\"length\":100},{\"action\":\"move\",\"position\":-1,\"time\":200}]");
    check(Stroker.getState() == UNDEFINED && mockServo.moveCalls == beforeDisconnect, "invalid final command prevents earlier home executing");
    homeAndStart();
    const char* move = "[{\"action\":\"move\",\"position\":50,\"time\":200}]";
    for (size_t i = 0; i < inboxDepth; ++i) check(enqueueControlMessage(ControlSource::Serial, move, std::strlen(move)), "queue fills");
    check(!enqueueControlMessage(ControlSource::Serial, move, std::strlen(move)), "queue overload reported");
    loop();
    check(Stroker.getState() == UNDEFINED && !mockServo.enabled && inbox->count == 0, "queue overload disables and flushes");
    homeAndStart();
    Serial.input = "[{\"action\":\"move\",\"position\":";
    loop();
    fakeNow += 1001;
    loop();
    check(Stroker.getState() == UNDEFINED && !mockServo.enabled, "partial serial timeout disables");
    Serial.input = "\n[{\"action\":\"version\"}]\n";
    const auto beforeVersion = executedMessages;
    loop();
    check(executedMessages == beforeVersion + 1 && Stroker.getState() == UNDEFINED, "serial recovers with delimiter and non-motion query");
    const auto beforeBurst = executedMessages;
    const auto burstEpoch = faultEpoch.load();
    for (int i = 0; i < 100; ++i) Serial.input += "[{\"action\":\"version\"}]";
    for (int i = 0; i < 200 && (Serial.available() || inbox->count); ++i) loop();
    check(executedMessages == beforeBurst + 100 && faultEpoch.load() == burstEpoch, "serial bursts use backpressure instead of overflowing inbox");
    message("[{\"action\":\"home\",\"type\":\"manual\",\"length\":100}]");
    message("[{\"action\":\"startStreaming\"}]");
    const auto pauseEpoch = faultEpoch.load();
    const auto pauseMoves = mockServo.moveCalls;
    const auto pausePosition = mockServo.position;
    fakeNow += 10000;
    loop();
    check(Stroker.getState() == STREAMING && mockServo.enabled && faultEpoch.load() == pauseEpoch
        && mockServo.moveCalls == pauseMoves && mockServo.position == pausePosition,
        "ten-second pause preserves streaming and home without issuing motion");
    message(move);
    check(Stroker.getState() == STREAMING && livePosition->pending() == 1,
        "move alone resumes after silent pause");
    message("[{\"action\":\"stop\"}]");
    check(Stroker.getState() == READY && livePosition->pending() == 0, "normal stop clears queued moves and preserves home");
    fakeNow += 10000;
    loop();
    message(move);
    check(Stroker.getState() == STREAMING && mockServo.enabled && livePosition->pending() == 1,
        "move alone resumes selected position mode after explicit stop and pause");
    message("[{\"action\":\"disable\"}]");
    message(move);
    check(Stroker.getState() == UNDEFINED && !mockServo.enabled && livePosition->pending() == 0,
        "explicit disable cannot be bypassed by a position command");
    message("[{\"action\":\"home\",\"type\":\"manual\",\"length\":100}]");
    message("[{\"action\":\"setPattern\",\"pattern\":0},{\"action\":\"setSpeed\",\"speed\":25}]");
    check(Stroker.getState() == PATTERN, "speed mode starts with positive speed");
    message("[{\"action\":\"stop\"}]");
    check(Stroker.getState() == READY, "speed mode stops");
    message(move);
    check(Stroker.getState() == READY && livePosition->pending() == 0,
        "old streaming selection does not resume after switching to pattern mode");
    message("[{\"action\":\"setSpeed\",\"speed\":25}]");
    check(Stroker.getState() == PATTERN, "positive speed resumes selected pattern after stop");
    message("[{\"action\":\"disable\"}]");
    const std::string bleBatch = "[{\"action\":\"home\",\"type\":\"manual\",\"length\":100},{\"action\":\"startStreaming\"},{\"action\":\"move\",\"position\":25,\"time\":200}]";
    const auto bleBefore = executedMessages;
    for (size_t offset = 0; offset < bleBatch.size(); offset += 20) {
        const size_t size = (bleBatch.size() - offset < 20) ? bleBatch.size() - offset : 20;
        check(enqueueControlMessage(ControlSource::Bluetooth, bleBatch.data() + offset, size), "BLE fragment enqueued");
        loop();
        if (offset + size < bleBatch.size()) check(executedMessages == bleBefore && !mockServo.enabled,
            "partial BLE commands never execute or enable the motor");
    }
    check(executedMessages == bleBefore + 1 && Stroker.getState() == STREAMING && livePosition->pending() == 1,
        "fragmented BLE batch executes atomically after complete assembly");
    const char* blePartial = "[{\"action\":\"move\",\"position\":";
    enqueueControlMessage(ControlSource::Bluetooth, blePartial, std::strlen(blePartial)); loop();
    fakeNow += 1001; loop();
    check(Stroker.getState() == UNDEFINED && !mockServo.enabled && livePosition->pending() == 0,
        "BLE partial frame timeout disables and flushes motion");
    enqueueControlMessage(ControlSource::Bluetooth, blePartial, std::strlen(blePartial)); loop();
    controlDisconnected(ControlSource::Bluetooth); loop();
    const auto bleAfterDisconnect = executedMessages;
    const char* bleTail = "100,\"time\":200}]";
    enqueueControlMessage(ControlSource::Bluetooth, bleTail, std::strlen(bleTail)); loop();
    check(executedMessages == bleAfterDisconnect && !mockServo.enabled,
        "BLE disconnect discards partial frame so its old tail cannot resume motion");
    const char* bleQuery = "[{\"action\":\"version\"}]";
    enqueueControlMessage(ControlSource::Bluetooth, bleQuery, std::strlen(bleQuery)); loop();
    check(executedMessages == bleAfterDisconnect + 1 && !mockServo.enabled, "BLE recovers with a fresh non-motion frame");
    const auto monitorMoves = mockServo.moveCalls;
    const auto monitorStops = mockServo.forceStops;
    message("[{\"action\":\"monitorCurrent\",\"enabled\":true}]");
    fakeAdc = 600;
    fakeNow += 10; loop();
    fakeNow += 500;
    Serial.output.clear(); loop();
    check(Serial.output.find("\"action\":\"current\"") != std::string::npos
        && Serial.output.find("\"adc\":600") != std::string::npos, "current observations print over UART");
    check(mockServo.moveCalls == monitorMoves && mockServo.forceStops == monitorStops,
        "monitoring never issues movement or stop commands");
    Serial.writeSpace = 0; Serial.output.clear(); fakeNow += 500; loop();
    check(Serial.output.empty(), "full UART skips telemetry without blocking control");
    Serial.writeSpace = 512;
    message("[{\"action\":\"home\",\"type\":\"sensorless\"}]");
    check(Stroker.isHoming(), "homing task owns sensor");
    const auto beforeHomingAdc = adcReads;
    fakeNow += 500; Serial.output.clear(); loop();
    check(adcReads == beforeHomingAdc && Serial.output.find("\"valid\":false") != std::string::npos,
        "monitoring suspends ADC reads during homing and marks report invalid");
    fakeNow += STROKE_ENGINE_HOMING_TIMEOUT_MS;
    tasks[taskCount - 1].function(tasks[taskCount - 1].argument);
    loop();
    controlDisconnected(ControlSource::Bluetooth); loop();
    check(!currentMonitor.enabled, "control fault drops telemetry subscription");
    check(ESP.restarts == 0, "tests never restart/flash hardware");
    std::puts("PASS control (real main/engine, mock hardware): batch atomic validation, disconnect stale commands, queue overload, serial recovery, silent pause/resume, normal stop/resume, fault and mode boundaries");
}
