// The in-app links in an AI chat reply (#220): the assistant links a settings item it talks about
// as a Markdown link, [Trading Switch](/settings/trading-switch), or names its path bare. Both
// become links in the chat. Only paths under /settings are links: a reply's text may come from
// untrusted data (news, a statement), so any other URL, javascript: and other sites included, stays
// plain text.

export type ChatTextPart = { text: string } | { href: string; label: string };

/** A path under /settings: /settings, or /settings/<item>, an item's id possibly with a
 * Plugin's encoded id after brokers/ or plugins/. A dot is kept only inside a segment, so a
 * sentence's full stop isn't. */
const SEGMENT = String.raw`[A-Za-z0-9_~%-]+(?:\.[A-Za-z0-9_~%-]+)*`;
const SETTINGS_PATH = String.raw`/settings(?:/${SEGMENT})*`;

/** A Markdown link to a settings path, or a bare one starting the text or after a space or "(". */
const LINK = new RegExp(String.raw`\[([^\]\n]+)\]\((${SETTINGS_PATH})\)|(^|[\s(])(${SETTINGS_PATH})(?![\w/])`, "g");

/** A reply split into its text and its /settings links, in order. */
export function chatTextParts(text: string): ChatTextPart[] {
  const parts: ChatTextPart[] = [];
  let at = 0;
  const pushText = (s: string) => {
    if (!s) return;
    const last = parts.at(-1);
    if (last && "text" in last) last.text += s;
    else parts.push({ text: s });
  };
  for (const m of text.matchAll(LINK)) {
    const start = m.index ?? 0;
    pushText(text.slice(at, start));
    if (m[2] !== undefined) {
      parts.push({ href: m[2], label: m[1] });
    } else {
      pushText(m[3]);
      parts.push({ href: m[4], label: m[4] });
    }
    at = start + m[0].length;
  }
  pushText(text.slice(at));
  return parts;
}
