"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import {
  addUser,
  changeUser,
  deleteConfirmed,
  deleteUser,
  fetchUsers,
  isSignedInUser,
  newUserProblem,
  signUpModeText,
  temporaryPasswordProblem,
  userStatus,
  usersQueryKey,
  resetUserPassword,
  type UserAccount,
} from "../../lib/users";
import { webSessionQuery } from "../../lib/useWebSession";

type Result = { ok: boolean; message: string } | null;

const messageOf = (err: unknown) => (err instanceof Error ? err.message : String(err));

/**
 * Settings › Users (ADR-0021, #67), in the Server group, for Admins: every User on the server, and
 * Sign-up mode, which is Closed, so this is where each User gets their account. An Admin adds a
 * User with a temporary password, which the User changes at their first sign-in; promotes or
 * demotes one; disables one (they can't sign in, and their sessions end) or enables them again;
 * resets one's password to a new temporary one; or deletes one with all their data, after typing
 * their username. The API server refuses what would leave the server without the Admins it needs,
 * and an Admin's disabling or deleting themselves, and its message is shown.
 */
export default function UsersSettings() {
  const queryClient = useQueryClient();
  const { data, error, isLoading } = useQuery({ queryKey: usersQueryKey, queryFn: fetchUsers });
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
    <div className="p-3 overflow-auto flex-1">
      <div className="max-w-[640px] flex flex-col gap-4">
        <section className="flex flex-col gap-2" aria-labelledby="settings-users-title">
          <h3 id="settings-users-title" className="panel-title">
            Users
          </h3>
          {isLoading && <p className="dim">Loading…</p>}
          {error && (
            <p className="down" role="alert">
              {messageOf(error)}
            </p>
          )}
          {data && (
            <ul className="flex flex-col">
              {data.users.map((user) => (
                <UserRow key={user.id} user={user} isYou={isSignedInUser(user, session?.username)} run={run} />
              ))}
            </ul>
          )}
          {result && (
            <span className={result.ok ? "up" : "down"} role={result.ok ? "status" : "alert"}>
              {result.message}
            </span>
          )}
        </section>
        <AddUser run={run} />
        {data && (
          <section className="flex flex-col gap-2" aria-labelledby="settings-sign-up-title">
            <h3 id="settings-sign-up-title" className="panel-title">
              Sign-up
            </h3>
            <p className="dim">{signUpModeText(data.signUpMode)}</p>
          </section>
        )}
      </div>
    </div>
  );
}

type Run = (change: () => Promise<unknown>, done: string) => Promise<boolean>;

/** One User, with what an Admin can do to them. Reset and Delete each open a small form first. */
export function UserRow({ user, isYou, run }: { user: UserAccount; isYou: boolean; run: Run }) {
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
  return (
    <li className="py-2 border-b border-[var(--border)] flex flex-col gap-2" aria-label={user.username}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span>
          <span className="amber">{user.username}</span>
          {isYou && <span className="dim"> (you)</span>}
          <span className="dim"> · {userStatus(user).join(" · ")}</span>
        </span>
        <span className="flex flex-wrap gap-1">
          <button
            type="button"
            className="term-btn"
            disabled={busy}
            onClick={() => void toggleAdmin()}
          >
            {admin ? "Remove Admin" : "Make Admin"}
          </button>
          {!isYou && (
            <button
              type="button"
              className="term-btn"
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
          <button type="button" className="term-btn" disabled={busy} aria-expanded={open === "reset"} onClick={() => toggle("reset")}>
            Reset password
          </button>
          {!isYou && (
            <button type="button" className="term-btn down" disabled={busy} aria-expanded={open === "delete"} onClick={() => toggle("delete")}>
              Delete
            </button>
          )}
        </span>
      </div>
      {open === "reset" && (
        <form className="flex flex-col gap-1" onSubmit={(e) => void submitReset(e)}>
          <label className="flex flex-col gap-1">
            New temporary password for {user.username}
            <input type="text" autoComplete="off" value={typed} onChange={(e) => setTyped(e.target.value)} />
          </label>
          <span className="dim">They must change it at their next sign-in. Every session of theirs ends; their passkeys keep working.</span>
          <button type="submit" className="term-btn amber self-end" disabled={busy}>
            Set temporary password
          </button>
        </form>
      )}
      {open === "delete" && (
        <form className="flex flex-col gap-1" onSubmit={(e) => void submitDelete(e)}>
          <label className="flex flex-col gap-1">
            Type {user.username} to delete them and all their data: their Portfolios and Transactions, Memory, Audit Log,
            Broker credentials and settings. This can&apos;t be undone.
            <input type="text" autoComplete="off" value={typed} onChange={(e) => setTyped(e.target.value)} />
          </label>
          <button type="submit" className="term-btn down self-end" disabled={busy || !deleteConfirmed(typed, user)}>
            Delete {user.username}
          </button>
        </form>
      )}
      {problem && (
        <span className="down" role="alert">
          {problem}
        </span>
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
    <section className="flex flex-col gap-2" aria-labelledby="settings-add-user-title">
      <h3 id="settings-add-user-title" className="panel-title">
        Add a User
      </h3>
      <form className="flex flex-col gap-2" onSubmit={(e) => void submit(e)}>
        <label className="flex flex-col gap-1">
          Username
          <input name="new-username" autoComplete="off" value={username} onChange={(e) => setUsername(e.target.value)} />
        </label>
        <label className="flex flex-col gap-1">
          Temporary password
          <input name="temporary-password" type="text" autoComplete="off" value={password} onChange={(e) => setPassword(e.target.value)} />
        </label>
        <label className="flex items-center gap-2">
          <input type="checkbox" checked={makeAdmin} onChange={(e) => setMakeAdmin(e.target.checked)} />
          Admin: can also change the server&apos;s settings and manage Users
        </label>
        {problem && (
          <span className="down" role="alert">
            {problem}
          </span>
        )}
        <button type="submit" className="term-btn amber self-end" disabled={busy}>
          Add User
        </button>
      </form>
    </section>
  );
}
