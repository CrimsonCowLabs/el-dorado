// The in-app links in an AI chat reply (#220): the assistant links a settings item it talks about
// as a Markdown link, [Trading Switch](/settings/trading-switch), or names its path bare. Both
// become links in the chat. Only the app's own places are links: paths under /settings, the
// Accounts page, and, as a Markdown link only, the Workspace at / (App Help's steps link them,
// #221). A reply's text may come from untrusted data (news, a statement), so any other URL,
// javascript: and other sites included, stays plain text. A label in bold, **LINK ACCOUNT** as
// App Help's steps name one, is shown bold.

export type ChatTextPart = { text: string } | { href: string; label: string } | { strong: string };

/** A path under /settings: /settings, or /settings/<item>, an item's id possibly with a
 * Plugin's encoded id after brokers/ or plugins/. A dot is kept only inside a segment, so a
 * sentence's full stop isn't. Or the Accounts page. */
const SEGMENT = String.raw`[A-Za-z0-9_~%-]+(?:\.[A-Za-z0-9_~%-]+)*`;
const IN_APP_PATH = String.raw`/settings(?:/${SEGMENT})*|/accounts`;

/** A Markdown link to an in-app path (the Workspace's / too), a bare one starting the text or
 * after a space or "(", or bold text. */
const PART = new RegExp(
  String.raw`\[([^\]\n]+)\]\((/|${IN_APP_PATH})\)|(^|[\s(])(${IN_APP_PATH})(?![\w/])|\*\*([^*\n]+)\*\*`,
  "g"
);

/** A reply split into its text, its in-app links and its bold labels, in order. */
export function chatTextParts(text: string): ChatTextPart[] {
  const parts: ChatTextPart[] = [];
  let at = 0;
  const pushText = (s: string) => {
    if (!s) return;
    const last = parts.at(-1);
    if (last && "text" in last) last.text += s;
    else parts.push({ text: s });
  };
  for (const m of text.matchAll(PART)) {
    const start = m.index ?? 0;
    pushText(text.slice(at, start));
    if (m[2] !== undefined) {
      parts.push({ href: m[2], label: m[1] });
    } else if (m[4] !== undefined) {
      pushText(m[3]);
      parts.push({ href: m[4], label: m[4] });
    } else {
      parts.push({ strong: m[5] });
    }
    at = start + m[0].length;
  }
  pushText(text.slice(at));
  return parts;
}
