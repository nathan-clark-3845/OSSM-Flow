# Local StrokeEngine fork

Based on denialtek/StrokeEngine commit
`0ca11b051d6b35c9d24bcbe0e9ed20dee832eae0` (MIT; see LICENSE).
Kept in this repository so PlatformIO cannot silently replace the repairs.

Changes: fixed-capacity value streaming queue; actual-position initialization;
bounded mutex/stop/homing waits; synchronized session reset; polling motion tasks
without suspend/resume races; checked task creation; homing completion centralized
in the task wrapper; empty position streams wait without an idle shutdown or
loss of home. Motor pins, direction, gearing, speed limits, keepout,
partition layout, and homing sensor polarity are unchanged.

Current-monitor support adds read-only pulse-position and moving-state getters.
These expose commanded step counts, not servo encoder feedback.
