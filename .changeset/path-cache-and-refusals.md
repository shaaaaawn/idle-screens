---
'@idle-screens/schema': patch
---

Nothing newly accepted or refused, and nothing renders differently.

- The path flatten cache holds a heavy scene's distinct paths (was 256 entries, cleared in full past that), so preview and publish of a keyed scene with many paths stop flattening every path on every sample.
- The unit-box refusal says how far the path reaches and how to fix it, and FORMAT.md has the full recipe ("Refitting a drawing"); a polygon with too many `points` is pointed at `path`.
- FORMAT.md: `wrap` also wraps a start position outside the frame.
