#include "config.h"
#if COMPILE_BLUETOOTH
#include "BLEManager.h"
#include "ControlInput.h"

namespace BLEManager {
  
  std::atomic<bool> deviceConnected{false};

  BLEUUID CONTROL_UUID = BLEUUID(CONTROL_CHARACTERISTIC_UUID);

  BLEServer *pServer;
  BLEService *pService;
  BLECharacteristic *controlCharacteristic;
  BLEService *infoService;
  BLECharacteristic *softwareAPIVersionCharacteristic;
  BLECharacteristic *softwareFirmwareVersionCharacteristic;

  void MessageCallbacks::onWrite(BLECharacteristic *characteristic) {
    std::string cppStr = characteristic->getValue();
    // TODO: process settings update
    if (characteristic->getUUID().equals(CONTROL_UUID)) {
      enqueueControlMessage(ControlSource::Bluetooth, cppStr.data(), cppStr.size());
    }
  };

  // Client connected to OSSM over BLE
  void ServerCallbacks::onConnect(BLEServer* pServer) {
    BLEManager::deviceConnected = true;
    Serial.println("BLE Connected");
  };

  void ServerCallbacks::onDisconnect(BLEServer* pServer) {
    BLEManager::deviceConnected = false;
    controlDisconnected(ControlSource::Bluetooth);
    Serial.println("BLE Disconnected");
    pServer->startAdvertising();
  };

  size_t payloadLimit() {
    if (!pServer) return 20;
    size_t payload = 20;
    for (const auto& peer : pServer->getPeerDevices(false)) {
      if (peer.second.mtu > 3) payload = peer.second.mtu - 3;
    }
    return payload > 512 ? 512 : payload;
  }

  void sendNotification (const char* message) {
    if (!deviceConnected || !controlCharacteristic) return;
    // A notification must fit the negotiated ATT payload. Preserve single-
    // notification replies when possible; otherwise stream bounded fragments.
    const size_t payload = payloadLimit();
    const size_t length = strlen(message);
    for (size_t offset = 0; offset < length && deviceConnected; offset += payload) {
      const size_t remaining = length - offset;
      controlCharacteristic->setValue(reinterpret_cast<uint8_t*>(const_cast<char*>(message + offset)), remaining < payload ? remaining : payload);
      controlCharacteristic->notify(true);
    }
  }

  void setup (String bleName) {

    //###################
    // Initiate Bluetooth
    //###################
    Serial.println("Initializing BLE Server...");
    BLEDevice::init(bleName.c_str());
    BLEDevice::setMTU(247);
    pServer = BLEDevice::createServer();
    pServer->setCallbacks(new ServerCallbacks());
    
    infoService = pServer->createService(BLEUUID((uint16_t) 0x180a));
    BLE2904* softwareVersionDescriptor = new BLE2904();
    softwareVersionDescriptor->setFormat(BLE2904::FORMAT_UINT8);
    softwareVersionDescriptor->setNamespace(1);
    softwareVersionDescriptor->setUnit(0x27ad);

    softwareAPIVersionCharacteristic = infoService->createCharacteristic((uint16_t) 0x2a28, BLECharacteristic::PROPERTY_READ);
    softwareAPIVersionCharacteristic->addDescriptor(softwareVersionDescriptor);
    softwareAPIVersionCharacteristic->addDescriptor(new BLE2902());
    softwareAPIVersionCharacteristic->setValue(API_VERSION);

    softwareFirmwareVersionCharacteristic = infoService->createCharacteristic((uint16_t) 0x2a26, BLECharacteristic::PROPERTY_READ);
    // A descriptor belongs to one characteristic; never share its pointer.
    BLE2904* firmwareVersionDescriptor = new BLE2904();
    firmwareVersionDescriptor->setFormat(BLE2904::FORMAT_UINT8);
    firmwareVersionDescriptor->setNamespace(1);
    firmwareVersionDescriptor->setUnit(0x27ad);
    softwareFirmwareVersionCharacteristic->addDescriptor(firmwareVersionDescriptor);
    softwareFirmwareVersionCharacteristic->addDescriptor(new BLE2902());
    softwareFirmwareVersionCharacteristic->setValue(FIRMWARE_VERSION);
    infoService->start();
    
    pService = pServer->createService(SERVICE_UUID);
    controlCharacteristic = pService->createCharacteristic(
                                          CONTROL_UUID,
                                          BLECharacteristic::PROPERTY_READ |
                                          BLECharacteristic::PROPERTY_WRITE |
                                          BLECharacteristic::PROPERTY_NOTIFY
                                        );
    controlCharacteristic->addDescriptor(new BLE2902());
    controlCharacteristic->setValue("");
    controlCharacteristic->setCallbacks(new MessageCallbacks());

    pService->start();
    BLEAdvertising *pAdvertising = BLEDevice::getAdvertising();
    pAdvertising->addServiceUUID(SERVICE_UUID);
    pAdvertising->setScanResponse(true);
    pAdvertising->setMinPreferred(0x06);  // functions that help with iPhone connections issue
    pAdvertising->setMinPreferred(0x12);
    BLEDevice::startAdvertising();
    Serial.println("Done");
  };
};
#endif
