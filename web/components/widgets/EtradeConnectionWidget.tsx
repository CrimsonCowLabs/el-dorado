"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { apiGet, apiPost } from "../../lib/api";
import {
  etradeConnectionClass,
  etradeConnectionLabel,
  resolveEtradeConnectionState,
  type EtradeStatusResponse,
} from "../../lib/etradeConnection";

const STATUS_PATH = "/api/brokerage/etrade/status";

export default function EtradeConnectionWidget() {
  const qc = useQueryClient();
  const [verifier, setVerifier] = useState("");
  const [actionError, setActionError] = useState<string | null>(null);
  // Opened synchronously inside the click handler, before the POST /connect round
  // trip -- a window.open() called later, inside onSuccess, falls outside the
  // browser's synchronous user-activation window and gets silently popup-blocked
  // (Safari in particular). Redirect this already-open tab once the authorize URL
  // comes back instead of opening a fresh one then.
  const authorizePopupRef = useRef<Window | null>(null);

  const {
    data: status,
    isLoading,
    isError,
  } = useQuery({
    queryKey: ["etrade-status"],
    queryFn: () => apiGet<EtradeStatusResponse>(STATUS_PATH),
  });

  const invalidateStatus = () => qc.invalidateQueries({ queryKey: ["etrade-status"] });

  const connectMutation = useMutation({
    mutationFn: () => apiPost<{ authorizeUrl: string }>("/api/brokerage/etrade/connect", {}),
    onSuccess: (data) => {
      setActionError(null);
      const popup = authorizePopupRef.current;
      if (popup && !popup.closed) {
        popup.location.href = data.authorizeUrl;
      } else {
        window.open(data.authorizeUrl, "_blank");
      }
      invalidateStatus();
    },
    onError: (err: Error) => {
      authorizePopupRef.current?.close();
      setActionError(err.message);
    },
  });

  const startConnect = () => {
    authorizePopupRef.current = window.open("", "_blank");
    connectMutation.mutate();
  };

  const callbackMutation = useMutation({
    mutationFn: (code: string) => apiPost<{ connected: boolean; accountIdKey: string }>("/api/brokerage/etrade/callback", { verifier: code }),
    onSuccess: () => {
      setActionError(null);
      setVerifier("");
      invalidateStatus();
    },
    onError: (err: Error) => setActionError(err.message),
  });

  const disconnectMutation = useMutation({
    mutationFn: () => apiPost<{ connected: boolean }>("/api/brokerage/etrade/disconnect", {}),
    onSuccess: () => {
      setActionError(null);
      invalidateStatus();
    },
    onError: (err: Error) => setActionError(err.message),
  });

  if (isLoading) return <div className="dim p-2 text-[12px]">Loading…</div>;
  if (isError || !status) return <div className="p-2 text-[12px] down">Failed to load E*TRADE status.</div>;

  const view = resolveEtradeConnectionState(status);

  return (
    <div className="p-2 text-[12px] flex flex-col gap-2">
      <div className="flex items-center gap-2">
        <span className="dim">Status:</span>
        <span className={etradeConnectionClass(view)}>{etradeConnectionLabel(view)}</span>
      </div>

      {actionError && <div className="down">{actionError}</div>}

      {view.kind === "not_configured" && (
        <div className="dim">
          E*TRADE isn&apos;t configured on the server. Set ETRADE_CONSUMER_KEY and ETRADE_CONSUMER_SECRET to enable connecting.
        </div>
      )}

      {view.kind === "not_connected" && (
        <button
          className="border border-[var(--amber-dim)] px-2 py-1 self-start"
          disabled={connectMutation.isPending}
          onClick={startConnect}
        >
          {connectMutation.isPending ? "Starting…" : "Connect E*TRADE"}
        </button>
      )}

      {view.kind === "expired" && (
        <div className="flex flex-col gap-2">
          <div className="dim">
            E*TRADE access tokens expire every day at midnight ET, regardless of use — reconnect to continue.
          </div>
          <button
            className="border border-[var(--amber-dim)] px-2 py-1 self-start"
            disabled={connectMutation.isPending}
            onClick={startConnect}
          >
            {connectMutation.isPending ? "Starting…" : "Reconnect E*TRADE"}
          </button>
        </div>
      )}

      {view.kind === "pending" && (
        <div className="flex flex-col gap-2">
          <div className="dim">
            A new tab opened E*TRADE&apos;s authorization page. Paste the verification code it shows you below.
          </div>
          <div className="flex gap-2">
            <input
              value={verifier}
              onChange={(e) => setVerifier(e.target.value)}
              placeholder="Verification code"
              className="border border-[var(--amber-dim)] bg-transparent px-1 py-1 text-[var(--text)] flex-1"
            />
            <button
              className="border border-[var(--amber-dim)] px-2 py-1"
              disabled={callbackMutation.isPending || verifier.trim().length === 0}
              onClick={() => callbackMutation.mutate(verifier.trim())}
            >
              {callbackMutation.isPending ? "Submitting…" : "Submit"}
            </button>
          </div>
          <button
            className="dim self-start underline"
            disabled={connectMutation.isPending}
            onClick={startConnect}
          >
            Lost the tab? Reopen the authorization page
          </button>
        </div>
      )}

      {view.kind === "connected" && (
        <div className="flex flex-col gap-2">
          <div>
            <span className="dim">Linked account: </span>
            <span className="font-bold">{view.accountIdKey}</span>
          </div>
          <button
            className="border border-[var(--down)] text-[var(--down)] px-2 py-1 self-start"
            disabled={disconnectMutation.isPending}
            onClick={() => disconnectMutation.mutate()}
          >
            {disconnectMutation.isPending ? "Disconnecting…" : "Disconnect"}
          </button>
        </div>
      )}
    </div>
  );
}
