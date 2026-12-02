---
"@idle-screens/schema": patch
---

Harden SaverSpec flash safety and DoS limits: compute timeline/pattern flash grids in true per-channel WCAG linear luminance (closing saturated red/magenta underestimates), track transform/path/points/values/life keys and multi-lap short loops in `timelineFlashReport`, enforce `MAX_SCENE_PATH_POINTS` on timeline/steer paths, cap SVG flattening/cache memory and extreme segment rasterization, prevent `ghosting` live-loop replay spirals, preserve scene time on paused resize, and guard `validateSpec` against frozen/non-JSON inputs and reserved group names.
