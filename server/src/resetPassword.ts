// Resets a User's password (#17, ADR-0016, ADR-0021) from a shell on the server, for a User
// locked out of the web app. Running it proves access to the server, which already holds every
// byte of the data the web sign-in protects. It ends every one of that User's Web Sessions and
// leaves their passkeys alone. The command itself is resetPasswordCommand.ts; see README ›
// Signing in. `--username <name>` names the User (#67), compared case-insensitively; without it,
// it resets the first Admin, the one User there was before Users could be added.
import { normalizeUsername, passwordProblem, type UserStore } from "./userStore.js";

/**
 * The command line's `--username <name>` or `--username=<name>`: `{ username }`, undefined when it
 * names no one (the first Admin), or an error for a `--username` with no name, which must never
 * fall back to resetting the first Admin instead.
 */
export function usernameArg(argv: string[]): { username?: string } | { error: string } {
  const at = argv.findIndex((arg) => arg === "--username" || arg.startsWith("--username="));
  if (at === -1) return {};
  const arg = argv[at];
  const name = arg === "--username" ? argv[at + 1] : arg.slice("--username=".length);
  if (!name || name.startsWith("--") || !normalizeUsername(name)) return { error: "--username needs a User's name. Nothing was changed." };
  return { username: name };
}

export async function resetPassword({
  store,
  username,
  readPassword,
}: {
  store: UserStore;
  /** Whose password to reset, or undefined for the first Admin. */
  username?: string;
  readPassword: (prompt: string) => Promise<string>;
}): Promise<{ ok: boolean; message: string }> {
  if (!store.exists()) {
    return { ok: false, message: "There is no account yet. Open the web app to create it in the Setup Wizard." };
  }
  const user = username === undefined ? store.firstAdmin() : store.byUsername(username);
  if (user === undefined) return { ok: false, message: `There is no User named ${normalizeUsername(username ?? "")}. Nothing was changed.` };
  const password = await readPassword(`New password for ${user.username}: `);
  const confirm = await readPassword("Repeat the new password: ");
  if (password !== confirm) return { ok: false, message: "The passwords don't match. Nothing was changed." };
  const problem = passwordProblem(password);
  if (problem) return { ok: false, message: `${problem} Nothing was changed.` };
  await store.setPassword(user.id, password);
  return {
    ok: true,
    message: `The password for ${user.username} was reset, and every web session of theirs was signed out.`,
  };
}
