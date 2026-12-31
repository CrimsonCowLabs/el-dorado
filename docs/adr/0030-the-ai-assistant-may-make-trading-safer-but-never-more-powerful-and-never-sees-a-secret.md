---
status: accepted
---

# The AI assistant may make trading safer but never more powerful, and never sees a secret

The AI assistant is getting tools for settings and app help (PRD #218). It will read the settings items a User can see and propose changes as a `SET_SETTING` Pending Action, which the User confirms the way they confirm every other AI write (ADR-0002) and every order (ADR-0011). Some settings are what keeps trading safe: the Trading Switch, a Broker's Order Environment, a Plugin's Trade Grant. Others are how someone signs in. Confirming is not enough protection for these. A User who confirms quickly, or a prompt injection hidden in news or a statement image, could turn a "yes" into real-money orders or a lost account. This ADR fixes where that line is, so it doesn't wear down one exception at a time.

## Decision

**The assistant may propose a settings change that makes trading safer or less powerful, but never one that makes it more powerful or touches sign-in, and it never sees a secret's value.** For each change it may not propose, it gives the User numbered steps in the app's own labels and a link to the settings item, and the User makes the change there.

It never proposes:

- turning the **Trading Switch on**;
- switching a Broker's **Order Environment to production**;
- **giving a Trade Grant**;
- anything about **passkeys, passwords, sessions, API tokens, Users or Admin roles**.

The opposite direction is allowed and goes through `SET_SETTING` as usual: turning the Trading Switch off, switching back to sandbox, revoking a Trade Grant.

**Secrets.** For an API key, a broker credential or an OAuth grant, the assistant knows only whether it is set and whether its last check passed. The value never reaches a tool result, a prompt or an Audit Log Entry, and `SET_SETTING` can't target a secret. The assistant never asks for a secret in chat and never accepts one typed there: chat text goes to the LLM provider and stays in the conversation history. Secrets are entered on their settings item only.

**Enforced on the server.** The refused list and the secret rule are checked by the server when a `SET_SETTING` is proposed and again when it is confirmed, not only in the prompt, so no model output or edited Pending Action can get past them.

## Considered options

- **Every change through `SET_SETTING`, with the confirmation as the only guard.** This is the same as every other AI write. It was rejected for these settings, because the cost of a wrong confirmation is real money or a lost account, and the assistant reads untrusted text (news, statements, web content) that could ask for exactly these changes.
- **Read-only: the assistant explains settings and never changes them.** This is safest, but turning trading off or picking a model by chat is useful and harmless, so it was rejected.
- **The refused list in the prompt only.** This is cheaper, but a prompt is not a boundary, so it was rejected.

## Consequences

- Moving into production, turning trading on and giving a Trade Grant always take a deliberate step on the Settings board, with nothing to approve in chat. The assistant's steps make that step easy to find.
- Each item that holds a Setting has to say in the shared settings catalogue (#219) whether it is secret and which direction of a change is refused. A new trading or sign-in setting must be added to the refused list when it is added to the catalogue.
- Server-wide Settings follow the same rules, and only an Admin's assistant proposes changes to them (#223).
- Changing this list means a new ADR.
