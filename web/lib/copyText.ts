/**
 * Copying text to the clipboard (eodgooch/OpenTerminal#243), for the sign-in code's Copy button. Browsers turn the
 * async clipboard API off on insecure origins other than localhost, such as El Dorado opened
 * at a plain-http:// Tailscale or LAN address (ADR-0014 has it often running on another
 * machine), and it can also refuse (no permission, document not focused). Then the older
 * execCommand("copy") often still works. It never throws: the caller shows "Copied" or
 * "Copy failed".
 */

export type CopyResult = "copied" | "failed";

export type CopyEnv = {
  /** navigator.clipboard, which is undefined on insecure origins. */
  clipboard?: { writeText: (text: string) => Promise<void> };
  /** The older copy method; true when the browser says it copied. */
  legacyCopy: (text: string) => boolean;
};

export async function copyText(text: string, env: CopyEnv = browserCopyEnv()): Promise<CopyResult> {
  if (env.clipboard) {
    try {
      await env.clipboard.writeText(text);
      return "copied";
    } catch {
      // Refused: try the legacy copy below.
    }
  }
  try {
    return env.legacyCopy(text) ? "copied" : "failed";
  } catch {
    return "failed";
  }
}

function browserCopyEnv(): CopyEnv {
  return {
    clipboard: typeof navigator === "undefined" ? undefined : navigator.clipboard,
    legacyCopy: execCommandCopy,
  };
}

/** Copies through a hidden, off-screen textarea and document.execCommand("copy"), which is
 * deprecated but, unlike the clipboard API, isn't limited to secure origins. */
function execCommandCopy(text: string): boolean {
  const textarea = document.createElement("textarea");
  textarea.value = text;
  textarea.setAttribute("readonly", "");
  textarea.style.position = "fixed";
  textarea.style.top = "0";
  textarea.style.left = "-9999px";
  textarea.style.opacity = "0";
  const previousFocus = document.activeElement;
  document.body.appendChild(textarea);
  try {
    textarea.select();
    // select() alone doesn't select a readonly textarea on iOS Safari.
    textarea.setSelectionRange(0, text.length);
    return document.execCommand("copy");
  } finally {
    textarea.remove();
    if (previousFocus instanceof HTMLElement) previousFocus.focus();
  }
}
