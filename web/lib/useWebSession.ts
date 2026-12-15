"use client";

import { useQuery } from "@tanstack/react-query";

/** A User's role (ADR-0021): an Admin can also change the server. */
export type UserRole = "admin" | "user";

/** What /auth/session answers: whether this browser's Web Session is live and, while it is,
 * its User's username and role. */
export type WebSessionStatus = { signedIn: boolean; username?: string; role?: UserRole };

/** The signed-in User, for the user menu (#52) and for what only an Admin sees (#64). The page
 * gate already made sure there is one, and a session's User doesn't change while a page is open. */
export const webSessionQuery = {
  queryKey: ["web-session"],
  queryFn: async (): Promise<WebSessionStatus> => {
    const res = await fetch("/auth/session", { cache: "no-store" });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return (await res.json()) as WebSessionStatus;
  },
  staleTime: Infinity,
};

/** Whether `session`'s User is an Admin: undefined until it is known, and false for a session
 * that names no role, so the server's settings are never offered to someone the API would refuse. */
export function isAdminSession(session: WebSessionStatus | undefined): boolean | undefined {
  if (!session) return undefined;
  return session.role === "admin";
}

/** Whether the signed-in User is an Admin (ADR-0021, #64): undefined while that loads. */
export function useIsAdmin(): boolean | undefined {
  const { data } = useQuery(webSessionQuery);
  return isAdminSession(data);
}
