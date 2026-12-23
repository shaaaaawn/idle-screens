---
'@idle-screens/schema': patch
---

Advisories only; acceptance and rendering are unchanged.

- `invisible-layer` and `sparse-scene` judge a pulsing layer at its peak alpha (as far as its opacity lets it through), so a layer at alpha 0 that pulses lit is no longer called invisible.
- The slow-orbit `near-zero-speed` message says the motion plays as written instead of "will appear frozen".
