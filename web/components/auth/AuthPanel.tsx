import type { ReactNode } from "react";

/** The sign-in and setup pages' panel, matching CredentialsForm's. */
export default function AuthPanel({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="min-h-screen flex items-center justify-center bg-black">
      <div className="w-[380px] flex flex-col bg-[var(--panel)] border border-[var(--amber-dim)] text-[12px]">
        <div className="panel-title">
          <span>{title}</span>
        </div>
        <div className="p-4 flex flex-col gap-3">{children}</div>
      </div>
    </div>
  );
}
