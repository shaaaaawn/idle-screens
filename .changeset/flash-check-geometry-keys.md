---
'@idle-screens/schema': minor
---

The timeline flash check also judges keyed geometry. A shape that keys on `transform.*`, `sprite.radius` or another geometry path put over the frame and take away again strobes as an opacity key does, and `timelineFlashReport` now refuses it at more than 3 flashes a second over a quarter of the frame, alone or combined with paint keys. Verdicts from paint keys are unchanged.

The new pass resolves at most 256 frames (down to 48 for a scene that is heavy to draw, and within the check's existing 512), and none for a scene in which no second is dense enough to flash. It never refuses a scene because its motion is too busy to follow: the report then passes with `geometryUnsettled: true`. `flashSamplingForecast` gives the frames it may take as `geometrySamples`, apart from `samples`.
