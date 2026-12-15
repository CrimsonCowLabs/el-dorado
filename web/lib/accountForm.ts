// What the Setup Wizard's account step (#17), and the sign-up page (#70), check before they ask the API server, which applies
// the same rules (server/src/userStore.ts, credentialsProblem) and has the last word.

export const MIN_PASSWORD_LENGTH = 8;

export function newAccountProblem({
  username,
  password,
  confirm,
}: {
  username: string;
  password: string;
  confirm: string;
}): string | null {
  if (!username.trim()) return "Enter a username.";
  if (password.length < MIN_PASSWORD_LENGTH) return `Use a password of at least ${MIN_PASSWORD_LENGTH} characters.`;
  if (password !== confirm) return "The passwords don't match.";
  return null;
}

/** POSTs the credentials to one of the /auth routes; the error message when it is refused. */
export async function submitCredentials(
  path: "/auth/sign-in" | "/auth/account" | "/auth/sign-up",
  credentials: { username: string; password: string; invite?: string }
): Promise<string | null> {
  try {
    const res = await fetch(path, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(credentials),
    });
    if (res.ok) return null;
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    return body.error ?? `HTTP ${res.status}`;
  } catch {
    return "The web app isn't reachable.";
  }
}
