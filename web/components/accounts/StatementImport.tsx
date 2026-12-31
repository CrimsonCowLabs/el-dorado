"use client";

import { APP_LABELS } from "@crimsoncowlabs/el-dorado-settings-catalogue/help";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { apiGet } from "../../lib/api";
import type { ImageAttachment } from "../../lib/chatMessageParts";
import type { Portfolio } from "../../lib/linkedPortfolio";
import { importablePortfolios, statementImportTurn } from "../../lib/statementImport";
import { useAiChat } from "../../store/aiChat";
import { readChatImage, SUPPORTED_IMAGE_TYPES, useSendChatTurn } from "../AiChat";
import BoardError from "./BoardError";

/**
 * Importing a statement (ADR-0019, #59), above the Accounts page's AI chat: the user picks a manual
 * Portfolio and loads its statement as a screenshot, which the Vision Model reads, or as pasted text.
 * The AI proposes Pending Actions for it, an opening Transaction per holding with no trade history
 * and a SET_CASH, which the Portfolio's row lists to confirm or reject. Nothing is written first.
 */
export default function StatementImport() {
  const { data: portfolios = [] } = useQuery({ queryKey: ["portfolios"], queryFn: () => apiGet<Portfolio[]>("/api/portfolios") });
  const choices = importablePortfolios(portfolios);
  const pending = useAiChat((s) => s.pending);
  const sendTurn = useSendChatTurn();
  const [chosen, setChosen] = useState<number | null>(null);
  const [text, setText] = useState("");
  const [image, setImage] = useState<ImageAttachment | null>(null);
  const [imageError, setImageError] = useState<string | null>(null);
  const [fileKey, setFileKey] = useState(0);
  const portfolio = choices.find((p) => p.id === chosen) ?? choices[0];
  const ready = portfolio !== undefined && (text.trim() !== "" || image !== null) && !pending;

  const chooseFile = async (file: File | undefined) => {
    setImageError(null);
    if (!file) return setImage(null);
    const read = await readChatImage(file);
    setImage(read.ok ? read.image : null);
    setImageError(read.ok ? null : read.error);
  };

  const submit = () => {
    if (!ready || !portfolio) return;
    void sendTurn({ text: statementImportTurn(portfolio, text), image });
    setText("");
    setImage(null);
    setFileKey((k) => k + 1);
  };

  return (
    <details className="accounts-import" data-testid="statement-import">
      <summary>{APP_LABELS.IMPORT_A_STATEMENT}</summary>
      {choices.length === 0 ? (
        <p className="so-note">A statement goes into a manual Portfolio; a Linked Portfolio&apos;s holdings and cash come from its Broker.</p>
      ) : (
        <form
          className="accounts-import-form"
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
        >
          <label className="so-field">
            Into
            <select aria-label="Portfolio to import into" value={portfolio?.id} onChange={(e) => setChosen(Number(e.target.value))}>
              {choices.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </label>
          <label className="so-field">
            Screenshot
            <input
              key={fileKey}
              type="file"
              aria-label="Statement screenshot"
              accept={[...SUPPORTED_IMAGE_TYPES].join(",")}
              onChange={(e) => void chooseFile(e.target.files?.[0])}
            />
          </label>
          {imageError && <BoardError error={imageError} />}
          <label className="so-field">
            Or its text
            <textarea
              aria-label="Statement text"
              placeholder="Paste the statement's text"
              value={text}
              onChange={(e) => setText(e.target.value)}
            />
          </label>
          <p className="accounts-import-hint">The AI proposes each holding and the cash; confirm them in the Portfolio&apos;s Edit panel.</p>
          <button className="so-btn so-btn-primary" type="submit" disabled={!ready}>
            {APP_LABELS.IMPORT}
          </button>
        </form>
      )}
    </details>
  );
}
