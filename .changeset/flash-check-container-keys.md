---
'@idle-screens/schema': patch
---

Flash check: judge what a container key draws. A `timeline` key can set a whole object at once (`groups`, `layers`, one of a drawing's `parts`, a layer's `links` or `life`). `timelineFlashReport` now counts the paint inside such a value like the same change keyed field by field: a `groups` or `layers` key counts for each group or layer it changes, and whole parts, `blend`, `life`, `links`, `pulse`, `emit`, `trail` and `clock` count as paint. A group or layer that such a key only restates is not counted. `flashSamplingForecast` follows the same walk, and `patternHazardReport` takes a layer moved by a `groups` key as moving. Rendering and `validateSpec` are unchanged.
