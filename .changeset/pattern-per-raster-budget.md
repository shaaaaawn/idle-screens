---
"@idle-screens/schema": minor
---

`patternHazardReport` takes an optional `beforeRaster` hook, asked before every raster the check draws (including a sample's second and third). When it returns false the check stops and the report says `stopped: true`, which is never a pass. A caller with a CPU budget can now charge what a sample actually draws instead of reserving the most it could (F176). `PATTERN_REPORT_VERSION` (2) lets callers feature-detect it.
