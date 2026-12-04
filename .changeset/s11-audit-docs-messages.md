---
'@idle-screens/schema': patch
---

Validator messages and FORMAT.md, from an audit of Screen Test S1.1's refused takes. The validator accepts and refuses exactly what it did before.

- **A missing required size now says it is missing.** A shape error on an absent field (a range like a polygon's `radius`, a number like a textBlock's `maxWidth`) used to read as a wrong value: "must be a [min,max] range of positive fractions of min(width, height) (circumradius)". It now ends "— missing: a polygon's `radius` is required". S1.1's cold read left out a polygon's `radius` 84 times and a textBlock's `maxWidth` 72 times.
- **FORMAT.md's `blend` row** gave `source-over` as the default, a value the validator and the JSON Schema refuse. Models wrote it and were refused (17 takes). The row now says the default is normal paint, and that `"normal"` and `"source-over"` are not values.
- **FORMAT.md's `clock` row** states the `rate` bounds (0.1..4) that the validator and the JSON Schema enforce. Before, it gave only `period / rate ≥ 1000`, so a pendulum wave that met that rule at rate 8 was refused (6 takes). The row also names `rock` among the motions a clock phase-locks, as the engine already does.
- `validator-docs-agree.test.ts` checks both rows against the validator.
