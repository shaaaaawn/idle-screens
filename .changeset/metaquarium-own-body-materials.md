---
"@idle-screens/saver-metaquarium": patch
---

With `fishFadeIn` on, every tank after the first in a page could draw only the eyes of its textured fish: they shared one material with the first tank's fish, so they took that tank's fade and never their own. Each fish now has its own copy of its material (the texture is still shared). A later tank's betta also looks around with its own eyes instead of holding the first tank's last gaze.

A frame asked for by its time (`renderFrame`: stills, scrubbing, frame-by-frame recording) now always shows whole fish, at `t = 0` too. The fade-in only plays when the tank runs on its own clock, and there it is unchanged.
