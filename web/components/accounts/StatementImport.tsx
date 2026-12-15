"use client";

import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { apiGet } from "../../lib/api";
import type { ImageAttachment } from "../../lib/chatMessageParts";
import type { Portfolio } from "../../lib/linkedPortfolio";
import { importablePortfolios, statementImportTurn } from "../../lib/statementImport";
import { useAiChat } from "../../store/aiChat";
import { readChatImage, SUPPORTED_IMAGE_TYPES, useSendChatTurn } from "../AiChat";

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
    <details className="border-b border-[var(--border)] px-2 py-1 shrink-0" data-testid="statement-import">
      <summary className="cursor-pointer amber">IMPORT A STATEMENT</summary>
      {choices.length === 0 ? (
        <p className="dim">A statement goes into a manual Portfolio; a Linked Portfolio&apos;s holdings and cash come from its Broker.</p>
      ) : (
        <form
          className="flex flex-col gap-1 mt-1"
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
        >
          <label className="flex gap-1 items-center">
            <span className="dim">Into</span>
            <select aria-label="Portfolio to import into" value={portfolio?.id} onChange={(e) => setChosen(Number(e.target.value))}>
              {choices.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </label>
          <label className="flex gap-1 items-center">
            <span className="dim">Screenshot</span>
            <input
              key={fileKey}
              type="file"
              aria-label="Statement screenshot"
              accept={[...SUPPORTED_IMAGE_TYPES].join(",")}
              onChange={(e) => void chooseFile(e.target.files?.[0])}
            />
          </label>
          {imageError && <span className="down text-xs">{imageError}</span>}
          <textarea
            aria-label="Statement text"
            className="h-16"
            placeholder="…or paste the statement's text"
            value={text}
            onChange={(e) => setText(e.target.value)}
          />
          <div className="flex gap-2 items-center">
            <button className="term-btn" type="submit" disabled={!ready}>
              IMPORT
            </button>
            <span className="dim text-xs">The AI proposes each holding and the cash; confirm them on the Portfolio&apos;s row.</span>
          </div>
        </form>
      )}
    </details>
  );
}
