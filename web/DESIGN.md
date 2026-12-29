---
name: El Dorado
description: A split-flap departure board in a brushed-steel frame; today the signed-out pages, Settings and Accounts, later the Workspace's type, palette, density and flip.
colors:
  ground: "#121417"
  steel-hi: "#c4c9cf"
  steel: "#9da3ab"
  steel-lo: "#6b7179"
  steel-edge: "#3a3e44"
  flap: "#17181a"
  flap-top: "#1d1f21"
  flap-hinge: "#000000"
  flap-text: "#f1eee6"
  face: "#17191c"
  well: "#0c0d0f"
  board-well: "#050607"
  rule: "#2c3035"
  row-rule: "#15171a"
  text: "#ebe8e0"
  text-muted: "#a4a9b0"
  amber: "#ffb020"
  amber-hover: "#ffc552"
  amber-ink: "#17130a"
  amber-dim: "#6e5216"
  amber-glass: "#8f6d1c"
  red: "#f0706a"
  red-lamp: "#b0453e"
  red-wash: "rgb(176 69 62 / 0.14)"
  link-blue: "#4fc3f7"
  link-green: "#81c784"
  link-violet: "#ba68c8"
  link-pink: "#f06292"
typography:
  display:
    fontFamily: "Barlow Condensed, Arial Narrow, sans-serif"
    fontSize: "46px"
    fontWeight: 700
    lineHeight: 1
    letterSpacing: "0em"
  headline:
    fontFamily: "Barlow Condensed, Arial Narrow, sans-serif"
    fontSize: "22px"
    fontWeight: 600
    lineHeight: 1.1
    letterSpacing: "0.06em"
  board:
    fontFamily: "Barlow Condensed, Arial Narrow, sans-serif"
    fontSize: "18px"
    fontWeight: 600
    lineHeight: 1
    letterSpacing: "0em"
  button:
    fontFamily: "Barlow Condensed, Arial Narrow, sans-serif"
    fontSize: "17px"
    fontWeight: 600
    letterSpacing: "0.07em"
  label:
    fontFamily: "Barlow Condensed, Arial Narrow, sans-serif"
    fontSize: "14px"
    fontWeight: 600
    letterSpacing: "0.08em"
  caption:
    fontFamily: "Barlow Condensed, Arial Narrow, sans-serif"
    fontSize: "14px"
    fontWeight: 600
    letterSpacing: "0.1em"
  column-head:
    fontFamily: "Barlow Condensed, Arial Narrow, sans-serif"
    fontSize: "12px"
    fontWeight: 500
    letterSpacing: "0.12em"
  body:
    fontFamily: "Public Sans, system-ui, sans-serif"
    fontSize: "15px"
    fontWeight: 400
    lineHeight: 1.45
    fontFeature: "\"tnum\" 1"
  body-small:
    fontFamily: "Public Sans, system-ui, sans-serif"
    fontSize: "14px"
    fontWeight: 400
    lineHeight: 1.45
    fontFeature: "\"tnum\" 1"
  input:
    fontFamily: "Public Sans, system-ui, sans-serif"
    fontSize: "16px"
    fontWeight: 400
  code:
    fontFamily: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace"
    fontSize: "0.9em"
rounded:
  none: "0px"
  cell: "2px"
  lamp: "50%"
spacing:
  cell-gap: "2px"
  frame: "6px"
  field-gap: "6px"
  inset-sm: "12px"
  stack: "16px"
  inset: "20px"
  screen-gap: "28px"
  screen-gap-wide: "56px"
components:
  button-primary:
    backgroundColor: "{colors.amber}"
    textColor: "{colors.amber-ink}"
    typography: "{typography.button}"
    rounded: "{rounded.none}"
    padding: "0 18px"
    height: "42px"
  button-primary-hover:
    backgroundColor: "{colors.amber-hover}"
    textColor: "{colors.amber-ink}"
  button-primary-disabled:
    backgroundColor: "{colors.amber-dim}"
    textColor: "{colors.flap-text}"
  button-secondary:
    backgroundColor: "{colors.face}"
    textColor: "{colors.text}"
    typography: "{typography.button}"
    rounded: "{rounded.none}"
    padding: "0 18px"
    height: "42px"
  input:
    backgroundColor: "{colors.well}"
    textColor: "{colors.text}"
    typography: "{typography.input}"
    rounded: "{rounded.none}"
    padding: "0 12px"
    height: "42px"
  field-label:
    textColor: "{colors.text-muted}"
    typography: "{typography.label}"
  panel-face:
    backgroundColor: "{colors.face}"
    textColor: "{colors.text}"
    rounded: "{rounded.none}"
  panel-title:
    textColor: "{colors.flap-text}"
    typography: "{typography.headline}"
    padding: "14px 20px 12px"
  flap-cell:
    backgroundColor: "{colors.flap}"
    textColor: "{colors.flap-text}"
    rounded: "{rounded.cell}"
    width: "0.78em"
    height: "1.38em"
  error:
    backgroundColor: "{colors.red-wash}"
    textColor: "{colors.red}"
    typography: "{typography.body-small}"
    padding: "10px 12px"
  note:
    backgroundColor: "{colors.well}"
    textColor: "{colors.text-muted}"
    typography: "{typography.body-small}"
    padding: "10px 12px"
  link:
    textColor: "{colors.text}"
    typography: "{typography.body-small}"
  link-hover:
    textColor: "{colors.amber}"
  lamp:
    backgroundColor: "{colors.red-lamp}"
    rounded: "{rounded.lamp}"
    size: "12px"
