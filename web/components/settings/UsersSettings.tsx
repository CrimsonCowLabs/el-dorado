"use client";

import { APP_LABELS } from "@crimsoncowlabs/el-dorado-settings-catalogue/help";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import PanelBody from "./PanelBody";
import { ResultLine, type ActionResult } from "./PanelFoot";
import { useUnsavedEdits } from "./unsavedEdits";
import {
  addUser,
  changeUser,
  createInvite,
  deleteConfirmed,
  deleteUser,
  fetchInvites,
  fetchUsers,
  inviteLink,
  invitesQueryKey,
  inviteStatusText,
  isSignedInUser,
  newUserProblem,
  OPEN_SIGN_UP_WARNING,
  parseMaxUsers,
  revokeInvite,
  setMaxUsers,
  setSignUpMode,
  SIGN_UP_MODES,
  signUpModeText,
  temporaryPasswordProblem,
  userStatus,
  usersQueryKey,
  resetUserPassword,
  type MaxUsers,
  type SignUpMode,
  type UserAccount,
} from "../../lib/users";
import { copyText } from "../../lib/copyText";
import { webSessionQuery } from "../../lib/useWebSession";

type Result = ActionResult;

const messageOf = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** The Users list (GET /api/users), with its loading and its error in place. */
function useUsers() {
  return useQuery({ queryKey: usersQueryKey, queryFn: fetchUsers });
}

/**
 * The Users panel (ADR-0021, #67; Settings › Users until #86), in the Server group, for Admins:
 * every User on the server by name, role and status, never anything of their own data, and the
 * Add User form. An Admin adds a User with a temporary password, which the User changes at their
 * first sign-in; promotes or demotes one; disables one (they can't sign in, and their sessions
 * end) or enables them again; resets one's password to a new temporary one; or deletes one with
 * all their data, after typing their username. Each acts straight away, with no Save; Add User
 * is the panel's one amber button. The API server refuses what would leave the server without
 * the Admins it needs, and an Admin's disabling or deleting themselves, and its message is shown.
 */
export default function UsersPanel() {
  const queryClient = useQueryClient();
  const { data, error, isLoading } = useUsers();
  const { data: session } = useQuery(webSessionQuery);
  const [result, setResult] = useState<Result>(null);

  /** Runs one change, then shows its outcome and reloads the list either way. */
  async function run(change: () => Promise<unknown>, done: string): Promise<boolean> {
    setResult(null);
    try {
      await change();
      setResult({ ok: true, message: done });
      return true;
    } catch (err) {
      setResult({ ok: false, message: messageOf(err) });
      return false;
    } finally {
      await queryClient.invalidateQueries({ queryKey: usersQueryKey });
    }
  }

  return (
    <PanelBody>
      {isLoading && <p className="so-note">Loading the Users…</p>}
      {error && (
        <p className="so-error" role="alert">
          {messageOf(error)}
        </p>
      )}
      {data && (
        <ul className="settings-item-list" aria-label="Users">
          {data.users.map((user) => (
            <UserRow key={user.id} user={user} isYou={isSignedInUser(user, session?.username)} run={run} />
          ))}
        </ul>
      )}
      <ResultLine result={result} />
      <AddUser run={run} />
    </PanelBody>
  );
}

type Run = (change: () => Promise<unknown>, done: string) => Promise<boolean>;

/**
 * The Sign-up panel (ADR-0021; part of Settings › Users until #86), for Admins: Sign-up mode,
 * which applies as soon as it is picked, and with it Invite (#70) the invite links: an Admin
 * makes one, which is shown once to copy and send, and sees each one's state, revoking one not
 * yet used. With Open (#71), the warning that every User shares the server's market-data quotas,
 * and the maximum number of Users, saved with a steel Save beside it. Its one amber button is
 * Invite's Make an invite link button.
 */
export function SignUpPanel() {
  const { data, error, isLoading } = useUsers();
  return (
    <PanelBody>
      {isLoading && <p className="so-note">Loading…</p>}
      {error && (
        <p className="so-error" role="alert">
          {messageOf(error)}
        </p>
      )}
      {data && <SignUpSettings mode={data.signUpMode} maxUsers={data.maxUsers} />}
    </PanelBody>
  );
}

