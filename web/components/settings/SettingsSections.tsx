"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import AdvancedSettings from "./AdvancedSettings";
import ApiTokenSettings from "./ApiTokenSettings";
import BrokerPlugins from "./BrokerPlugins";
import BrokersSettings from "./BrokersSettings";

import ChatGptSignIn from "./ChatGptSignIn";
import PasskeySettings from "./PasskeySettings";
import SettingsFooter from "./SettingsFooter";
import SettingsForm from "./SettingsForm";
import { useUnsavedEdits } from "./SettingsShell";
import { PasswordSettings, SessionSettings } from "./SignInSettings";
import TestConnection from "./TestConnection";
import { apiGet, apiPut } from "../../lib/api";
import { connectionSaveWarning } from "../../lib/connectionTest";
import { useConnectionTest, type ConnectionTest } from "../../lib/useConnectionTest";
import { aiAvailabilityQuery, aiSourceNote } from "../../lib/aiAvailability";
import {
  buildSettingsUpdate,
  editDraft,
  SETTINGS_QUERY_KEY,
  type SettingsDraft,
  type SettingsResponse,
  type SettingView,
} from "../../lib/settingsForm";

type DraftForm = {
  settings: SettingView[];
  draft: SettingsDraft;
  onChange: (name: string, value: string | null | undefined) => void;
  connectionTest: ConnectionTest;
};

/**
 * A Settings page section whose Settings save together (#51), as the Settings modal's body did
 * (ADR-0010): it loads GET /api/settings, keeps unsaved edits in a draft, and saves only what
 * changed with PUT /api/settings; the server applies it on the next request, so there's nothing
 * to restart. SettingsFooter sits at the bottom of the page with Discard and Save, and confirms
 * a save until the next edit (eodgooch/OpenTerminal#244). Each section has its own draft, which
 * it reports to SettingsShell, so leaving the section with unsaved edits asks first.
 */
function DraftSection({
  children,
  alsoUnsaved = false,
}: {
  children: (form: DraftForm) => ReactNode;
  /** Unsaved edits in the section that aren't core Settings (a Broker's, #65), so leaving asks first. */
  alsoUnsaved?: boolean;
}) {
  const queryClient = useQueryClient();
  const [draft, setDraft] = useState<SettingsDraft>({});

  const { data, error, isLoading } = useQuery({
    queryKey: SETTINGS_QUERY_KEY,
    queryFn: () => apiGet<SettingsResponse>("/api/settings"),
    staleTime: 0,
  });

  const save = useMutation({
    mutationFn: async (settings: Record<string, string | null>) => {
      queryClient.setQueryData(SETTINGS_QUERY_KEY, await apiPut<SettingsResponse>("/api/settings", settings));
    },
    onSuccess: () => {
      // The TopBar's AI indicator, and whose LLM Provider answers (#69), are under ["status"].
      void queryClient.invalidateQueries({ queryKey: ["status"] });
    },
  });

  const connectionTest = useConnectionTest(data?.settings, draft);

  const update = data ? buildSettingsUpdate(data.settings, draft) : {};
  const dirty = Object.keys(update).length > 0;
  useUnsavedEdits(dirty || alsoUnsaved);
  const onChange = (name: string, value: string | null | undefined) =>
    setDraft((d) => (data ? editDraft(data.settings, d, name, value) : d));
  // A failed test warns beside Save but never disables it: the provider may only be down for now.
  const testWarning = connectionSaveWarning(connectionTest.result);

  return (
    <form
      className="flex flex-col flex-1 overflow-hidden"
      onSubmit={(e) => {
        e.preventDefault();
        if (!dirty) return;
        // Everything is saved, so the form shows what's stored again; a secret just saved shows as set.
        save.mutate(update, { onSuccess: () => setDraft({}) });
      }}
    >
      <SectionBody>
        {isLoading && <div className="dim">Loading settings…</div>}
        {error && <div className="down">Couldn&apos;t load settings: {(error as Error).message}</div>}
        {data && children({ settings: data.settings, draft, onChange, connectionTest })}
      </SectionBody>
      <SettingsFooter
        saveSucceeded={save.isSuccess}
        saveError={save.error}
        testWarning={testWarning}
        dirty={dirty}
        saving={save.isPending}
        onDiscard={() => {
          setDraft({});
          save.reset();
          connectionTest.reset();
        }}
      />
    </form>
  );
}

/** Settings › AI: the User's own LLM Provider (ADR-0021, #69): the Active Provider, its key, base
 * URL or ChatGPT sign-in, the model, Test connection, and its advanced Settings (the Fallback
 * Provider, Vision Models and the like). A line above says whose LLM Provider the AI assistant
 * uses: theirs, the server's through Shared AI, or none yet. */
export function AiSection() {
  const { data: ai } = useQuery(aiAvailabilityQuery);
  const note = aiSourceNote(ai);
  return (
    <DraftSection>
      {({ settings, draft, onChange, connectionTest }) => (
        <div className="flex flex-col gap-4">
          {note && <p className="dim">{note}</p>}
          <SettingsForm
            part="ai"
            settings={settings}
            draft={draft}
            onChange={onChange}
            connectionTest={<TestConnection test={connectionTest} />}
            providerSignIn={<ChatGptSignIn />}
          />
          <AdvancedSettings part="ai" settings={settings} draft={draft} onChange={onChange} />
        </div>
      )}
    </DraftSection>
  );
}

/** Settings › Market data: the Finnhub key. The order of Market Data Sources is on the Plugins page. */
export function MarketDataSection() {
  return (
    <DraftSection>
      {({ settings, draft, onChange }) => (
        <SettingsForm part="market-data" settings={settings} draft={draft} onChange={onChange} />
      )}
    </DraftSection>
  );
}

/** Settings › Brokers (ADR-0021, #64, #65): the User's own Trading Switch, which the footer saves,
 * and their own Broker credentials, connections and Trade Grants, each Plugin with its own Save. */
export function BrokersSection() {
  const [brokersUnsaved, setBrokersUnsaved] = useState(false);
  return (
    <DraftSection alsoUnsaved={brokersUnsaved}>
      {({ settings, draft, onChange }) => (
        <div className="flex flex-col gap-3">
          <BrokersSettings settings={settings} draft={draft} onChange={onChange} />
          <BrokerPlugins onUnsavedChange={setBrokersUnsaved} />
        </div>
      )}
    </DraftSection>
  );
}

/** Settings › Advanced (ADR-0010's second tier): the server's, less the Trading Switch (#64) and the
 * User's own LLM Provider's (#69); Shared AI is here. */
export function AdvancedSection() {
  return (
    <DraftSection>
      {({ settings, draft, onChange }) => <AdvancedSettings settings={settings} draft={draft} onChange={onChange} />}
    </DraftSection>
  );
}

/** Settings › Profile: the passkeys, the password, the other sessions and the API Tokens (#18, #19, #68). Each acts
 * straight away, so it has no draft and no footer. */
export function ProfileSection() {
  return (
    <SectionBody>
      <div className="[&>section:first-child]:mt-0">
        <PasskeySettings />
        <PasswordSettings />
        <SessionSettings />
        <ApiTokenSettings />
      </div>
    </SectionBody>
  );
}

/** A section's scrolling body, its content kept to a readable width. */
function SectionBody({ children }: { children: ReactNode }) {
  return (
    <div className="p-3 overflow-auto flex-1">
      <div className="max-w-[560px]">{children}</div>
    </div>
  );
}
