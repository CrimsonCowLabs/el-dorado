---
status: accepted
---

# The web app has Workspace, Accounts and Settings pages under a sticky TopBar

El Dorado has been one screen, the Workspace, with everything else opened on top of it: Settings is a modal (`SettingsModal.tsx`), the Setup Wizard an overlay, and the Plugins page (eodgooch/OpenTerminal#252) the only other route. That was fine while the only other things were settings. It stops fitting once the owner wants a place to see what they are worth across all their Portfolios (see ADR-0019 and ADR-0020), and once Settings grows sections that belong to a person rather than the server (ADR-0021). A modal can't be linked to, kept open beside a page or grown into a nav; a page can.

## Decision

**The signed-in web app has three pages, and a sticky TopBar moves between them.**

| Route | Page |
| --- | --- |
| `/` | the **Workspace**, the widget grid, unchanged |
| `/accounts` | the **Accounts page**: the user's balance, their Portfolios grouped by Account Type, valuation history and an AI panel |
| `/settings` | the **Settings page**, its sections in a left nav, each with its own URL (`/settings/<section>`) |
| `/settings/plugins/[id]` | the Plugins page, now one section of the Settings page, at the URLs it already has |

- **Signed out, nothing changes about the gate** (ADR-0016): every page redirects to `/sign-in`, keeping its destination in `?next=`, which accepts each of these routes. The sign-in page doubles as the landing page: a short branded welcome beside the sign-in form. There is no separate public landing route. Whether that page also offers "Create account" is ADR-0021's Sign-up mode.
- **The Settings modal is removed.** The Command Palette's **Settings** command, the TopBar, the AI widget's "configure a provider" link and the Setup Wizard's links all go to `/settings`. The Settings draft keeps its footer (Save, discard) at the bottom of the page, and leaving the page or a section with unsaved edits asks first, as the Plugins page already does. The Setup Wizard stays an overlay on the Workspace (ADR-0010); only what it links to moves.
- **The TopBar is sticky** (it stays at the top while a page scrolls) and is the same on every page:
  - left: the logo, then the tabs **Workspace · Accounts · Settings**, the current page marked;
  - middle: the Market Session and options status, as today;
  - right: a **user menu**, a dropdown under the signed-in username holding Plugins, Tour, Command Palette (⌘K), Users (admins only, ADR-0021) and **Sign out**, which replaces the ⏻ button.
  - Below about 720px wide the tabs fold into the user menu.
- **The Command Palette** gains a command per page (**Workspace**, **Accounts**, **Settings**) and keeps **Plugins** and **Plugins: <name>**.
- **The Sidebar and the Tour belong to the Workspace.** They don't show on the other pages. The Tour's TopBar step describes the tabs and the user menu.
- **The Portfolio widget stays** on the Workspace as the compact view beside the chart, with an **Open in Accounts →** link to the Accounts page.

## Considered options

- **A public landing page at `/`, apart from sign-in.** Rejected: El Dorado is self-hosted, and a page shown to whoever reaches the port gains its owner nothing. The sign-in page carries the welcome instead.
- **Keep Settings a modal and add only the Accounts page.** Rejected: Settings is gaining Personal and Server groups and a Users list (ADR-0021), which a modal can't hold or link to.
- **Navigation in the Sidebar, or only in the Command Palette.** Rejected: the Sidebar is part of the Workspace, and a palette alone hides the pages from anyone who doesn't know it exists.
- **Fold Account & Profile into one page.** Rejected: profile for a user is their username and sign-in (passkeys, password, sessions, API tokens), which is security configuration and stays in Settings › Profile. The Accounts page is only about money.

## Consequences

- New routes `/accounts` and `/settings`, and the middleware accepts both in `?next=`. `SettingsModal` and the store's open-Settings state go.
- CONTEXT.md gains **Accounts page** and **Settings page**; **Plugins page** is now a section of the Settings page; **Tour** names the new TopBar.
- ADR-0010's "Settings modal" and ADR-0016's "⏻ button in the TopBar" now mean the Settings page and the user menu's Sign out.
- **Amendment (#81, #84).** The Settings page no longer has a left nav of sections. It is one board of every item (a filter over rows grouped Personal, then Server for Admins), each item at `/settings/<item>`, with the panel of the one shown beside it. Today's section URLs go to their first item.
