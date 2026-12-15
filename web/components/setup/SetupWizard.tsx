"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import SetupWizardView from "./SetupWizardView";
import ChatGptSignIn from "../settings/ChatGptSignIn";
import TestConnection from "../settings/TestConnection";
import { apiGet, apiPut } from "../../lib/api";
import { connectionSaveWarning } from "../../lib/connectionTest";
import { PLUGIN_SETTINGS_QUERY_KEY, PLUGINS_PATH, type PluginsResponse } from "../../lib/pluginSettings";
import {
  nextStep,
  previousStep,
  SETUP_MARKER,
  shouldShowSetupWizard,
  skipAiDraft,
  type WizardStep,
} from "../../lib/setupWizard";
import {
  buildSettingsUpdate,
  chosenProvider,
  editDraft,
  SETTINGS_QUERY_KEY,
  type SettingsDraft,
  type SettingsResponse,
  type SettingsUpdate,
} from "../../lib/settingsForm";
import { useConnectionTest } from "../../lib/useConnectionTest";
import { useMarker } from "../../lib/useMarker";
import { useIsAdmin } from "../../lib/useWebSession";

type Props = {
  /** Starts the Tour from the wizard's last page, after setup is marked done (Terminal
   * passes it). While it's absent, "Take the tour" is disabled. */
  onTakeTour?: () => void;
};

/**
 * The first-run Setup Wizard (ADR-0010, eodgooch/OpenTerminal#174): a full-screen overlay on top of the
 * workspace, shown while the server's setup.completedAt marker is absent. That covers a
 * fresh DATA_DIR and an existing install upgrading to this version, once. Finishing it, or
 * skipping it at any step (Skip setup or Esc), sets the marker, so it doesn't come back
 * after a reload or in another browser. Every User sets up their own LLM Provider (ADR-0021, #69);
 * a User who isn't an Admin skips the Finnhub step, which sets up the server (#64).
 */
export default function SetupWizard({ onTakeTour }: Props) {
  const setup = useMarker(SETUP_MARKER);
  // Whether the User is an Admin decides its steps (#64), so it waits for that too.
  const admin = useIsAdmin();
  if (!shouldShowSetupWizard(setup.completedAt) || admin === undefined) return null;
  return <SetupWizardDialog admin={admin} onDone={setup.complete} onTakeTour={onTakeTour} />;
}

const FOCUSABLE = "input:not([disabled]), select:not([disabled]), button:not([disabled])";

/**
 * The wizard's state: the step, one draft of unsaved edits (the same SettingsDraft and
 * rules as the Settings page), and the saves. Each Next saves what that step changed with
 * PUT /api/settings, so values entered before a later skip are kept; Skip setup drops only
 * the current step's unsaved edits. "Skip AI for now" saves nothing about AI.
 */
function SetupWizardDialog({ admin, onDone, onTakeTour }: { admin: boolean; onDone: () => void; onTakeTour?: () => void }) {
  const queryClient = useQueryClient();
  const [step, setStep] = useState<WizardStep>("welcome");
  const [draft, setDraft] = useState<SettingsDraft>({});
  const [aiSkipped, setAiSkipped] = useState(false);
  const dialogRef = useRef<HTMLDivElement>(null);

  const { data, error } = useQuery({
    queryKey: SETTINGS_QUERY_KEY,
    queryFn: () => apiGet<SettingsResponse>("/api/settings"),
    staleTime: 0,
  });
  const settings = data?.settings;
  // The installed Plugins, for the last step's line about the Plugins command (eodgooch/OpenTerminal#255). Until they
  // load, or if they can't, that line isn't shown.
  const { data: plugins } = useQuery({
    queryKey: PLUGIN_SETTINGS_QUERY_KEY,
    queryFn: () => apiGet<PluginsResponse>(PLUGINS_PATH),
  });
  const provider = settings ? chosenProvider(settings, draft) : "anthropic";

  const save = useMutation({
    mutationFn: (update: SettingsUpdate) => apiPut<SettingsResponse>("/api/settings", update),
    onSuccess: (saved) => {
      queryClient.setQueryData(SETTINGS_QUERY_KEY, saved);
      // The TopBar's AI indicator comes from /api/status.
      queryClient.invalidateQueries({ queryKey: ["status"] });
      setDraft({});
    },
  });

  const connectionTest = useConnectionTest(settings, draft);

  // Esc skips setup from any step, as Skip setup does.
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === "Escape") onDone();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onDone]);

  // Each step starts with focus on its first field, or on its main button.
  const loaded = settings !== undefined;
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    const field = dialog.querySelector<HTMLElement>("input:not([disabled]), select:not([disabled])");
    (field ?? dialog.querySelector<HTMLElement>("[data-wizard-primary]"))?.focus();
  }, [step, loaded]);

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    // Enter moves on from a select too, which browsers don't submit a form from.
    if (e.key === "Enter" && e.target instanceof HTMLSelectElement) {
      e.preventDefault();
      e.target.form?.requestSubmit();
      return;
    }
    // Tab and Shift+Tab stay inside the wizard rather than reaching the workspace behind it.
    if (e.key !== "Tab" || !dialogRef.current) return;
    const focusable = [...dialogRef.current.querySelectorAll<HTMLElement>(FOCUSABLE)];
    if (focusable.length === 0) return;
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    const outside = !dialogRef.current.contains(document.activeElement);
    if (e.shiftKey && (outside || document.activeElement === first)) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && (outside || document.activeElement === last)) {
      e.preventDefault();
      first.focus();
    }
  };

  const goTo = (next: WizardStep, skippingAi = aiSkipped) => {
    setAiSkipped(skippingAi);
    save.reset();
    connectionTest.reset();
    setStep(next);
  };

  const onNext = () => {
    if (step === "done") return onDone();
    // Choosing a provider (rather than Skip AI for now) brings the connection step back.
    const path = { provider, aiSkipped: step === "provider" ? false : aiSkipped, admin };
    const advance = () => goTo(nextStep(step, path), path.aiSkipped);
    const update = settings ? buildSettingsUpdate(settings, draft) : {};
    if (Object.keys(update).length === 0) return advance();
    save.mutate(update, { onSuccess: advance });
  };

  return (
    <SetupWizardView
      step={step}
      settings={settings}
      loadError={error ? (error as Error).message : null}
      draft={draft}
      onChange={(name, value) => setDraft((d) => (settings ? editDraft(settings, d, name, value) : d))}
      provider={provider}
      aiSkipped={aiSkipped}
      admin={admin}
      plugins={plugins?.plugins}
      connectionTest={<TestConnection test={connectionTest} />}
      providerSignIn={<ChatGptSignIn />}
      saving={save.isPending}
      saveError={save.error ? (save.error as Error).message : null}
      testWarning={connectionSaveWarning(connectionTest.result)}
      onNext={onNext}
      onBack={() => goTo(previousStep(step, { provider, aiSkipped, admin }))}
      onSkip={onDone}
      onSkipAi={() => {
        setDraft(skipAiDraft);
        goTo("finnhub", true);
      }}
      onTakeTour={
        onTakeTour &&
        (() => {
          onDone();
          onTakeTour();
        })
      }
      dialogRef={dialogRef}
      onKeyDown={onKeyDown}
    />
  );
}
