"use client";

import { useCallback, useEffect, useState } from "react";
import { useRefreshAfterEdit } from "./useRefreshAfterEdit";
import { useAuth } from "./AuthProvider";
import { useCanEdit } from "./JurisdictionEditContext";
import { govdexFetchJson } from "../lib/api";
import { UNEARTH_DONE_EVENT } from "./BodyUnearth";

interface TextProposal {
  id: string;
  body_id: string;
  target_body_id: string;
  target_body_name: string;
  kind_label: string;
  text: string;
  scope: string;
  confidence: string | number;
  warnings: string[];
  source_url: string;
}

// Body text (mission, …) the extractor proposed from this body's web page,
// awaiting a scribe's accept/reject. Accepting writes body_texts (the prior
// current text is superseded, not deleted). Scribe-only; reloads whenever an
// Unearth on this page finishes.
export function BodyTextProposals({ bodyId }: { bodyId: string }) {
  const refreshAfterEdit = useRefreshAfterEdit();
  const { idToken } = useAuth();
  const canEdit = useCanEdit();
  const [proposals, setProposals] = useState<TextProposal[] | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [bulk, setBulk] = useState<{ done: number; total: number } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const reload = useCallback(() => {
    if (!canEdit) return;
    govdexFetchJson<{ proposals: TextProposal[] }>(`/bodies/${bodyId}/text-proposals`, { idToken: idToken ?? undefined })
      .then((d) => setProposals(d.proposals))
      .catch((err) => setError(err instanceof Error ? err.message : "Failed to load proposed text"));
  }, [canEdit, idToken, bodyId]);

  useEffect(reload, [reload]);
  useEffect(() => {
    window.addEventListener(UNEARTH_DONE_EVENT, reload);
    return () => window.removeEventListener(UNEARTH_DONE_EVENT, reload);
  }, [reload]);

  if (!canEdit || !proposals || proposals.length === 0) return null;

  async function act(p: TextProposal, action: "promote" | "reject") {
    setBusyId(p.id);
    setError(null);
    try {
      await govdexFetchJson(`/text-proposals/${p.id}/${action}`, { method: "POST", idToken: idToken ?? undefined, body: "{}" });
      setProposals((cur) => cur?.filter((x) => x.id !== p.id) ?? null);
      if (action === "promote") void refreshAfterEdit();
    } catch (err) {
      setError(err instanceof Error ? err.message : `Failed to ${action}`);
    } finally {
      setBusyId(null);
    }
  }

  // Text redirected to a different body ("will be saved to …") is left for one-by-one review.
  const bulkable = proposals.filter((p) => p.target_body_id === p.body_id);

  async function promoteAll() {
    if (!window.confirm(`Promote ${bulkable.length} proposed text${bulkable.length === 1 ? "" : "s"}? Any current text of the same kind is superseded.`)) return;
    setError(null);
    const failed: string[] = [];
    for (const [i, p] of bulkable.entries()) {
      setBulk({ done: i, total: bulkable.length });
      try {
        await govdexFetchJson(`/text-proposals/${p.id}/promote`, { method: "POST", idToken: idToken ?? undefined, body: "{}" });
        setProposals((cur) => cur?.filter((x) => x.id !== p.id) ?? null);
      } catch (err) {
        failed.push(`${p.kind_label}: ${err instanceof Error ? err.message : "failed to promote"}`);
      }
    }
    setBulk(null);
    if (failed.length) setError(`${failed.length} of ${bulkable.length} not promoted — ${failed.join("; ")}`);
    void refreshAfterEdit();
  }

  return (
    <section className="spider-candidates">
      <h2 style={{ fontSize: "1em" }}>Proposed text — pending review</h2>
      {error && <p className="warning">{error}</p>}
      {bulkable.length > 1 && (
        <p>
          <button type="button" className="unearth-button" disabled={bulk !== null || busyId !== null} onClick={promoteAll}>
            {bulk ? `Promoting ${bulk.done + 1} of ${bulk.total}…` : `Promote all (${bulkable.length})`}
          </button>
          {bulkable.length < proposals.length && <span className="entity-meta"> Text bound for a different body is not included.</span>}
        </p>
      )}
      <ul>
        {proposals.map((p) => (
          <li key={p.id}>
            <span className="spider-candidate-info">
              <strong>{p.kind_label}</strong>{" "}
              <span className="entity-meta">
                from <a href={p.source_url} target="_blank" rel="noopener noreferrer">{p.source_url}</a> · confidence {Number(p.confidence).toFixed(2)}
                {p.target_body_id !== p.body_id && ` · will be saved to ${p.target_body_name}`}
                {p.warnings.length > 0 && ` · ${p.warnings.join("; ")}`}
              </span>
              <blockquote style={{ margin: "4px 0" }}>{p.text}</blockquote>
            </span>
            <button type="button" className="unearth-button" disabled={busyId === p.id} onClick={() => act(p, "promote")}>
              {busyId === p.id ? "…" : "Promote"}
            </button>{" "}
            <button type="button" className="unearth-button reject-button" disabled={busyId === p.id} onClick={() => act(p, "reject")}>
              Reject
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
