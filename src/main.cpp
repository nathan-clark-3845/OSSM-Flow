#include <Arduino.h>
#include <StrokeEngine.h>
#include <ArduinoJson.h>
#include "config.h"
#if COMPILE_WEBSOCKET
#include <WiFi.h>
#endif
#include <Preferences.h>
#include <atomic>
#include <freertos/FreeRTOS.h>
#include <freertos/queue.h>
#include "CommandProtocol.h"
#include "SerialFramer.h"
#include "ControlInput.h"
#include "CurrentMonitor.h"
#include <cstdio>

#if COMPILE_BLUETOOTH
  #include "BLEManager.h"
#endif
#if COMPILE_WEBSOCKET
  #include "WebsocketManager.h"
#endif

// prefs configured during firmware flash from XToys website
Preferences preferences;
boolean prefUseWebsocket;
boolean prefUseBluetooth;

float currentSpeedPercentage = 0; // speed as a value from 0-100
bool patternMode = false;
bool streamingMode = false;

StaticJsonDocument<CommandProtocol::documentCapacity> doc;

struct ControlMessage {
  uint32_t epoch;
  ControlSource source;
  uint16_t length;
  char data[CommandProtocol::maxMessageBytes + 1];
};
constexpr size_t inboxDepth = 3;
StaticQueue_t inboxState;
uint8_t inboxStorage[inboxDepth * sizeof(ControlMessage)];
QueueHandle_t inbox = nullptr;
StaticSemaphore_t inboxWriterState;
SemaphoreHandle_t inboxWriter = nullptr;
ControlMessage producerMessage;
ControlMessage incomingMessage;
SerialFramer serialFramer;
// The main loop owns BLE assembly too. Receive callbacks only enqueue bytes;
// a command can span multiple acknowledged ATT writes without partial dispatch.
SerialFramer bluetoothFramer;
std::atomic<uint32_t> faultEpoch{0};
std::atomic<int> homingResult{-1};
std::atomic<uint32_t> rejectedMessages{0};
uint32_t receivedMessages = 0;
uint32_t executedMessages = 0;
bool awaitingHome = false;
bool websocketStarted = false;
uint32_t handledEpoch = 0;

bool enqueueControlMessage(ControlSource source, const char* data, size_t length) {
  if (!inbox || !data || length == 0 || length > CommandProtocol::maxMessageBytes) {
    ++rejectedMessages;
    ++faultEpoch;
    return false;
  }
  // Avoid a 2 KB stack frame in the BLE task and nested WebSocket callbacks.
  if (!inboxWriter || xSemaphoreTake(inboxWriter, 0) != pdTRUE) {
    ++rejectedMessages; ++faultEpoch; return false;
  }
  ControlMessage& message = producerMessage;
  message.epoch = faultEpoch.load();
  message.source = source;
  message.length = length;
  memcpy(message.data, data, length);
  message.data[length] = '\0';
  const bool accepted = xQueueSend(inbox, &message, 0) == pdTRUE;
  xSemaphoreGive(inboxWriter);
  if (!accepted) {
    ++rejectedMessages;
    ++faultEpoch;
    return false;
  }
  return true;
}

void controlDisconnected(ControlSource source) {
  // Also invalidate commands queued just before the disconnect, before dispatch.
  (void)source;
  ++faultEpoch;
}

StrokeEngine Stroker;
CurrentMonitor currentMonitor;

static motorProperties servoMotor {  
  .maxSpeed = MAX_SPEED,                
  .maxAcceleration = MAX_ACCELERATION,
  .stepsPerMillimeter = STEP_PER_MM,   
  .invertDirection = true,      
  .enableActiveLow = true,      
  .stepPin = SERVO_PULSE,              
  .directionPin = SERVO_DIR,          
  .enablePin = SERVO_ENABLE              
};

static machineGeometry strokingMachine = {
  .physicalTravel = PHYSICAL_TRAVEL,       
  .keepoutBoundary = KEEPOUT_TRAVEL      
};

static endstopProperties endstop = {
  .homeToBack = true,    
  .activeLow = true,          
  .endstopPin = SERVO_ENDSTOP,
  .pinMode = INPUT_PULLUP
};

static sensorlessHomeProperties sensorlessHome = {
  .currentPin = SERVO_SENSORLESS,
  .currentLimit = 1
};

void homingNotification(bool isHomed) {
  // The homing task never touches transports or issues further motor commands.
  homingResult.store(isHomed ? 1 : 0);
}

