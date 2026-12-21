This documents the original XToys command interface retained by the fork. The command API is `2.0`; query `version` for the installed firmware and advertised capabilities. Current telemetry and adaptive-depth behavior are described in the [player documentation](local-player/README.md#current-monitoring-and-adaptive-depth). Example network names and passwords below are placeholders.

# OSSM command protocol

XToys sends JSON messages over Bluetooth, serial or websocket depending on what connection method the user chose in XToys.

The JSON is always an array of objects where each object contains an "action" key as well as additional values as needed.

ex.  

    [
        { "action": "startStreaming" },
        { "action": "move", "position": 100, "time": 200 },
        { "action": "move", "position": 0, "time": 0 }
    ]

# Supported Commands

| XToys Event                                               | Action Name        | Sample JSON                                                                                                                                                                                    |
|-----------------------------------------------------------|--------------------|------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------|
| On Connect                                                | connected          | {<br>"action": "connected"<br>}                                                                                                                                                                |
| On homing selected                                        | home               | {<br>"action": "home",<br>"type": "sensorless", // or "sensor", or "manual"<br>"length": 100, // rod length in mm (ignored for sensorless home)<br>"side": "front" // or "back" sensor side, used for sensor home only<br>}                                                                                                                                   |
| On Speed mode selected                                    | setPattern         | {<br>"action": "setPattern",<br>"pattern": 0 // XToys only ever sends pattern 0<br>}                                                                                                           |
| On speed set to 0                                         | stop               | {<br>"action": "stop"<br>}                                                                                                                                                                     |
| On speed set to >0                                        | setSpeed           | {<br>"action": "setSpeed",<br>"speed": 50 // 0-100<br>}                                                                                                                                        |
| On upper stroke length changed                            | setDepth           | {<br>"action": "setDepth",<br>"depth": 50 // 0-100<br>}                                                                                                                                        |
| On lower stroke length changed                            | setStroke          | {<br>"action": "setStroke",<br>"stroke": 50 // 0-100<br>}                                                                                                                                      |
| On Position mode selected                                 | startStreaming     | {<br>"action": "startStreaming"<br>}                                                                                                                                                           |
| On position changed (manually or via pattern)             | move               | {<br>"action": "move",<br>"position": 50, // 0-100<br>"time": 500, // ms<br>"replace": true // whether to wipe the existing pending position commands (ex. when user has changed patterns)<br>} |
| On manual disconnect or homing cancelled                  | disable            | {<br>"action": "disable"<br>}                                                                                                                                                                  |
| On firmware flash complete and Bluetooth being configured | configureBluetooth | {<br>	"action": "configureBluetooth",<br>	"name": "OSSM" // desired Bluetooth name<br>}                                                                                                          |
| On firmware flash complete and Websocket being configured | configureWebsocket | {<br>	"action": "configureWebsocket",<br>	"ssid": "MyNetwork",<br>	"password": "mysecretpassword"<br>}                                                                                            |
| On connect and version being checked                      | version            | {<br>	"action": "version"<br>}                                                                                                                                                                  |


Actions that are in the OSSM firmware code but are not sent via XToys currently:
- "getPatternList"
- "setup"
- "retract"
- "extend"
- "setSensation"
