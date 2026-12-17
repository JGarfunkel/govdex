"use client";

import { useState } from "react";
import { useAuth } from "./AuthProvider";
import { useCanEdit } from "./JurisdictionEditContext";
import { useRefreshAfterEdit } from "./useRefreshAfterEdit";
import { govdexFetchJson } from "../lib/api";

// Editor-only undo for a body that was promoted by mistake. Deletes the body
// and sends the spider find it came from back to the triage queue.
export function RemoveBody({ bodyId, name }: { bodyId: string; name: string }) {
  const canEdit = useCanEdit();
  const { idToken } = useAuth();
  const refreshAfterEdit = useRefreshAfterEdit();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!canEdit) return null;

  async function remove() {
    if (!window.confirm(`Remove "${name}"? Its members, texts and channels are deleted, and the spider find returns to the candidate queue.`)) return;
    setBusy(true);
    setError(null);
    try {
      await govdexFetchJson(`/bodies/${bodyId}`, { method: "DELETE", idToken: idToken ?? undefined });
      await refreshAfterEdit();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to remove");
      setBusy(false);
    }
  }

  return (
    <span>
      <button type="button" className="unearth-button" disabled={busy} onClick={remove} title="Undo: remove this body and restore its candidate">
        {busy ? "Removing…" : "Remove"}
      </button>
      {error && <span className="warning"> {error}</span>}
    </span>
  );
}
