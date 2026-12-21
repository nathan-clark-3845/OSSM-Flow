#pragma once
#include <Arduino.h>
struct StaticQueue_t { size_t size = 0, capacity = 0, count = 0, head = 0; uint8_t* storage = nullptr; };
using QueueHandle_t = StaticQueue_t*;
inline QueueHandle_t xQueueCreateStatic(size_t capacity, size_t size, uint8_t* buffer, StaticQueue_t* queue) {
    queue->size = size; queue->capacity = capacity; queue->storage = buffer; queue->count = queue->head = 0; return queue;
}
inline int xQueueSend(QueueHandle_t queue, const void* value, uint32_t) {
    if (queue->count == queue->capacity) return 0;
    std::memcpy(queue->storage + (queue->head + queue->count) % queue->capacity * queue->size, value, queue->size);
    ++queue->count; return pdTRUE;
}
inline int xQueueReceive(QueueHandle_t queue, void* value, uint32_t) {
    if (!queue->count) return 0;
    std::memcpy(value, queue->storage + queue->head * queue->size, queue->size);
    queue->head = (queue->head + 1) % queue->capacity; --queue->count; return pdTRUE;
}
inline void xQueueReset(QueueHandle_t queue) { queue->count = queue->head = 0; }
inline size_t uxQueueMessagesWaiting(QueueHandle_t queue) { return queue->count; }
inline size_t uxQueueSpacesAvailable(QueueHandle_t queue) { return queue->capacity - queue->count; }