void reportHome(bool isHomed) {
  StaticJsonDocument<200> reply;
  JsonArray root = reply.to<JsonArray>();
  JsonObject versionInfo = root.createNestedObject();
  versionInfo["action"] = "home";
  versionInfo["success"] = isHomed;
  char jsonString[128];
  serializeJson(reply, jsonString, sizeof(jsonString));

  #if COMPILE_WEBSOCKET
    if (websocketStarted) {
      WebsocketManager::sendMessage(jsonString);
    }
  #endif
  #if COMPILE_BLUETOOTH
    if (prefUseBluetooth) {
      BLEManager::sendNotification(jsonString);
    }
  #endif
  Serial.println(jsonString);
}

void updateSpeed () {
  // Stroke changes in position mode must not stop its streaming task.
  if (!patternMode) return;
  if (currentSpeedPercentage <= 0 || Stroker.getStroke() <= 0 || Stroker.getMaxDepth() <= 0) {
    Stroker.stopMotion();
    return;
  }
  // convert from 0-100% to min-max in mm, taking into account current stroke length
  float newSpeed = currentSpeedPercentage * (SPEED_UPPER_LIMIT - SPEED_LOWER_LIMIT) / 100 + SPEED_LOWER_LIMIT;
  float percentOfStroke = Stroker.getStroke() / Stroker.getMaxDepth(); // scale speed faster if stroke is smaller
  newSpeed /= percentOfStroke;
  Stroker.setSpeed(newSpeed, true);
  if (Stroker.getState() == READY) Stroker.startPattern();
}

