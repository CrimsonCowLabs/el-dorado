---
version: 1
slug: "app-sign-in-page-tsx"
primary_target: "app/sign-in/page.tsx"
related_targets: ["app/sign-up/page.tsx","app/setup/page.tsx","app/change-password/page.tsx"]
---

# Sign-in (/sign-in) and the signed-out shell

- **Scope:** `/sign-in` end to end (#74), plus the shared signed-out screen and panel that `/sign-up`, `/setup`'s first step, the passkey offer and `/change-password` sit on. Those pages' own states land in #76 and #77; the flip animation in #75; the finish review and DESIGN.md in #78.
- **Mode:** Operate. The visitor came to get in; the page is a sign-in form first, and the world lends type, palette, density and one signature move only.
- **Audience:** mostly returning Users, often pre-market and usually with a passkey; second, people arriving from an invite or Open Sign-up.
- **Job:** in with one click or one keypress (**Sign in with passkey** focused when offered), with the password one click away.
- **Proof:** where the trading day stands right now, from the market calendar package in the browser (no API call, no Web Session). Times in ET as the calendar defines them, never converted. No market claim the calendar can't back up.
- **Constraints:** auth behaviour, the page gate and `?next=` unchanged. The Workspace, Accounts and Settings look exactly as today: every new token is scoped under the signed-out shell. Errors in place in the panel, never toasts. Whole page from the keyboard; readable contrast for text, lamps and dimmed states. Standard web controls throughout.
- **Open decisions:** none for #74. The brief's "Overnight 20:00–04:00" yields to the calendar's 21:00–04:00 (20:00–21:00 is Arca's pause). Rows use the calendar's session names (Overnight, Early, Core, Late), since CONTEXT.md's binding _Avoid_ list rules out "pre-market"/"after-hours".

## Direction contract

**THESIS:** The sign-in page says where the trading day stands before it asks who you are: a departure board of the four Market Sessions beside the form. It refuses the category default of a centred card on a blank or stock-photo ground with marketing copy beside it.

**OWN-WORLD:** Matte near-black flap faces with off-white capitals, each character cell split by a thin hinge line, set in a brushed-steel frame (cool grey, fine horizontal grain). One condensed sans in caps (Barlow Condensed) for the board, the wordmark and headings; a workhorse sans with tabular figures (Public Sans) for the form. Amber lamps mark now and attention; a dim red marks closed and refused. Square corners, hairline steel rules, no shadows beyond the frame's bevel.

**STORY:** A returning User sees the board name the open session (lamp lit) and what follows, understands the page is the real El Dorado on their own server, and presses Enter on the focused passkey button. A User with no passkey usable reads why in one line and signs in with the password; a new person follows Create account.

**FIRST VIEWPORT:** Wide: a two-column grid on a dark steel ground; left, the EL DORADO wordmark in flap cells, one welcome line, then the session board table (session, ET hours, status, lamp); right, the sign-in panel in a steel frame with **Sign in with passkey** as the full-width primary button. Below about 800px: wordmark, then the board as one row (the current session), then the panel; the form is first in the markup throughout.

**FORM:** Catalog world `signals-instruments-split-flap-concourse`, pinned by issue #73 (position 1, the brief's chosen direction); seed reference `seed:820a8448fd35b8aa`. Signature move: text changes by flipping character by character (#75); the wordmark flips in on load and the session board flips on a session change, a single swap with reduced motion.

**FINISH:** "unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance"
