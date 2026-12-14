# band-stack

Draws nothing of its own. In the desktop app it stacks the rows of the other mods
in one box with one small gap, so the app does not put a divider line and a double
gap between them (it has done so since 2026-12-14).

- The terminal, and a band with a single row, are left as they are.
- The padding around the outside of the band is the app's and stays.
- The app sees one block instead of one per mod, so its per-mod "Turn off" option
  may be missing from the band.
- It relies on undocumented behaviour of the app. If the dividers come back after an
  app update, the mod has stopped working and can be removed: delete its path from
  `CLAUDE_CODE_PLUGIN_DIRS`.

The gap is `gap="sm"` in `hooks/register.tsx`; `xs` is tighter.
