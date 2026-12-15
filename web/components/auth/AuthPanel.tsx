import type { ReactNode } from "react";
import AuthScreen from "./AuthScreen";

/** The sign-in and setup pages' panel, matching CredentialsForm's; `aside` goes beside it (see AuthScreen). */
export default function AuthPanel({ title, aside, children }: { title: string; aside?: ReactNode; children: ReactNode }) {
  return (
    <AuthScreen aside={aside}>
      <div className="w-full max-w-[380px] flex flex-col bg-[var(--panel)] border border-[var(--amber-dim)] text-[12px]">
        <div className="panel-title">
          <span>{title}</span>
        </div>
        <div className="p-4 flex flex-col gap-3">{children}</div>
      </div>
    </AuthScreen>
  );
}
