#pragma once
#include <stddef.h>
#include <stdint.h>

enum class ControlSource : uint8_t { None, Serial, Bluetooth, Websocket };
// Receive callbacks only copy bounded data; loop() owns parsing and motor calls.
bool enqueueControlMessage(ControlSource source, const char* data, size_t length);
void controlDisconnected(ControlSource source);
