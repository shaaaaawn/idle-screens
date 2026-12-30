---
"@idle-screens/schema": patch
---

Checking a heavy keyed drawing takes about a quarter to a third less CPU, with
the same answers. A path halfway through a glide is no longer joined into one
outline or simplified for a stroke unless something draws it, the poses it
glides between are read once, and a full path cache keeps what is still in use.
`flattenPath`'s result gains `pointCount`, `lineCount` and `within(limit)`.
