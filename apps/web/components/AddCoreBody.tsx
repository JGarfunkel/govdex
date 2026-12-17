"use client";

import { useState } from "react";
import { useAuth } from "./AuthProvider";
import { useCanEdit } from "./JurisdictionEditContext";
import { useRefreshAfterEdit } from "./useRefreshAfterEdit";
import { govdexFetchJson } from "../lib/api";

const KIND_LABEL = {
  chief_executive: "chief executive",
  official_elected: "governing body",
} as const;

// Replaces the bare "No chief executive/governing body recorded." line for
// editors with a way to seed it from its web page URL — the title (Mayor, City
// Council…) is filled in server-side from the jurisdiction's type, and a body
// already on that URL (e.g. a Mayor's Office promoted under the wrong
// category) is adopted into the slot instead of duplicated. Renders nothing
// for visitors, who keep seeing just the blank-field notice.
export function AddCoreBody({
  jurisdictionId,
  categoryCode,
}: {
  jurisdictionId: string;
  categoryCode: "chief_executive" | "official_elected";
}) {
  const canEdit = useCanEdit();
  const { idToken } = useAuth();
  const refreshAfterEdit = useRefreshAfterEdit();
  const [url, setUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!canEdit) return null;

  async function add() {
    setBusy(true);
    setError(null);
    try {
      await govdexFetchJson(`/jurisdictions/${jurisdictionId}/core-bodies`, {
        method: "POST",
        idToken: idToken ?? undefined,
        body: JSON.stringify({ categoryCode, website: url.trim() }),
      });
      await refreshAfterEdit();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to add");
    } finally {
      setBusy(false);
    }
  }

  return (
    <span className="spider-candidate-form">
      <input
        type="url"
        value={url}
        placeholder={`${KIND_LABEL[categoryCode]} website URL`}
        onChange={(e) => setUrl(e.target.value)}
        onKeyDown={(e) => e.key === "Enter" && url.trim() && !busy && add()}
      />
      <button type="button" className="unearth-button" disabled={busy || !url.trim()} onClick={add}>
        {busy ? "Adding…" : `Add ${KIND_LABEL[categoryCode]}`}
      </button>
      {error && <span className="warning">{error}</span>}
    </span>
  );
}
