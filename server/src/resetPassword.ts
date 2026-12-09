// Resets the Owner Account's password (#17, ADR-0016) from a shell on the server, for an owner
// locked out of the web app. Running it proves access to the server, which already holds every
// byte of the data the web sign-in protects. It ends every Web Session. The command itself is
// resetPasswordCommand.ts; see README › Signing in.
import { credentialsProblem, type OwnerAccountStore } from "./ownerAccount.js";

export async function resetPassword({
  store,
  username,
  readPassword,
}: {
  store: OwnerAccountStore;
  /** A new username, or undefined to keep the current one. */
  username?: string;
  readPassword: (prompt: string) => Promise<string>;
}): Promise<{ ok: boolean; message: string }> {
  const current = store.username();
  if (current === undefined) {
    return { ok: false, message: "There is no account yet. Open the web app to create it in the Setup Wizard." };
  }
  const password = await readPassword("New password: ");
  const confirm = await readPassword("Repeat the new password: ");
  if (password !== confirm) return { ok: false, message: "The passwords don't match. Nothing was changed." };
  const problem = credentialsProblem(username ?? current, password);
  if (problem) return { ok: false, message: `${problem} Nothing was changed.` };
  await store.setPassword(password, username);
  return {
    ok: true,
    message: `The password for ${store.username()} was reset, and every web session was signed out.`,
  };
}
