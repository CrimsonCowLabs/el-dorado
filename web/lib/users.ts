// Settings › Users (ADR-0021, #67), in the browser: the server's Users as an Admin manages them,
// and the calls to the API server's /api/users through the /api proxy, which only an Admin may
// make. The API server applies every rule (unique usernames, the Admins it needs) and has the
// last word; this module only says what to offer and how to describe a User.

import { apiGet, apiPatch, apiPost, apiPut, ApiError } from "./api";
import { SIGN_UP_PATH } from "./pageGate";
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

/** Who can get an account (ADR-0021): Closed, where an Admin adds every User here (#67), Invite,
 * where an Admin's invite links let people sign up too (#70), or Open, where anyone at the sign-in
 * page can (#71). */
export type SignUpMode = "closed" | "invite" | "open";

export const SIGN_UP_MODES: Array<{ id: SignUpMode; label: string }> = [
  { id: "closed", label: "Closed" },
  { id: "invite", label: "Invite" },
  { id: "open", label: "Open" },
];

/** An invite link as Settings › Users lists one (#70): never its token. */
export type Invite = {
  id: number;
  /** The Admin who made it, or null once they are deleted. */
  createdBy: string | null;
  createdAt: string;
  expiresAt: string;
  status: "pending" | "used" | "expired";
  /** The User it made, once used (null once they are deleted). */
  usedBy: string | null;
};

/** The most Users Open sign-up makes room for (#71): null for no maximum. Not editable here when an
 * env var sets it. */
export type MaxUsers = { value: number | null; editable: boolean };

export type UsersList = { users: UserAccount[]; signUpMode: SignUpMode; maxUsers: MaxUsers };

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

/** Sets Sign-up mode, a server Setting, as Settings saves every other. */
export async function setSignUpMode(mode: SignUpMode): Promise<void> {
  await apiPut("/api/settings", { SIGN_UP_MODE: mode });
}

/** Sets the maximum number of Users (#71), a server Setting; null for no maximum. */
export async function setMaxUsers(max: number | null): Promise<void> {
  await apiPut("/api/settings", { MAX_USERS: max === null ? null : String(max) });
}

/** The maximum number of Users the Admin typed, or why it can't be saved: blank is no maximum. */
export function parseMaxUsers(typed: string): { max: number | null } | { problem: string } {
  const value = typed.trim();
  if (value === "") return { max: null };
  if (!/^[1-9]\d{0,8}$/.test(value)) return { problem: "Enter a whole number above 0, or leave it blank for no maximum." };
  return { max: Number(value) };
}

export const INVITES_API_PATH = `${USERS_API_PATH}/invites`;

export const invitesQueryKey = ["users", "invites"];

export async function fetchInvites(): Promise<Invite[]> {
  return (await apiGet<{ invites: Invite[] }>(INVITES_API_PATH)).invites;
}

/** Makes an invite; `token` goes in its link and is never available again. */
export function createInvite(): Promise<{ invite: Invite; token: string }> {
  return apiPost(INVITES_API_PATH, {});
}

/** Revokes an invite, or removes a used or expired one from the list. */
export function revokeInvite(id: number): Promise<void> {
  return sendExpectingNoContent("DELETE", `${INVITES_API_PATH}/${id}`);
}

/** The link that opens the sign-up page with the invite, at the web app's `origin`. */
export function inviteLink(origin: string, token: string): string {
  return `${origin}${SIGN_UP_PATH}?invite=${encodeURIComponent(token)}`;
}

/** What an invite's row says about it: whether it can still be used, and until when, or by whom it was. */
export function inviteStatusText(invite: Invite): string {
  const day = (iso: string) => iso.slice(0, 10);
  switch (invite.status) {
    case "pending":
      return `Unused · expires ${day(invite.expiresAt)}`;
    case "expired":
      return `Expired ${day(invite.expiresAt)}`;
    case "used":
      return invite.usedBy ? `Used by ${invite.usedBy}` : "Used";
  }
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
    case "invite":
      return "Invite: an Admin also makes invite links here, each usable once within 7 days, with which one person chooses their own username and password and becomes a User.";
    case "open":
      return "Open: anyone who reaches the sign-in page can create an account there: 5 tries an hour from each address (from everyone together, unless the API server has TRUST_PROXY set), and up to the maximum number of Users below if one is set.";
  }
}

/** The warning Settings › Users shows while Sign-up is Open (ADR-0021). */
export const OPEN_SIGN_UP_WARNING =
  "Every User shares this server's market-data quotas, so every account created here spends them. New Users bring their own LLM Provider, unless Shared AI is on, when they may use the server's.";
