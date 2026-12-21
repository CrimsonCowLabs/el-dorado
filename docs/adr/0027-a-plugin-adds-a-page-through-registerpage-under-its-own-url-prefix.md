---
status: accepted
---

# A Plugin adds a page through `registerPage`, under its own URL prefix

A Plugin's web entry could only add widgets and Tour steps. Congress Pro needs a whole page, "Congressional Data", with views that link to each other, which a grid widget can't hold. The Plugin API gains `registerPage` (2.12.0, additive): the web entry registers a page with a label and a component, and the core serves it at `/p/<plugin id>` and every path below it, gives it a TopBar tab and a Command Palette command, and passes it the rest of the path. This extends ADR-0018, whose three pages become the built-in ones.

The core stays generic, as in ADR-0008: it knows nothing about what a page shows or whether it is paid. A page is bundled at build time like a widget, sits behind the same sign-in gate as every page, and disappears from the TopBar and palette while its Plugin is switched off.

## Considered options

- **Hardcode the page in the core.** Rejected: the MIT core would carry the UI of one paid Plugin, which ADR-0008 rules out.
- **Only a larger widget.** Rejected: its views couldn't be linked to, opened in a tab or reached with the back button.
- **Let a Plugin pick any route.** Rejected: a Plugin could then take or shadow a core route, now or after a core release adds one. The `/p/<plugin id>` prefix can't collide.

## Consequences

- Page URLs are bookmarked, so a Plugin's id and the `/p/` prefix can't change without breaking links.
- Many Plugins with pages would crowd the TopBar. One page per Plugin is allowed for now.
