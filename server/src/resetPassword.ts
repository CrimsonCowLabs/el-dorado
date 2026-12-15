// Resets the Owner Account's password (#17, ADR-0016) from a shell on the server, for an owner
// locked out of the web app. Running it proves access to the server, which already holds every
// byte of the data the web sign-in protects. It ends every one of the account's Web Sessions. The
// command itself is resetPasswordCommand.ts; see README › Signing in. Since ADR-0021 (#60) the
// account is the first Admin, the one User there is until Users can be added.
import { credentialsProblem, normalizeUsername, type OwnerAccountStore } from "./ownerAccount.js";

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
  const admin = store.firstAdmin();
  if (admin === undefined) {
    return { ok: false, message: "There is no account yet. Open the web app to create it in the Setup Wizard." };
  }
  const password = await readPassword("New password: ");
  const confirm = await readPassword("Repeat the new password: ");
  if (password !== confirm) return { ok: false, message: "The passwords don't match. Nothing was changed." };
  const problem = credentialsProblem(username ?? admin.username, password);
  if (problem) return { ok: false, message: `${problem} Nothing was changed.` };
  await store.setPassword(admin.id, password, username);
  return {
    ok: true,
    message: `The password for ${normalizeUsername(username ?? admin.username)} was reset, and every web session was signed out.`,
  };
}
