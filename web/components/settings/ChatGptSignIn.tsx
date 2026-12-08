"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import ChatGptSignInView from "./ChatGptSignInView";
import { apiDeleteJson, apiGet, apiPost } from "../../lib/api";
import { copyText, type CopyResult } from "../../lib/copyText";
import {
  DEVICE_CODE_PATH,
  isWaitingForApproval,
  PROVIDER_SIGN_IN_PATH,
  PROVIDER_SIGN_IN_QUERY_KEY,
  secondsLeft,
  SIGN_IN_POLL_MS,
  type ProviderSignInResponse,
} from "../../lib/providerSignIn";

/**
 * Sign in with ChatGPT for the OpenAI Codex LLM Provider (ADR-0014, #237), shown in Settings
 * where other providers have a key. The sign-in takes effect at once, with no Save: the server
 * runs the device-code flow and stores the result, and this panel asks it every couple of
 * seconds while a code is pending, so it changes to "Signed in as …" by itself.
 */
export default function ChatGptSignIn() {
  const queryClient = useQueryClient();
  const [copyResult, setCopyResult] = useState<CopyResult | null>(null);
  const [signedOut, setSignedOut] = useState(false);
  const [now, setNow] = useState(() => Date.now());

  const status = useQuery({
    queryKey: PROVIDER_SIGN_IN_QUERY_KEY,
    queryFn: () => apiGet<ProviderSignInResponse>(PROVIDER_SIGN_IN_PATH),
    staleTime: 0,
    refetchInterval: (query) => (isWaitingForApproval(query.state.data) ? SIGN_IN_POLL_MS : false),
  });
  const data = status.data;

  const onAnswer = (answer: ProviderSignInResponse) => queryClient.setQueryData(PROVIDER_SIGN_IN_QUERY_KEY, answer);
  const start = useMutation({
    mutationFn: () => apiPost<ProviderSignInResponse>(DEVICE_CODE_PATH, {}),
    onSuccess: (answer) => {
      setCopyResult(null);
      setSignedOut(false);
      onAnswer(answer);
    },
  });
  const cancel = useMutation({ mutationFn: () => apiDeleteJson<ProviderSignInResponse>(DEVICE_CODE_PATH), onSuccess: onAnswer });
  const signOut = useMutation({
    mutationFn: () => apiDeleteJson<ProviderSignInResponse>(PROVIDER_SIGN_IN_PATH),
    onSuccess: (answer) => {
      setSignedOut(true);
      onAnswer(answer);
    },
  });

  // The countdown runs from when the latest answer arrived (status.dataUpdatedAt), ticking each
  // second while a code is pending.
  const waiting = isWaitingForApproval(data);
  useEffect(() => {
    if (!waiting) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [waiting]);

  // The TopBar's AI indicator comes from /api/status, which changes with the sign-in.
  const signInState = data?.signIn.state;
  const lastState = useRef(signInState);
  useEffect(() => {
    if (lastState.current !== undefined && lastState.current !== signInState) {
      queryClient.invalidateQueries({ queryKey: ["status"] });
    }
    lastState.current = signInState;
  }, [signInState, queryClient]);

  const left =
    data?.deviceCode.state === "pending"
      ? secondsLeft(data.deviceCode.expiresInSeconds, Math.max(0, now - status.dataUpdatedAt))
      : 0;
  const actionError = [start.error, cancel.error, signOut.error].find(Boolean) as Error | undefined;

  return (
    <ChatGptSignInView
      data={data}
      loadError={status.error ? (status.error as Error).message : null}
      secondsLeft={left}
      busy={start.isPending || cancel.isPending || signOut.isPending}
      actionError={actionError?.message ?? null}
      copyResult={copyResult}
      signedOut={signedOut}
      onSignIn={() => start.mutate()}
      onCancel={() => cancel.mutate()}
      onSignOut={() => signOut.mutate()}
      onCopy={(code) => {
        // Cleared first so a second failed click selects the code again.
        setCopyResult(null);
        void copyText(code).then(setCopyResult);
      }}
    />
  );
}
