#pragma once
#include <algorithm>
#include <cmath>
#include <cstdint>
#include <cstring>
#include <string>
#include <type_traits>

using String = std::string;
using boolean = bool;
using BaseType_t = int;
using TaskHandle_t = void*;
using SemaphoreHandle_t = bool*;
constexpr int pdTRUE = 1, pdPASS = 1, INPUT = 0, INPUT_PULLUP = 2;
using StaticSemaphore_t = bool;
constexpr uint32_t portTICK_PERIOD_MS = 1;
#define pdMS_TO_TICKS(value) (value)
inline uint32_t fakeNow = 0;
inline bool failNextTask = false;
inline void (*delayHook)() = nullptr;
struct TaskRecord { void (*function)(void*) = nullptr; void* argument = nullptr; const char* name = nullptr; };
inline TaskRecord tasks[16];
inline unsigned int taskCount = 0;
inline bool semaphores[32]{};
inline unsigned int semaphoreCount = 0;
inline uint32_t millis() { return fakeNow; }
inline void vTaskDelay(uint32_t ticks) { fakeNow += ticks; if (delayHook) delayHook(); }
inline void vTaskDelete(TaskHandle_t) {}
inline SemaphoreHandle_t xSemaphoreCreateMutex() { return &semaphores[semaphoreCount++]; }
inline SemaphoreHandle_t xSemaphoreCreateMutexStatic(StaticSemaphore_t* storage) { *storage = false; return storage; }
inline BaseType_t xSemaphoreTake(SemaphoreHandle_t handle, uint32_t timeout) {
    if (*handle) { fakeNow += timeout; return 0; }
    *handle = true; return pdTRUE;
}
inline void xSemaphoreGive(SemaphoreHandle_t handle) { *handle = false; }
inline BaseType_t xTaskCreatePinnedToCore(void (*function)(void*), const char* name,
    unsigned int, void* argument, unsigned int, TaskHandle_t* handle, unsigned int) {
    if (failNextTask) { failNextTask = false; return 0; }
    auto& task = tasks[taskCount++];
    task = {function, argument, name};
    if (handle) *handle = &task;
    return pdPASS;
}
template <typename A, typename B, typename C> A constrain(A value, B low, C high) {
    return value < low ? A(low) : (value > high ? A(high) : value);
}
inline long map(long value, long low, long high, long targetLow, long targetHigh) {
    return (value - low) * (targetHigh - targetLow) / (high - low) + targetLow;
}
inline void pinMode(int, int) {}
inline int fakeAdc = 100;
inline unsigned int adcReads = 0;
inline int analogRead(int) { ++adcReads; return fakeAdc; }
inline int digitalRead(int) { return 1; }
inline void ledcSetup(int, int, int) {}
inline void ledcAttachPin(int, int) {}
inline void ledcWrite(int, int) {}
inline void delay(uint32_t ms) { fakeNow += ms; }
struct MockSerial {
    std::string input;
    std::string output;
    int writeSpace = 128;
    int availableForWrite() { return writeSpace; }
    size_t setTxBufferSize(size_t value) { writeSpace = int(value); return value; }
    void begin(int) {}
    int available() { return int(input.size()); }
    int read() { unsigned char result = input[0]; input.erase(0, 1); return result; }
    void println(const char* value) { output += value; output += "\n"; }
    template <typename T> void println(const T& value) {
        if constexpr (std::is_convertible_v<const T&, const char*>) { output += value; output += "\n"; }
    }
    template <typename T> void print(const T&) {}
    template <typename... Args> void printf(const char*, Args...) {}
};
inline MockSerial Serial;
struct MockESP { unsigned int restarts = 0; void restart() { ++restarts; } };
inline MockESP ESP;
