---
'@idle-screens/schema': patch
---

Perception and the flash check follow a radial gradient's `focus`. Both measured from `center` alone, so a drawing lit off-centre was perceived with its light in the middle, and a timeline key that swings `focus` across a banded gradient could strobe the whole screen and pass. Positions now match the canvas's own focal gradient, the part a focus outside the circle leaves unpainted included. Scenes that really flash more than 3 times a second this way are newly refused at publish; rendering is unchanged.
