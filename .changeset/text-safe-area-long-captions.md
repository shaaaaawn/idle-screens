---
"@idle-screens/schema": patch
---

`text-safe-area` now also judges long undeclared text. A `text` / `textBlock` layer that is not `role: 'read'` (so an `atmosphere` caption, or none) warns when one of its lines is 5+ words and sits within 5 % of a viewport edge, where bezels hide it and the viewer's control bar covers the bottom. Short labels stay silent; `role: 'read'` layers are judged as before.