void processCommand(JsonArrayConst commands, uint32_t epoch) {
  for (JsonObjectConst command : commands) {
    if (faultEpoch.load() != epoch) return;
    const char* action = command["action"];
    
    if (strcmp(action, "move") == 0) {
      int position = command["position"];
      int time = command["time"];
      boolean replace = command["replace"] == true;
      // A normal stop keeps position mode selected and home valid. Resume only
      // from READY; UNDEFINED after a fault still requires explicit homing.
      if (streamingMode && Stroker.getState() == READY) Stroker.startStreaming();
      Stroker.appendToStreaming(position, time, replace, command["strokeEnd"] | 101U, command["strokeTime"] | 0U);
    
    } else if (strcmp(action, "setAdaptiveDepth") == 0) {
      Stroker.setAdaptiveDepth(command["enabled"].as<bool>(), command.containsKey("detected") ? (command["detected"].as<bool>() ? 1 : 0) : -1, command["downMs"] | 5000U, command["upMs"] | 8000U);

    } else if (strcmp(action, "startStreaming") == 0) {
      patternMode = false;
      streamingMode = Stroker.getState() == STREAMING || Stroker.startStreaming();

    // homing
    } else if (strcmp(action, "home") == 0) {
      patternMode = false;
      streamingMode = false;
      awaitingHome = false;
      Stroker.disable();
      if (Stroker.isHoming()) return;
      homingResult.store(-1);
      awaitingHome = true;
      const char* type = command["type"];

      if (strcmp(type, "sensor") == 0) {
        if (command.containsKey("length")) Stroker.setPhysicalTravel(command["length"]);
        const char* side = command["side"];
        if (strcmp(side, "front") == 0) {
          endstop.homeToBack = true;
        } else {
          endstop.homeToBack = false;
        }
        Stroker.enableAndHome(&endstop, homingNotification, HOMING_SPEED);

      } else if (strcmp(type, "manual") == 0) {
        float rodLength = command["length"];
        Stroker.setPhysicalTravel(rodLength);
        Stroker.thisIsHome(HOMING_SPEED);
        homingNotification(true);

      } else if (strcmp(type, "sensorless") == 0) {
        Stroker.enableAndSensorlessHome(&sensorlessHome, homingNotification, HOMING_SPEED);
      }
    
    } else if (strcmp(action, "configureWebsocket") == 0) {
      streamingMode = false;
      Stroker.disable();
      
      const char* ssid = command["ssid"];
      const char* password = command["password"];

      preferences.putString("ssid", ssid);
      preferences.putString("password", password);
      preferences.putBool("useWebsocket", true);
      preferences.putBool("useBluetooth", false);
      preferences.end();

      delay(1000);
      ESP.restart();

    } else if (strcmp(action, "configureBluetooth") == 0) {
      streamingMode = false;
      Stroker.disable();
      
      const char* bleName = command["name"];

      preferences.putString("bleName", bleName);
      preferences.putBool("useWebsocket", false);
      preferences.putBool("useBluetooth", true);
      preferences.end();

      delay(1000);
      ESP.restart();

    } else if (strcmp(action, "stop") == 0) {
      awaitingHome = false;
      if (Stroker.isHoming()) Stroker.disable();
      Stroker.stopMotion();
      
    } else if (strcmp(action, "setPattern") == 0) {
      patternMode = true;
      streamingMode = false;
      int pattern = command["pattern"]; // XToys currently only sets pattern 0 (which it expects to be a basic steady in/out stroke)
      Stroker.setPattern(pattern, true);
      updateSpeed();

    } else if (strcmp(action, "setSpeed") == 0) {
      currentSpeedPercentage = command["speed"];
      updateSpeed();
    
    } else if (strcmp(action, "setStroke") == 0) {
      float stroke = command["stroke"];
      Stroker.setStroke(stroke / 100.0 * Stroker.getMaxDepth(), true);
      updateSpeed();
      
    } else if (strcmp(action, "setDepth") == 0) {
      float depth = command["depth"];
      Stroker.setDepth(depth / 100.0 * Stroker.getMaxDepth(), true);

    } else if (strcmp(action, "setPhysicalTravel") == 0) {
      float travel = command["travel"];
      Stroker.setPhysicalTravel(travel);

    // not currently sent by XToys
    } else if (strcmp(action, "setSensation") == 0) {
      float sensation = command["sensation"];
      Stroker.setSensation(sensation, true);

    // not currently sent by XToys
    } else if (strcmp(action, "setup") == 0) {
      streamingMode = false;
      float speed = command["speed"] | 10.0f;
      Stroker.setupDepth(speed, true);

    // not currently sent by XToys
    } else if (strcmp(action, "retract") == 0) {
      streamingMode = false;
      float speed = command["speed"] | 10.0f;
      Stroker.moveToMin(speed);

    // not currently sent by XToys
    } else if (strcmp(action, "extend") == 0) {
      streamingMode = false;
      float speed = command["speed"] | 10.0f;
      Stroker.moveToMax(speed);

    } else if (strcmp(action, "connected") == 0) {
      patternMode = false;
      streamingMode = false;
      awaitingHome = false;
      Stroker.disable();

    } else if (strcmp(action, "disable") == 0) {
      patternMode = false;
      streamingMode = false;
      awaitingHome = false;
      Stroker.disable();

    } else if (strcmp(action, "monitorCurrent") == 0) {
      currentMonitor.enable(command["enabled"].as<bool>(), millis());

    // print version JSON to any active connections
    } else if (strcmp(action, "version") == 0) {
      StaticJsonDocument<512> reply;
      JsonArray root = reply.to<JsonArray>();
      JsonObject versionInfo = root.createNestedObject();
      versionInfo["action"] = "version";
      versionInfo["api"] = API_VERSION;
      versionInfo["firmware"] = FIRMWARE_VERSION;
      versionInfo["endMarginMm"] = KEEPOUT_TRAVEL;
      versionInfo["currentMonitor"] = 1;
      versionInfo["adaptiveDepth"] = 3;
      versionInfo["currentReportMs"] = CurrentMonitor::reportIntervalMs;
      versionInfo["bluetoothFraming"] = COMPILE_BLUETOOTH ? 1 : 0;
      #if COMPILE_BLUETOOTH
        versionInfo["bluetoothWriteBytes"] = BLEManager::payloadLimit();
      #endif
      versionInfo["received"] = receivedMessages;
      versionInfo["executed"] = executedMessages;
      versionInfo["rejected"] = rejectedMessages.load();
      versionInfo["motorFaults"] = Stroker.faultCount();
      #if ENABLE_DIAGNOSTICS
        versionInfo["heap"] = ESP.getFreeHeap();
        versionInfo["largest"] = ESP.getMaxAllocHeap();
      #endif
      char jsonString[384];
      serializeJson(reply, jsonString, sizeof(jsonString));

      #if COMPILE_WEBSOCKET
        if (websocketStarted) {
          WebsocketManager::sendMessage(jsonString);
        }
      #endif
      #if COMPILE_BLUETOOTH
        if (prefUseBluetooth) BLEManager::sendNotification(jsonString);
      #endif
      Serial.println(jsonString);

    } else if (strcmp(action, "getPatternList") == 0) {
      // not implemented
    }
  }
};

void handleControlFaults() {
  const uint32_t epoch = faultEpoch.load();
  if (handledEpoch == epoch) return;
  handledEpoch = epoch;
  currentMonitor.enable(false, millis());
  awaitingHome = false;
  patternMode = false;
  streamingMode = false;
  Stroker.disable();
  xQueueReset(inbox);
  bluetoothFramer.reset();
}

