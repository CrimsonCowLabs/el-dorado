// Settings › Users (ADR-0021, #67), in the browser: the server's Users as an Admin manages them,
// and the calls to the API server's /api/users through the /api proxy, which only an Admin may
// make. The API server applies every rule (unique usernames, the Admins it needs) and has the
// last word; this module only says what to offer and how to describe a User.

import { apiGet, apiPatch, apiPost, ApiError } from "./api";
import { MIN_PASSWORD_LENGTH } from "./accountForm";
import type { UserRole } from "./useWebSession";

/** A User as Settings › Users lists one. */
export type UserAccount = {
  id: number;
  username: string;
  role: UserRole;
  /** An Admin disabled them: they can't sign in. */
  disabled: boolean;
  /** They have a temporary password, which they must change at their next sign-in. */
  mustChangePassword: boolean;
  createdAt: string;
};

/** Who can get an account (ADR-0021). Only Closed so far: an Admin adds every User here. */
export type SignUpMode = "closed";

export type UsersList = { users: UserAccount[]; signUpMode: SignUpMode };

export const USERS_API_PATH = "/api/users";

export const usersQueryKey = ["users"];

export function fetchUsers(): Promise<UsersList> {
  return apiGet<UsersList>(USERS_API_PATH);
}

/** Adds a User with a temporary password they change at their first sign-in. */
export async function addUser(input: { username: string; password: string; role: UserRole }): Promise<UserAccount> {
  return (await apiPost<{ user: UserAccount }>(USERS_API_PATH, input)).user;
}

/** Promotes or demotes a User, or disables or enables one: one change a call. */
export async function changeUser(id: number, change: { role: UserRole } | { disabled: boolean }): Promise<UserAccount> {
  return (await apiPatch<{ user: UserAccount }>(`${USERS_API_PATH}/${id}`, change)).user;
}

/** A call the API server answers with 204 and no body; throws ApiError with its message otherwise. */
async function sendExpectingNoContent(method: "POST" | "DELETE", path: string, body?: unknown): Promise<void> {
  const res = await fetch(
    path,
    body === undefined ? { method } : { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }
  );
  if (res.ok) return;
  const data = await res.json().catch(() => ({}));
  throw new ApiError(data.error ?? `HTTP ${res.status}`, res.status, data);
}

/** Gives a User a temporary password, ending their sessions. */
export function resetUserPassword(id: number, password: string): Promise<void> {
  return sendExpectingNoContent("POST", `${USERS_API_PATH}/${id}/password`, { password });
}

/** Deletes a User and all their data; `confirm` must be their username. */
export function deleteUser(id: number, confirm: string): Promise<void> {
  return sendExpectingNoContent("DELETE", `${USERS_API_PATH}/${id}?confirm=${encodeURIComponent(confirm)}`);
}

/** Why the Add User form can't be sent yet, or null. */
export function newUserProblem({ username, password }: { username: string; password: string }): string | null {
  if (!username.trim()) return "Enter a username.";
  return temporaryPasswordProblem(password);
}

/** Why a temporary password can't be used, or null. */
export function temporaryPasswordProblem(password: string): string | null {
  if (password.length < MIN_PASSWORD_LENGTH) return `Use a temporary password of at least ${MIN_PASSWORD_LENGTH} characters.`;
  return null;
}

/** Whether what the Admin typed names the User, so Delete may go ahead. */
export function deleteConfirmed(typed: string, user: Pick<UserAccount, "username">): boolean {
  return typed.trim() === user.username;
}

/** What a User's row says about them besides their name: their role, and whether they are
 * disabled or still have a temporary password. */
export function userStatus(user: UserAccount): string[] {
  const status = [user.role === "admin" ? "Admin" : "User"];
  if (user.disabled) status.push("Disabled");
  if (user.mustChangePassword) status.push("Temporary password");
  return status;
}

/** Whether `user` is the signed-in one, named by `username` (usernames compare case-insensitively). */
export function isSignedInUser(user: Pick<UserAccount, "username">, username: string | undefined): boolean {
  return username !== undefined && user.username.toLowerCase() === username.toLowerCase();
}

/** What Settings › Users says about Sign-up mode. */
export function signUpModeText(mode: SignUpMode): string {
  switch (mode) {
    case "closed":
      return "Closed: only an Admin adds Users, here, each with a temporary password they change at their first sign-in.";
  }
}