---

# Design System: El Dorado

## Overview

**Creative North Star: "The Concourse Departure Board"**

El Dorado's newest world is a split-flap departure board hung on a dark concourse wall: matte near-black flap faces carrying off-white capitals, each character cell split by a hinge line, framed in cool brushed steel. Amber lamps say *now* and *attention*; a dim red says *closed* and *refused*. Everything else stays quiet so those two signals carry. The direction came from the Impeccable catalog world `signals-instruments-split-flap-concourse`; this document records how it actually landed in the build, not the catalog's description.

**Scope today.** This world covers the signed-out pages (`/sign-in`, `/sign-up`, `/setup`'s first step, the passkey offer, and `/change-password`) and Settings (`/settings`), whose root (`SettingsShell`) carries the class since #84; its own layout is `web/components/settings/settingsBoard.css`, every rule under `.settings-board`. Since #85 each item's panel draws its own fields (`so-field` labels, board inputs and selects) and a foot with its one amber Save, and since #86 every panel does, each Plugin, Sign-up, Users and the instant items included; the few terminal-look pieces a panel shares with the Setup Wizard (a Plugin's setup guide and "required" tag, the ⓘ, ChatGPT sign-in) have their colours mapped to the board's two lamps in `settingsBoard.css`. The world's `input` rule covers text-like inputs only, so a checkbox or radio keeps its own size. The faces, tokens and shared classes (panel, field and input, buttons, link, `so-error`, `so-note`, flap cells and lamp) live in `web/components/board/board.css`. Every `--so-` token, the ground, the type, the inputs, the selection and the focus ring are declared on the `.board-world` root class; the `so-` classes are plain class names that read those tokens, so they draw right only inside that root. A page opts in with that one class on its root and an import of the file, with no `.signed-out` ancestor. The `--so-` and `so-` prefixes are kept from when this world was signed-out only; read them as the board world's. The signed-out pages' shell (the screen grid, the wordmark and welcome, the session board) stays in `web/components/auth/signedOut.css`, every rule under `.signed-out`; `AuthScreen`'s root carries both classes. Accounts (`/accounts`) opts in since #96 (#95): its page's root carries the class, and its own layout is `web/components/accounts/accountsBoard.css`, every rule under `.accounts-board`; since #97 its Portfolios are a board table, since #98 its editing is in steel panels, since #99 its AI column is a steel panel too, and since #100 its chart and values flip; since #104 Holdings lists every Position under the Portfolio table. The AI chat inside it is the Workspace widget's own markup (`AiChat`; `accountsBoard.css` restyles it through the part names `ai-chat-log`, `ai-chat-speaker` and `ai-chat-compose`, which carry no style of their own), and the Pending Action card an Edit panel lists a proposed Transaction in keeps its markup as well: the terminal classes and variables they use (`amber`, `dim`, `up`, `down`, `term-btn`, `--border`, `--text`, selects) are mapped to the board's faces and two lamps in `accountsBoard.css`, so the Workspace's widget is unchanged. The Workspace and the TopBar don't opt in: they still use the older monospace terminal look in `web/app/globals.css` and are visually unchanged; that stylesheet is not this world. This document is the system a later Workspace restyle inherits: the type pairing, the palette, the density and the flip. Per PRODUCT.md, that restyle changes how the Workspace looks, not how it is laid out (sticky header over a grid of widgets).

The board is information, not decoration. On `/sign-in` it is a real semantic table of the calendar's Market Sessions, read from the market calendar package in the browser, with no API call. The type is caps and condensed where the board speaks (wordmark, headings, labels, buttons) and a plain workhorse sans with tabular figures where the reader types or reads sentences. Corners are square, rules are hairlines, and the only glow anywhere is a lit lamp.

**Key Characteristics:**
- Dark steel ground, matte flap faces, brushed-steel frames with a fine horizontal grain.
- Two faces only: Barlow Condensed in caps for the board's voice, Public Sans with tabular figures for the form.
- Amber is reserved for now and for the one primary action; dim red for closed and refused.
- Square corners and 1px rules everywhere except the 2px flap cell and the round lamp.
- One signature motion: text flips character by character on its hinge. On Settings a saved value flips in the form's face and its row's lamp relights with it, as one move; on Accounts the chart's label and readout flip when what it charts or its range changes, and a refreshed value flips in its cell.

## Colors

A near-black, slightly blue steel palette with exactly two signal hues, amber and red, both used as lamps rather than as decoration.

### Primary
- **Lamp Amber** (#ffb020): the lit lamp on the open session's row, the open row's flap text, the one primary button per panel, the focus ring, the text caret, the selection highlight, and link hover. Hover on the primary button brightens to **Amber Hover** (#ffc552).
- **Amber Ink** (#17130a): text on an amber face.
- **Amber Glass** (#8f6d1c): the unlit amber lamp on the NEXT row.
- **Amber Dim** (#6e5216): the primary button while it is busy (disabled), carrying Flap Text (#f1eee6).

### Secondary
- **Refusal Red** (#f0706a): error text, and the CLOSED status letters on the board.
- **Red Lamp** (#b0453e): the dim red lamp on CLOSED rows, the error box's border and its lamp dot.
- **Red Wash** (rgb(176 69 62 / 0.14)): the error box's fill.

### Neutral
- **Concourse Ground** (#121417): the page behind everything.
- **Brushed Steel** (#c4c9cf, #9da3ab, #6b7179): the frame's highlight, mid and low tones, laid top to bottom as a gradient under a 1px/2px/3px repeating grain of white at 7% and black at 5%. Steel Low (#6b7179) is also the resting border of inputs and secondary buttons and the underline colour of links; Steel (#9da3ab) is input hover; Steel High is secondary-button hover.
- **Steel Edge** (#3a3e44): the 1px outer edge of every steel frame.
- **Flap** (#17181a) and **Flap Top** (#1d1f21) split by the **Hinge** (#000000): the lower and upper halves of a flap cell, with a 2px black hinge between.
- **Flap Text** (#f1eee6): capitals on flaps and the panel title.
- **Panel Face** (#17191c): the matte face inside the panel frame.
- **Well** (#0c0d0f): input wells and the note box. **Board Well** (#050607): the deeper black behind the wordmark's cells and the board table.
- **Rule** (#2c3035): hairlines under the panel title, above the footer, under the board's column heads and above the board's next-open line. **Row Rule** (#15171a): the fainter line between board rows.
- **Text** (#ebe8e0) and **Text Muted** (#a4a9b0): body copy, and intro lines, labels, column heads and non-open board rows.

### Link Groups
A symbol-aware Workspace widget's Link Group (#167) is shown by colour: the ⛓ in its title bar and the swatches of its menu. **Amber** is the active symbol's group, in Lamp Amber (#ffb020); the four others are **Link Blue** (#4fc3f7), **Link Green** (#81c784), **Link Violet** (#ba68c8) and **Link Pink** (#f06292). They name a group and say nothing else, so they are an exception to the Two Lamps Rule, and appear only on a Link Group's ⛓ and swatch. The UI reads them as the CSS tokens `--link-amber`, `--link-blue`, `--link-green`, `--link-violet` and `--link-pink`, declared on `:root` in `web/app/globals.css` (the Workspace's stylesheet, where the title bars are), through `LINK_GROUP_COLOR` in `web/lib/linkGroups.ts`.

### Named Rules
**The Two Lamps Rule.** Amber means now or act; red means closed or refused. No other hue appears (bar the Link Group colours, which only name a group), and neither appears as decoration. On the Settings board a lit amber lamp means **set, and no check has failed**: a row that is set but not checked yet stays lit, its value cell reading "not checked yet". Unlit (Amber Glass) means not set or off; red means a failed check, a refused key or an expired sign-in. The board's other lamps are `checking` (a check runs) and `saving` (its panel saves), Amber Glass that breathes; `locked`, steel, set by environment; and `unknown`, Amber Glass held dim, for a row whose data couldn't load, which claims nothing. A Plugin's setup steps in its panel lead with the same lamps: lit for a done step, unlit for one to do, red for a failed one (a step done when connected, while the connection's last check failed); an informational step has none.

**The One Amber Face Rule.** Each panel shows exactly one amber button, its primary action; every other action is a steel-bordered button or a text link.

## Typography

**Board Font:** Barlow Condensed (500, 600, 700), fallback Arial Narrow, sans-serif. Always uppercase; it is the board's voice for the wordmark, panel titles, field labels, buttons, the board caption, column heads and flap text.
**Form Font:** Public Sans (variable, 100–900), fallback system-ui. Sentence case, tabular figures on by default (`font-variant-numeric: tabular-nums` on the root), for everything the reader reads as prose or types.
**Code:** ui-monospace stack at 0.9em, only for a command to type (the password-reset command), never for prose.

Both faces are self-hosted from `web/components/board/fonts/` (latin and latin-ext subsets, `font-display: swap`) under the SIL Open Font License 1.1.

### Hierarchy
- **Display** (Barlow Condensed 700, 46px at 800px and up, 30px below, line-height 1, set in flap cells): the EL DORADO wordmark only.
- **Headline** (600, 22px, line-height 1.1, tracking 0.06em, caps): the panel title, which is the page's h1.
- **Board** (600, 18px, 13px below 800px, line-height 1, in flap cells): session names, ET hours and statuses on the board.
- **Button** (600, 17px, tracking 0.07em, caps): every button label.
- **Label** (600, 14px, tracking 0.08em, caps): field labels. **Caption** (600, 14px, tracking 0.1em) for the board's caption; **Column Head** (500, 12px, tracking 0.12em) for its column headings.
- **Body** (Public Sans 400, 15px, line-height 1.45): intro lines and panel prose; the welcome line steps up to 17px at 800px and up. **Body Small** (14px): notes, errors, links, the board's next-open line. **Input** (16px): typed text, so phones never zoom on focus.

### Named Rules
**The Caps Are the Board Rule.** Condensed caps are for what the board would say (names, labels, button actions); sentences the reader reads stay in Public Sans, sentence case.

## Layout

Single column by default, a two-column grid only where the sign-in page has its welcome aside.

- **Screen:** a centred CSS grid, one column up to 420px wide, gap 28px, padding 24px 16px 40px, vertically centred. The shell is its own scroller (`height: 100dvh; overflow-y: auto`) because `globals.css` hides the body's overflow.
- **Sign-in at 800px and up:** two columns (welcome up to 560px, panel up to 400px), gap 56px, padding 48px 32px, `align-items: start` so the panel's top meets the wordmark's top in every state and the panel only grows downward. The welcome column stacks the wordmark, one welcome line and the session board (gap 18px; 14px below 800px).
- **Sign-in below 800px:** one column with the aside drawn above the panel (`order: -1`) while it stays after the form in the markup, so the form comes first for screen readers and the keyboard. The board shrinks to its focus row (the current session, else the next); its column heads become visually hidden. Below 380px the hours column hides too, leaving session and status.
- **Every other signed-out page:** the flap-cell wordmark alone above the panel, single column at every width, also after the panel in the markup.
- **Panel rhythm:** title padding 14px 20px 12px; body padding 20px with a 16px gap between blocks; fields stack label-over-input with a 6px gap; footer padding 14px 20px 16px with 8px between links.
- **Breakpoints:** 800px (two columns, larger wordmark and board), 380px (board hours hide).

## Elevation & Depth

Flat. Depth comes from material, not from shadow: a steel frame (5px on the panel, 6px on the wordmark and board) around a matte face, the steel itself a vertical gradient with a fine horizontal grain, edged by a 1px Steel Edge line, with a 1px black line inside the panel frame. There is no drop shadow on any surface.

**Floating over the chart.** The chart widget's menus and panels (the top bar's menus, a Chart Overlay marker's tip, the selected Drawing's menu and the text and Fib Levels panels under it; `web/components/widgets/chartWidget.css`) cast no shadow either: each is Panel Face edged by a 1px Steel Low (#6b7179) line, which stands it off the chart's darker Well (#0c0d0f). Since #176.

**Shadow Vocabulary** (lamps only):
- **Lamp, unlit** (`inset 0 0 0 1px rgb(0 0 0 / 0.6), inset 0 2px 2px rgb(255 255 255 / 0.12)`): the glass bezel on CLOSED and NEXT lamps.
- **Lamp, lit** (`inset 0 0 0 1px rgb(0 0 0 / 0.35), 0 0 6px 1px rgb(255 176 32 / 0.55)`): the open session's lamp, over a radial gradient from #fff4d6 through Lamp Amber to #c77d00. The only outer glow in the system.
- **Error dot** (`inset 0 0 0 1px #f0706a`): the 9px red lamp at the head of an error.

### Named Rules
**The Only Light Is a Lamp Rule.** Nothing casts or emits light except a lamp; frames and panels get their depth from steel and from the darker well inside.

## Shapes

Square by default (0px) on panels, frames, inputs and buttons. The two exceptions are physical: a flap cell rounds its corners by 2px, and lamps and the error dot are circles. Borders are 1px everywhere. A flap cell is 0.78em wide by 1.38em tall (0.7em wide in the narrow board), its face a three-stop gradient: Flap Top, a 2px black hinge across the middle, Flap. Cells sit 2px apart (3px in the wordmark, 1px in the narrow board) on a Board Well strip.

## Components

### Buttons
Standard `<button>`s in the board's voice: 42px minimum height, 0 18px padding, square, Barlow Condensed caps.
- **Primary** (`so-btn so-btn-primary`, usually `so-btn-wide` at 100% width): amber face, amber border, Amber Ink text; hover brightens to #ffc552; while busy it is disabled with an Amber Dim face, Flap Text label and a progress cursor. One per panel, and it takes focus on arrival where the page has a single obvious action (Sign in with passkey, the passkey offer).
- **Secondary** (`so-btn`): Panel Face fill, 1px Steel Low border, Text label; hover lifts the border to Steel High.
- **Focus** on every control: a 2px Lamp Amber outline at 2px offset (1px on inputs).

### Links
Text links and link-styled buttons (`so-link`): Body Small, Text colour, underline in Steel Low at a 4px offset; hover turns text and underline amber. `so-link-muted` starts in Text Muted. They live in the panel footer: the ways to another form.

### Inputs
A label (`so-field`, condensed caps, Text Muted) over a 42px input: Well fill, 1px Steel Low border, square, Public Sans 16px. Hover moves the border to Steel; focus turns it amber, with the amber focus ring outside.

### Panel
The signed-out pages' one container (`so-panel`): a 5px brushed-steel frame with a Steel Edge border around a Panel Face with a 1px black border. Inside: the title (Headline, under a Rule), the body (20px padding, 16px gaps), and an optional footer under a Rule. With a submit handler the panel is the `<form>` itself.

### Notices and Errors
- **Intro** (`so-intro`): a Text Muted lead line; a command inside it sets in the code face.
- **Note** (`so-note`): a fact the panel states, such as why no passkey is offered: Well fill, 1px Rule border, Text Muted, 10px 12px.
- **Error** (`so-error`, `role="alert"`): in place in the panel, never a toast. Red Wash fill, 1px Red Lamp border, Refusal Red text, led by a 9px red lamp dot.

### Split-Flap Text (signature)
`FlapText` sets text one character per cell (`so-flap`, `so-flap-cell`); a screen reader reads the text once from a visually hidden copy, and the cells are `aria-hidden`. A `cells` count pads with blank cells so a changing value never moves its neighbours. **The flip:** each changed cell turns on its hinge from edge-on (`rotateX(90deg)`, opacity 0) through a small overshoot (−14deg, then 5deg) to rest, 300ms per cell on `cubic-bezier(0.32, 0, 0.24, 1)`, neighbours starting 55ms apart. Only transform and opacity animate, so nothing reflows. The wordmark flips in on load; on the board a row that becomes the focus flips its name and hours, and a changed status flips its changed letters. `flipTurn` flips every lettered cell each time it changes, even when the text is the same. `plain` drops the flap faces and padding and keeps the surrounding text's face and case (on Settings, Public Sans, so a model name or a URL is not put in capitals): each character is an inline-block (`so-flip-char`) that turns with the same `so-flap-turn` keyframes, 300ms per character, 55ms apart; a space never turns. When the last one lands the characters go back to one run of text, so kerning and an ellipsis are the surrounding text's again. `onTurnOnly` (#100) flips only on a new `flipTurn`: a new text otherwise swaps in still (the Accounts chart's readout as the pointer moves over days). With reduced motion no cell animates: the text swaps in one step.

### Wordmark
EL DORADO in Display flap cells (700, 3px cell gap) on a Board Well strip inside a 6px steel frame. It appears on every signed-out page.

### Session Board (signature)
A semantic `<table>` in a 6px steel frame on Board Well, captioned "Market Sessions · {trading day} · ET". One row per Market Session in time order, named as the calendar names them (Overnight, Early, Core, Late), with ET hours as the calendar defines them (Overnight 21:00–04:00) and a status of OPEN, NEXT or CLOSED. Each status has a 12px lamp (10px narrow): lit amber for OPEN, Amber Glass for NEXT, Red Lamp for CLOSED. The OPEN row's flaps are amber and it carries `aria-current`; CLOSED status letters are red and NEXT's are Flap Text; the name and hours of every row but the open one are Text Muted. When the market is shut, a next-open line names the next session, date and ET time. The board reads the calendar in the browser every 15 seconds, with no API call, and announces a session change once, as whole text, in a polite live region.

### Settings Board (signature)
A labelled filter field over one semantic `<table>` in the Session Board's steel frame, captioned "Settings", or "Settings · N failing" while any row fails: a Personal row group, then a Server one for Admins only, each under a group heading row. Columns are lamp · name (Barlow Condensed 600 caps, 17px; 15px below 800px) · value (Public Sans, tabular figures) · source (Own, Env, Server; hidden below 1100px, where the board beside the panel is too narrow for it, and so below 800px too). A long name wraps (`overflow-wrap: anywhere`) and makes its row taller rather than being cut short; a long value is cut with an ellipsis and its cell's `title` holds it whole. The name is a real link to the item's URL that covers the whole row. The row the panel shows has an amber name, a Flap Top (`--so-flap-top`) tint and `aria-current="page"`; a row opened by its URL is scrolled into view. Lamps (the Two Lamps Rule): lit amber for set, and no check has failed (set but not checked yet included, its value reading "not checked yet"), Amber Glass for not set or off, Red Lamp for a failed check, a refused key or an expired sign-in, steel for set by environment, and Amber Glass that breathes (opacity down to 0.45 and back, 1.2s; still when reduced) while a check runs (Test connection, Check, or the checks the board runs as it loads, #88) or its panel saves, and `unknown`, Amber Glass held still at the breath's dim end (opacity 0.45), for a row whose data couldn't load (#91), which claims nothing: neither lit, unlit nor red, its value cell reading "couldn't load" (muted, as an unset value is) under the `so-error` line above the board, until the data loads; each also has visually hidden text. A failing row's value cell says why ("key refused", "unreachable", "unknown model", a Broker check's own words). Keys: `/` focuses the filter unless focus is in a text field, ↑↓ move a highlight (a steel outline on the Flap Top tint) through the rows shown, Enter opens it, and Esc clears the filter. At 800px and up the board and the steel panel are two columns, the panel's track `clamp(340px, 44vw, 600px)`, and each scrolls on its own, so the panel stays in place. Below that, `/settings` shows the board and then the first item's panel, and an item's URL shows its panel alone under a "← All settings" link.

**The save flip.** After a successful save the row's value flips character by character to what was saved (FlapText `plain`, turned by `flipTurn`; the turns are counted in `settingsRowFace`), and its lamp relights: opacity from 0.2 over 360ms on the flip's easing (`settings-lamp-relight`), so it comes up over the first characters' turn. A save that leaves the value as it was still flips. While the save runs the lamp breathes and the value holds, so the saved value lands in one flip, not two. A check whose result changes (a failing row that passes, or the reverse) flips the value and relights the lamp the same way. Nothing flips while the board's queries first load, or the first time a row shows a value. With reduced motion the value swaps in one step and the lamp simply changes.

### Accounts Chart and Selector Tiles (signature)
On `/accounts` (#96) the valuation chart leads the page in the Session Board's 6px steel frame on Board Well. Its head holds what it charts in board caps (22px, Flap Text) with its readout beside it (the latest or hovered day's value in Public Sans, the date muted, "· approximate" for a backfilled day), the change over the range by sign and arrow (`+$1,204.00 ▲ (+0.29%)`, `−$310.50 ▼ (−1.50%)`, a loss with the minus sign U+2212, not a hyphen) in Flap Text, never green or red, and the range buttons (1M 3M YTD 1Y ALL) as small steel-bordered `so-btn`s, the chosen one marked by amber letters and border on Flap Top with `aria-pressed`. The line is amber, 2px; backfilled stretches are dashed and the foot says so, beside the first day and the low and high. Hovering draws a steel rule and an amber dot at the nearest day. Under it, the selector tiles Balance · Taxable · Retirement · Other (four across, two by two below 800px) are one `radiogroup` with one tab stop: arrow keys, Home and End move the choice and chart it. Each tile is a steel-bordered Panel Face button: its lamp (lit when chosen, Amber Glass otherwise), its name in board caps and its value in Public Sans, sized to the tile (`min(18px, 11.5cqi)`, the tile a size container) so eight figures and cents stay on one line; a wider value wraps after a digit rather than being cut. A tile's contents sit at its top, so the four line up. The chosen tile sits on Flap Top. An empty group's tile is dimmed (a dashed Steel Low border, no face, a muted value), never by fading, and is never hidden. While a Portfolio is charted no tile is chosen. The groups, their names and every value are the server's (#112): until they first load, Balance is the one tile, reading "—". Errors show in place as `so-error`.

**The Accounts flip** (#100). When what the chart shows (a tile, or a row) or its range changes, its label and readout flip character by character (FlapText `plain` with `onTurnOnly`, in their own faces and case, so no flap cells: a tool page, not a costume). A new range flips once its series has loaded, not while it loads; the turns are counted in `ValuationChart`'s `useFlipTurn`. Nothing flips on the page's first load, while the pointer reads out other days, or when the history is fetched again. In the Portfolio table a value cell flips its changed characters when the 60-second refresh changes it; it is mounted with its first value, so values arriving flip nothing. Nothing else on the page animates. With reduced motion every change is one swap.

**The Portfolio table** (#97) follows the tiles: one semantic `<table>` in the same 6px steel frame on Board Well, captioned "Portfolios", its rows grouped (one `tbody` each, under a group heading row in muted board caps with the group's subtotal at the right in Public Sans) under Taxable, Retirement and Other, only groups with a Portfolio, as the server groups them (#112); until its groups first load, every Portfolio is listed in one `tbody` under no heading. Columns: lamp · name (Barlow Condensed 600 caps, 17px, wrapping at its spaces, a word longer than the column broken anywhere (`overflow-wrap: anywhere`, so one long name never widens the table) above a 7em floor, 6em with tighter tracking in the narrowest table; 18em wide once the table is 1200px or wider, so spare width goes between the figures; a Linked Portfolio's "LINKED · Broker · account (environment)" under it, muted 12px) · Account Type (muted) · sparkline (80×20, steel, amber when charted; never green or red) · value · change over the range (amount and arrow kept together, by sign in Flap Text, its percent muted under it) · cash · how old the cash is (24px clear of the cash before it, its date and its time each held together so it wraps at most once, between them) ("synced Dec 14, 3:00 PM" or "not synced yet" for a Linked Portfolio, "set …" or "never set" for a manual one) · Edit. Figures are right-aligned with tabular figures and read "—" until values load. Lamps (the Two Lamps Rule): lit amber while AI proposals (Pending Actions) wait on the Portfolio; `unknown`, Amber Glass held dim (opacity 0.45, as on Settings), when its value couldn't load; Amber Glass unlit otherwise. No red: a Linked Portfolio has no "sync failed" state. Each lit or unknown lamp has visually hidden text. A click anywhere on a row but its Edit button, or Enter on its name (a button with `aria-pressed`), charts that Portfolio: the row takes the Flap Top tint and an amber name, no tile is chosen, and the chart scrolls into view only as far as it is off screen (`scrollIntoView({ block: "nearest" })`). The table drops columns by its own width (a container query), so it does the same beside the AI column and on a phone: cash at 880px and below, how old it is at 840px, Account Type at 680px, the sparkline at 580px; at 460px the padding, lamp, figures (12px) and Edit button tighten and the figures show whole dollars (the chart, tiles and Edit panel keep the cents). Name, value and change always stay. The widths leave room for a 64-character name and eight-figure values with no sideways scroll at 1440, 1280, 1100 and 390 (#100); the table's face scrolls only as a last resort, and is positioned so its screen-reader text never widens the page. Each row's steel Edit button (`aria-expanded`) opens its Portfolio's **Edit panel** (#98), a steel `so-panel` in a row under it, titled with the Portfolio's name, with a steel Close; one panel is open at a time. It takes focus (its title) when it opens, and Esc or Close gives focus back to the row's Edit button. Its body drafts the Account Type and a manual Portfolio's Cash Balance (`so-field` labels over a board select and input); a Linked Portfolio's cash is its Broker's, shown read-only with when it was synced. Its foot is Settings' panel foot: **Save**, its one amber button, sending only what differs in one PATCH, then a steel Discard, both disabled while nothing differs, and the status line. Under the form, what acts at once on steel buttons: Rebuild history (manual only), and the Portfolio's waiting AI proposals, a cash one's Confirm and Reject and a Transaction's Pending Action card; what each did shows under them as the status line. While it has unsaved edits its row says "Unsaved edits" in amber under the name, and opening another panel, closing it, leaving the page or closing the tab asks first, as Settings does; going on drops them. Under the table a steel **New Portfolio** button opens the same kind of panel: name, Account Type and one amber Add. Beside it, a steel **Import positions CSV** button (#103) opens a panel of the same kind: a file input, then each account of the file under a hairline (its masked number and name in board caps, where it goes, a one-line summary, its changes and skipped rows as lists in Public Sans, a refused account as `so-error`), one amber Apply, and a steel Undo per Portfolio it imported into. The chart marks the day a Portfolio's first import landed with a dashed steel rule and its muted label ("Fidelity Rollover IRA added"). With no Portfolios there is no chart, tiles or table: one muted line explains Portfolios, and New Portfolio's panel is open, without a Close. At 1100px and up the AI panel is a 380px column beside the page; below it, it follows the Portfolios.

**Holdings** (#104) follows the Portfolio table in the same 6px steel frame on Board Well and the same row look: one semantic `<table>` captioned "Holdings · Balance" (or Taxable, Retirement, Other), following the selector tiles: Balance, and any time a Portfolio is charted, shows every Portfolio's; a group's tile only that group's. Columns: holding (board caps like a Portfolio's name; a stock's symbol (its shorts' "VTI short"), an option's "SPY 2027-01-15 90 PUT", a Credit Spread's "SPY 2027-01-15 500/495 PUT spread", or Cash) · Portfolio (muted: an option's or spread's own, or "2 Portfolios" for a merged row) · quantity · average cost (cost-weighted) · value · gain or loss (amount and arrow by sign in Flap Text, its percent muted under it, never green or red) · share of the total; the total in the foot, its label in muted board caps and its figure in Public Sans, always the chosen tile's value. A stock or fund several Portfolios hold is one row, and Cash is one row; each opens (a click on the row, or its name, a button with `aria-expanded`) to one muted, indented line per Portfolio, the open row on Flap Top: a stock's line its quantity, average cost, value and gain there, a cash line where the cash comes from and how old it is ("Cash Balance, set …" or "never set"; "Broker cash, synced …" for a Linked Portfolio). A symbol's longs and its shorts are two rows, never netted: the short row's name is its symbol and a muted, smaller "short" tag ("VTI short"), its quantity, value and share negative as its Positions' are, and it opens on its own to its own Portfolios' lines. Options and Credit Spreads are a row each, never merged into their underlying, and don't open. A value priced by a fallback says so under it in muted 12px ("at Broker mark", "at cost"); a merged row is as unsure as its least sure line. Sorted by value, largest first; Holding, Value and Gain / loss head their columns as buttons that sort by them (a second press turns the order around), the sorted heading amber with its arrow and `aria-sort`. Figures read "—" until it loads; nothing held reads "Nothing held here yet." and an error shows in place as `so-error`. It drops columns by its own width: average cost at 880px and below, quantity at 760px, share at 620px, Portfolio at 520px; holding, value and gain always stay, and at 460px it tightens and drops cents with the Portfolio table.

**The AI column** (#99) is a steel `so-panel` headed "AI" in board caps with a steel Hide button (`aria-expanded`, `aria-controls`, named "Hide the AI panel"). Hide collapses it to a 56px strip whose heading and Show button read down it (below 1100px, to its heading bar); Show opens it again, and the button keeps focus both ways. Whether it is collapsed is remembered on this device (localStorage, `store/accountsAi.ts`), read after the first render, so it matches the server's, but before the first paint (a layout effect), so a collapsed column never shows open for a frame; collapsed, its contents are only hidden, so a half-typed turn stays. At 1100px and up it is sticky and its face fills the screen under the TopBar (at most 780px); below, it is 560px tall at full width. Above the chat, **Import a statement** is a disclosure in muted board caps over `so-field` labels (Into, Screenshot, Or its text) on the board's select, file input and textarea, a muted hint, and Import, the column's one amber button; an unreadable screenshot shows as `so-error` in place. The chat keeps its own markup: its speaker labels take the board face, its input the board's 42px well, SEND a steel button.

### Settings Panel
An item's steel `so-panel`, titled with its name (#85). Its body holds its fields: each an `so-field` label with where its value comes from beside it (default, saved, or "set by environment", which shows the field disabled with a dashed border), the control (a board input or a 42px select; a secret has a steel Clear beside it), and its hint in muted Public Sans. Its foot holds **Save**, the panel's one amber button (it reads "Saving…" while it saves), then Discard and any secondary action (Test connection, a Broker's Check) as steel-bordered buttons; Save and Discard are disabled while nothing differs from what's saved. Under them is one status line: a failed save as `so-error`, else "✓ Saved" until the next edit, else a failed Test connection as `so-error` (Save stays enabled), else a Test connection that worked with a ✓, else the hint in muted Public Sans. Save sends only that item's changes; when it succeeds the row flips (see the save flip above). An item that acts straight away (passkeys, password, sessions, API Tokens, Sign-up, Users, a Broker with only a Trade Grant) has no foot: its records sit in a list under hairline rules, each with small steel buttons to the right, and what an action did shows under it as the same status line (✓ and what it did, or `so-error`); its one amber button is its primary action (Add a passkey, Change password, Sign out other sessions, Make API Token, Add User, Make an invite link; Open sign-up's maximum number of Users has a steel Save beside it). A Plugin's panel opens with its on/off switch (where its setting comes from beside it, as a field's is), a drafted field its Save saves with its Settings, all or nothing (#90), its state as its row's lamp and words, and its Docs link; Check is a steel button in its foot, or in its body for a Plugin with nothing to save (switched by environment, with no Settings). The board marks the row whose panel has unsaved edits with "Unsaved edits" in amber in its value cell.

## Do's and Don'ts

### Do:
- **Do** declare every token of this world on the `.board-world` root in `board.css`, and opt a page in with that one class; keep rules only the signed-out pages need under `.signed-out` in `signedOut.css`. The Workspace and the TopBar keep `globals.css` until the Workspace restyle adopts this world on purpose; the one token of this document declared there is the Link Group colours (`--link-*` on `:root`), since the title bars that show them are the Workspace's.
- **Do** keep amber (#ffb020) for now and for the one primary action, and red (#f0706a, lamp #b0453e) for closed and refused.
- **Do** show errors in place in the panel as `so-error` with its red lamp dot and `role="alert"`, never as toasts.
- **Do** set the board's voice (titles, labels, buttons, board text) in Barlow Condensed caps and prose and inputs in Public Sans with tabular figures.
- **Do** give every focusable element the 2px amber focus ring at 2px offset.
- **Do** flip only transform and opacity, 300ms per cell with a 55ms stagger, and swap text in one step under reduced motion.
- **Do** keep the form first in the markup, with any aside or wordmark after it, however it is drawn.
- **Do** name sessions as the calendar does (Overnight, Early, Core, Late) and give times in ET as the calendar defines them.

### Don't:
- **Don't** put a second amber button in a panel; the other actions are steel-bordered buttons or links.
- **Don't** round panels, frames, inputs or buttons; only flap cells (2px) and lamps (circles) curve.
- **Don't** add drop shadows to surfaces; the only glow is the lit lamp's.
- **Don't** use the monospace stack for prose; it is only for a command to type.
- **Don't** invent a market claim the calendar can't back, or say "pre-market" or "after-hours".
- **Don't** document or restyle from `web/app/globals.css` as if it were this world.