void dispatchControlMessage(const char* data, size_t length, uint32_t epoch) {
  if (epoch != handledEpoch || epoch != faultEpoch.load()) return;
  ++receivedMessages;
  if (CommandProtocol::parse(doc, data, length, patternTableSize, MAX_SPEED, 2 * KEEPOUT_TRAVEL + 0.01f)) {
    ++executedMessages;
    processCommand(doc.as<JsonArrayConst>(), epoch);
  } else {
    ++rejectedMessages; ++faultEpoch;
  }
}

// Only loop() samples and publishes. Homing owns this ADC while active.
// Reports are disposable and are skipped while control input is queued.
void serviceCurrentMonitor() {
  if (!currentMonitor.enabled) return;
  const uint32_t now = millis();
  const bool homing = Stroker.isHoming();
  if (homing) currentMonitor.ready = false;
  else if (currentMonitor.sampleDue(now)) currentMonitor.sample(analogRead(SERVO_SENSORLESS), now);
  if (!currentMonitor.reportDue(now) || uxQueueMessagesWaiting(inbox) > 0) return;
  currentMonitor.reportedAt = now;
  const bool valid = !homing && currentMonitor.ready;
  char position[24] = "null";
  if (!homing && Stroker.getState() != UNDEFINED) {
    snprintf(position, sizeof(position), "%.2f", double(Stroker.getPulsePositionMm()));
  }
  char report[320];
  const int length = snprintf(report, sizeof(report),
    "[{\"action\":\"current\",\"ms\":%lu,\"adc\":%d,\"ema\":%.1f,\"pos\":%s,\"moving\":%s,\"valid\":%s,\"adaptiveState\":%d,\"adaptiveMin\":%.2f,\"adaptiveMax\":%.2f,\"adaptiveScale\":%.4f,\"resistanceDuty\":%.3f}]",
    static_cast<unsigned long>(now), currentMonitor.raw, double(currentMonitor.filtered), position,
    Stroker.isMoving() ? "true" : "false", valid ? "true" : "false",
    Stroker.adaptivePhase(), double(Stroker.adaptiveMinimumPercent()), double(Stroker.adaptiveMaximumPercent()),
    double(Stroker.adaptiveScale()), double(Stroker.resistanceDuty()));
  if (length <= 0 || size_t(length) >= sizeof(report)) return;
  // Avoid waiting for a full UART buffer. Skip this observation under load.
  if (Serial.availableForWrite() >= length + 2) Serial.println(report);
  #if COMPILE_BLUETOOTH
    if (prefUseBluetooth) BLEManager::sendNotification(report);
  #endif
  #if COMPILE_WEBSOCKET
    if (websocketStarted) WebsocketManager::sendMessage(report);
  #endif
}

void setup() {
  // A full current + adaptive status report must fit without blocking writes.
  Serial.setTxBufferSize(512);
  Serial.begin(115200);
  // Motor outputs are initialized disabled before any receive callback can run.
  ledcSetup(0, 5000, 8);
  ledcAttachPin(PWM, 0);
  ledcWrite(0, 0);
  Stroker.begin(&strokingMachine, &servoMotor);
  #if ENABLE_DIAGNOSTICS
    Serial.printf("limits maxSpeed=%.2f homingSpeed=%.2f maxAcceleration=%.2f stepsPerMillimeter=%.2f homingTimeoutMs=%lu\n",
      double(MAX_SPEED), double(HOMING_SPEED), double(MAX_ACCELERATION), double(STEP_PER_MM),
      static_cast<unsigned long>(STROKE_ENGINE_HOMING_TIMEOUT_MS));
  #endif
  inbox = xQueueCreateStatic(inboxDepth, sizeof(ControlMessage), inboxStorage, &inboxState);
  inboxWriter = xSemaphoreCreateMutexStatic(&inboxWriterState);

  // load prefs previously set via XToys website
  preferences.begin("ossm", false);
  prefUseWebsocket = preferences.getBool("useWebsocket", AUTO_START_BLUETOOTH_OR_WEBSOCKET);
  prefUseBluetooth = preferences.getBool("useBluetooth", AUTO_START_BLUETOOTH_OR_WEBSOCKET);

  Serial.printf("Websocket Enabled: %d\nBluetooth Enabled: %d\n", prefUseWebsocket, prefUseBluetooth);

  #if COMPILE_WEBSOCKET
    if (prefUseWebsocket || AUTO_START_BLUETOOTH_OR_WEBSOCKET) {
      
      String ssid = preferences.getString("ssid", WIFI_SSID);
      String password = preferences.getString("password", WIFI_PSK);

      // Connect to WiFi
      Serial.println("Setting up WiFi");
      WiFi.begin(ssid.c_str(), password.c_str());
      WiFi.setAutoReconnect(true);
      // Connection and server startup are polled in loop; serial stays available.
    }
  #endif

  #if COMPILE_BLUETOOTH
    if (prefUseBluetooth || AUTO_START_BLUETOOTH_OR_WEBSOCKET) {
      prefUseBluetooth = true;
      String bleName = preferences.getString("bleName", BLE_NAME);
      BLEManager::setup(bleName);
      Serial.print("BLE=");
      Serial.println(bleName);
    }
  #endif

};