/** Sign-up mode and what goes with the mode chosen, from the Users list's answer. */
function SignUpSettings({ mode, maxUsers }: { mode: SignUpMode; maxUsers?: MaxUsers }) {
  const queryClient = useQueryClient();
  const invites = useQuery({ queryKey: invitesQueryKey, queryFn: fetchInvites, enabled: mode === "invite" });
  const [result, setResult] = useState<Result>(null);
  const [busy, setBusy] = useState(false);
  const [link, setLink] = useState<string | null>(null);
  const [copied, setCopied] = useState<"copied" | "failed" | null>(null);

  async function run(change: () => Promise<unknown>, done: string | null) {
    setBusy(true);
    setResult(null);
    try {
      await change();
      if (done) setResult({ ok: true, message: done });
    } catch (err) {
      setResult({ ok: false, message: messageOf(err) });
    } finally {
      setBusy(false);
      // ["users"] is a prefix of the invites' key, so this reloads them too.
      await queryClient.invalidateQueries({ queryKey: usersQueryKey });
    }
  }

  async function changeMode(next: SignUpMode) {
    setLink(null);
    await run(() => setSignUpMode(next), null);
  }

  async function makeInvite() {
    setCopied(null);
    await run(async () => {
      const { token } = await createInvite();
      setLink(inviteLink(window.location.origin, token));
    }, null);
  }

  return (
    <>
      <div className="settings-field">
        <label htmlFor="setting-sign-up-mode" className="so-field">
          Sign-up mode
        </label>
        <select
          id="setting-sign-up-mode"
          className="settings-field-control"
          value={mode}
          disabled={busy}
          onChange={(e) => void changeMode(e.target.value as SignUpMode)}
        >
          {SIGN_UP_MODES.map((m) => (
            <option key={m.id} value={m.id}>
              {m.label}
            </option>
          ))}
        </select>
        <p className="settings-field-note">{signUpModeText(mode)} It applies as soon as you pick it.</p>
      </div>
      {mode === "open" && (
        <>
          <p className="so-note" role="note">
            {OPEN_SIGN_UP_WARNING}
          </p>
          {maxUsers && <MaxUsersField key={maxUsers.value ?? "none"} maxUsers={maxUsers} busy={busy} run={run} />}
        </>
      )}
      {mode === "invite" && (
        <>
          <button type="button" className="so-btn so-btn-primary settings-align-start" disabled={busy} onClick={() => void makeInvite()}>
            {APP_LABELS.MAKE_AN_INVITE_LINK}
          </button>
          {link && (
            <div className="settings-field" role="status">
              <span>
                Send this link to the person you&apos;re inviting. It is shown only now, works once, and expires in 7 days.
              </span>
              <span className="settings-field-secret">
                <input readOnly aria-label="Invite link" value={link} onFocus={(e) => e.target.select()} />
                <button type="button" className="so-btn" onClick={() => void copyText(link).then(setCopied)}>
                  {copied === "copied" ? "Copied" : copied === "failed" ? "Copy failed" : "Copy"}
                </button>
              </span>
            </div>
          )}
          {invites.data && invites.data.length > 0 && (
            <ul className="settings-item-list" aria-label="Invites">
              {invites.data.map((invite) => (
                <li key={invite.id} className="settings-item-row">
                  <span>
                    <span className="settings-field-note">
                      Made {invite.createdAt.slice(0, 10)}
                      {invite.createdBy ? ` by ${invite.createdBy}` : ""} ·{" "}
                    </span>
                    {inviteStatusText(invite)}
                  </span>
                  <button
                    type="button"
                    className="so-btn settings-btn-small"
                    disabled={busy}
                    onClick={() =>
                      void run(
                        () => revokeInvite(invite.id),
                        invite.status === "pending" ? "The invite was revoked: its link no longer works." : null
                      )
                    }
                  >
                    {invite.status === "pending" ? "Revoke" : "Remove"}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
      <ResultLine result={result} />
    </>
  );
}

/** The maximum number of Users Open sign-up makes room for (#71): blank for no maximum. An Admin
 * can still add Users beyond it. */
function MaxUsersField({
  maxUsers,
  busy,
  run,
}: {
  maxUsers: MaxUsers;
  busy: boolean;
  run: (change: () => Promise<unknown>, done: string | null) => Promise<void>;
}) {
  const saved = maxUsers.value === null ? "" : String(maxUsers.value);
  const [typed, setTyped] = useState(saved);
  const [problem, setProblem] = useState<string | null>(null);
  // A maximum typed and not saved asks before it is left behind, as every panel's edits do.
  useUnsavedEdits(typed.trim() !== saved);

  async function save(e: FormEvent) {
    e.preventDefault();
    const parsed = parseMaxUsers(typed);
    if ("problem" in parsed) return setProblem(parsed.problem);
    setProblem(null);
    await run(
      () => setMaxUsers(parsed.max),
      parsed.max === null ? "There is no maximum number of Users." : `Sign-up stops once there are ${parsed.max} Users.`
    );
  }

  return (
    <form className="settings-field" data-locked={maxUsers.editable ? undefined : ""} onSubmit={(e) => void save(e)}>
      <label htmlFor="setting-max-users" className="so-field">
        Maximum number of Users
      </label>
      <span className="settings-field-secret">
        <input
          id="setting-max-users"
          inputMode="numeric"
          value={typed}
          placeholder="No maximum"
          disabled={!maxUsers.editable}
          onChange={(e) => setTyped(e.target.value)}
        />
        {maxUsers.editable && (
          <button type="submit" className="so-btn" disabled={busy}>
            Save
          </button>
        )}
      </span>
      <span className="settings-field-note">
        {maxUsers.editable
          ? "Counts every User, disabled ones too. Blank for no maximum. An Admin can still add Users beyond it."
          : "Set by environment (MAX_USERS), so it can't be changed here."}
      </span>
      {problem && (
        <p className="so-error" role="alert">
          {problem}
        </p>
      )}
    </form>
  );
}

/** One User, with what an Admin can do to them, each a steel button. Reset and Delete each open a
 * small form first. */
function UserRow({ user, isYou, run }: { user: UserAccount; isYou: boolean; run: Run }) {
  const [open, setOpen] = useState<"reset" | "delete" | null>(null);
  const [typed, setTyped] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const toggle = (form: "reset" | "delete") => {
    setOpen((o) => (o === form ? null : form));
    setTyped("");
    setProblem(null);
  };
  const act = async (change: () => Promise<unknown>, done: string) => {
    setBusy(true);
    const ok = await run(change, done);
    setBusy(false);
    if (ok) setOpen(null);
    return ok;
  };

  async function toggleAdmin() {
    const ok = await act(
      () => changeUser(user.id, { role: admin ? "user" : "admin" }),
      admin ? `${user.username} is no longer an Admin.` : `${user.username} is now an Admin.`
    );
    // An Admin who stepped down can't see this page any more: Settings opens as it now is for them.
    if (ok && admin && isYou) window.location.assign("/settings");
  }

  async function submitReset(e: FormEvent) {
    e.preventDefault();
    const bad = temporaryPasswordProblem(typed);
    if (bad) return setProblem(bad);
    await act(() => resetUserPassword(user.id, typed), `${user.username} has a new temporary password, and was signed out everywhere.`);
  }

  async function submitDelete(e: FormEvent) {
    e.preventDefault();
    if (!deleteConfirmed(typed, user)) return setProblem(`Type ${user.username} to delete them.`);
    await act(() => deleteUser(user.id, typed.trim()), `${user.username} and all their data were deleted.`);
  }

  const admin = user.role === "admin";
  const small = "so-btn settings-btn-small";
  return (
    <li aria-label={user.username}>
      <div className="settings-item-row">
        <span>
          <span className="settings-item-name">{user.username}</span>
          {isYou && <span className="settings-field-note"> (you)</span>}
          <span className="settings-field-note"> · {userStatus(user).join(" · ")}</span>
        </span>
        <span className="settings-row-actions">
          <button type="button" className={small} disabled={busy} onClick={() => void toggleAdmin()}>
            {admin ? APP_LABELS.REMOVE_ADMIN : APP_LABELS.MAKE_ADMIN}
          </button>
          {!isYou && (
            <button
              type="button"
              className={small}
              disabled={busy}
              onClick={() =>
                void act(
                  () => changeUser(user.id, { disabled: !user.disabled }),
                  user.disabled ? `${user.username} can sign in again.` : `${user.username} is disabled and was signed out everywhere.`
                )
              }
            >
              {user.disabled ? "Enable" : "Disable"}
            </button>
          )}
          <button type="button" className={small} disabled={busy} aria-expanded={open === "reset"} onClick={() => toggle("reset")}>
            {APP_LABELS.RESET_PASSWORD}
          </button>
          {!isYou && (
            <button type="button" className={small} disabled={busy} aria-expanded={open === "delete"} onClick={() => toggle("delete")}>
              {APP_LABELS.DELETE_USER}
            </button>
          )}
        </span>
      </div>
      {open === "reset" && (
        <form className="settings-field" onSubmit={(e) => void submitReset(e)}>
          <label className="so-field">
            New temporary password for {user.username}
            <input type="text" autoComplete="off" value={typed} onChange={(e) => setTyped(e.target.value)} />
          </label>
          <span className="settings-field-note">
            They must change it at their next sign-in. Every session of theirs ends; their passkeys keep working.
          </span>
          <button type="submit" className={`${small} settings-align-start`} disabled={busy}>
            Set temporary password
          </button>
        </form>
      )}
      {open === "delete" && (
        <form className="settings-field" onSubmit={(e) => void submitDelete(e)}>
          <label className="settings-field-note settings-label">
            Type {user.username} to delete them and all their data: their Portfolios and Transactions, Memory, Audit Log,
            Broker credentials and settings. This can&apos;t be undone.
            <input type="text" autoComplete="off" value={typed} onChange={(e) => setTyped(e.target.value)} />
          </label>
          <button type="submit" className={`${small} settings-align-start`} disabled={busy || !deleteConfirmed(typed, user)}>
            Delete {user.username}
          </button>
        </form>
      )}
      {problem && (
        <p className="so-error" role="alert">
          {problem}
        </p>
      )}
    </li>
  );
}

/** The Add User form: a username, a temporary password, and whether they are an Admin. */
function AddUser({ run }: { run: Run }) {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [makeAdmin, setMakeAdmin] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    const bad = newUserProblem({ username, password });
    setProblem(bad);
    if (bad) return;
    setBusy(true);
    const name = username.trim();
    const ok = await run(
      () => addUser({ username: name, password, role: makeAdmin ? "admin" : "user" }),
      `Added ${name}. Give them the temporary password; they choose their own at their first sign-in.`
    );
    setBusy(false);
    if (!ok) return;
    setUsername("");
    setPassword("");
    setMakeAdmin(false);
  }

  return (
    <form className="settings-add-form" aria-labelledby="settings-add-user-title" onSubmit={(e) => void submit(e)}>
      <h3 id="settings-add-user-title" className="settings-subhead">
        Add a User
      </h3>
      <label className="so-field">
        Username
        <input name="new-username" autoComplete="off" value={username} onChange={(e) => setUsername(e.target.value)} />
      </label>
      <label className="so-field">
        Temporary password
        <input name="temporary-password" type="text" autoComplete="off" value={password} onChange={(e) => setPassword(e.target.value)} />
      </label>
      <label className="settings-check">
        <input type="checkbox" checked={makeAdmin} onChange={(e) => setMakeAdmin(e.target.checked)} />
        Admin: can also change the server&apos;s settings and manage Users
      </label>
      {problem && (
        <p className="so-error" role="alert">
          {problem}
        </p>
      )}
      <button type="submit" className="so-btn so-btn-primary settings-align-start" disabled={busy}>
        Add User
      </button>
    </form>
  );
}