void loop() {
  handleControlFaults();

  #if COMPILE_WEBSOCKET
    static bool wifiWasConnected = false;
    static uint32_t lastServerAttemptAt = millis() - 5000;
    if (AUTO_START_BLUETOOTH_OR_WEBSOCKET || prefUseWebsocket) {
      if (WiFi.status() == WL_CONNECTED) {
        wifiWasConnected = true;
        if (!websocketStarted && uint32_t(millis() - lastServerAttemptAt) >= 5000) {
          lastServerAttemptAt = millis();
          websocketStarted = WebsocketManager::setup();
        }
        if (websocketStarted) WebsocketManager::loop();
      } else if (wifiWasConnected) {
        wifiWasConnected = false;
        controlDisconnected(ControlSource::Websocket);
      }
    }
  #endif

  #if COMPILE_SERIAL
    // read new commands from serial
    // Limit work per iteration so a continuously busy UART cannot starve faults.
    for (unsigned int bytes = 0; bytes < 256 && Serial.available()
         && uxQueueSpacesAvailable(inbox) > 0; ++bytes) {
      const auto result = serialFramer.feed(static_cast<char>(Serial.read()), millis());
      if (result == SerialFramer::Result::Complete) {
        enqueueControlMessage(ControlSource::Serial, serialFramer.data(), serialFramer.size());
      } else if (result == SerialFramer::Result::Rejected) {
        ++rejectedMessages;
        ++faultEpoch;
      }
    }
    if (serialFramer.expire(millis(), SERIAL_FRAME_TIMEOUT_MS)) { ++rejectedMessages; ++faultEpoch; }
  #endif

  handleControlFaults();
  if (bluetoothFramer.expire(millis(), SERIAL_FRAME_TIMEOUT_MS)) { ++rejectedMessages; ++faultEpoch; }
  handleControlFaults();
  if (xQueueReceive(inbox, &incomingMessage, 0) == pdTRUE && incomingMessage.epoch == handledEpoch) {
    if (incomingMessage.source == ControlSource::Bluetooth) {
      for (size_t i = 0; i < incomingMessage.length && incomingMessage.epoch == faultEpoch.load(); ++i) {
        const auto result = bluetoothFramer.feed(incomingMessage.data[i], millis());
        if (result == SerialFramer::Result::Complete) {
          dispatchControlMessage(bluetoothFramer.data(), bluetoothFramer.size(), incomingMessage.epoch);
        } else if (result == SerialFramer::Result::Rejected) {
          ++rejectedMessages; ++faultEpoch;
        }
      }
    } else {
      dispatchControlMessage(incomingMessage.data, incomingMessage.length, incomingMessage.epoch);
    }
  }
  handleControlFaults();
  const int result = homingResult.exchange(-1);
  if (awaitingHome && result >= 0 && handledEpoch == faultEpoch.load()) {
    awaitingHome = false;
    // A later command in a manual-home batch may already have started motion.
    if (result == 1 && Stroker.getState() == READY) Stroker.moveToMax(HOMING_SPEED);
    reportHome(result == 1);
  }
  serviceCurrentMonitor();
  #if ENABLE_DIAGNOSTICS
    static uint32_t lastReportAt = 0;
    if (uint32_t(millis() - lastReportAt) >= 5000) {
      lastReportAt = millis();
      Serial.printf("heap=%u largest=%u min=%u received=%u executed=%u rejected=%u motorFaults=%u\n",
        ESP.getFreeHeap(), ESP.getMaxAllocHeap(), ESP.getMinFreeHeap(), receivedMessages,
        executedMessages, rejectedMessages.load(), Stroker.faultCount());
    }
  #endif
  delay(1);
};
