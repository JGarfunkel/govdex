"use client";

import { useCallback, useEffect, useState } from "react";
import { useRefreshAfterEdit } from "./useRefreshAfterEdit";
import { useAuth } from "./AuthProvider";
import { useCanEdit } from "./JurisdictionEditContext";
import { govdexFetchJson } from "../lib/api";
import { UNEARTH_DONE_EVENT } from "./BodyUnearth";

interface MemberProposal {
  id: string;
  route: "seat" | "membership";
  full_name: string;
  title: string | null;
  term_text: string | null;
  appointed_by_text: string | null;
  email: string | null;
  evidence_text: string;
  confidence: string | number;
  warnings: string[];
  diff_hint: "new" | "unchanged" | null;
  source_url: string;
}

const norm = (s: string | null | undefined) => (s ?? "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

// People the extractor found on this body's page, awaiting a scribe's
// accept/reject. Advisory/appointed boards promote straight to a membership;
// elected/executive bodies need a seat picked (the body's existing seats).
// Scribe-only; reloads when an Unearth on this page finishes.
export function BodyMemberProposals({ bodyId, seats }: { bodyId: string; seats: { id: string; title: string }[] }) {
  const refreshAfterEdit = useRefreshAfterEdit();
  const { idToken } = useAuth();
  const canEdit = useCanEdit();
  const [proposals, setProposals] = useState<MemberProposal[] | null>(null);
  const [seatChoice, setSeatChoice] = useState<Record<string, string>>({});
  const [busyId, setBusyId] = useState<string | null>(null);
  const [bulk, setBulk] = useState<{ done: number; total: number } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const reload = useCallback(() => {
    if (!canEdit) return;
    govdexFetchJson<{ proposals: MemberProposal[] }>(`/bodies/${bodyId}/member-proposals`, { idToken: idToken ?? undefined })
      .then((d) => setProposals(d.proposals))
      .catch((err) => setError(err instanceof Error ? err.message : "Failed to load proposed members"));
  }, [canEdit, idToken, bodyId]);

  useEffect(reload, [reload]);
  useEffect(() => {
    window.addEventListener(UNEARTH_DONE_EVENT, reload);
    return () => window.removeEventListener(UNEARTH_DONE_EVENT, reload);
  }, [reload]);

  if (!canEdit || !proposals || proposals.length === 0) return null;

  function defaultSeat(p: MemberProposal): string {
    return seatChoice[p.id] ?? seats.find((s) => norm(s.title) === norm(p.title))?.id ?? seats[0]?.id ?? "";
  }

  async function promote(p: MemberProposal) {
    setBusyId(p.id);
    setError(null);
    try {
      await govdexFetchJson(`/member-proposals/${p.id}/promote`, {
        method: "POST",
        idToken: idToken ?? undefined,
        body: JSON.stringify(p.route === "seat" ? { seatId: defaultSeat(p) } : {}),
      });
      setProposals((cur) => cur?.filter((x) => x.id !== p.id) ?? null);
      void refreshAfterEdit();
    } catch (err) {
      setError(`${p.full_name}: ${err instanceof Error ? err.message : "failed to promote"}`);
    } finally {
      setBusyId(null);
    }
  }

  // Everything that needs no decision: advisory-board memberships that are not already on file.
  // Seat assignments (a seat must be picked) and "already on file" rows are left for one-by-one review.
  const bulkable = proposals.filter((p) => p.route === "membership" && p.diff_hint !== "unchanged");

  async function promoteAll() {
    if (!window.confirm(`Add ${bulkable.length} proposed member${bulkable.length === 1 ? "" : "s"} to this body?`)) return;
    setError(null);
    const failed: string[] = [];
    for (const [i, p] of bulkable.entries()) {
      setBulk({ done: i, total: bulkable.length });
      try {
        await govdexFetchJson(`/member-proposals/${p.id}/promote`, { method: "POST", idToken: idToken ?? undefined, body: "{}" });
        setProposals((cur) => cur?.filter((x) => x.id !== p.id) ?? null);
      } catch (err) {
        failed.push(`${p.full_name}: ${err instanceof Error ? err.message : "failed to promote"}`);
      }
    }
    setBulk(null);
    if (failed.length) setError(`${failed.length} of ${bulkable.length} not added — ${failed.join("; ")}`);
    void refreshAfterEdit();
  }

  async function reject(p: MemberProposal) {
    setBusyId(p.id);
    setError(null);
    try {
      await govdexFetchJson(`/member-proposals/${p.id}/reject`, { method: "POST", idToken: idToken ?? undefined, body: "{}" });
      setProposals((cur) => cur?.filter((x) => x.id !== p.id) ?? null);
    } catch (err) {
      setError(`${p.full_name}: ${err instanceof Error ? err.message : "failed to dismiss"}`);
    } finally {
      setBusyId(null);
    }
  }

  return (
    <section className="spider-candidates">
      <h2 style={{ fontSize: "1em" }}>Proposed members — pending review</h2>
      {error && <p className="warning">{error}</p>}
      {bulkable.length > 1 && (
        <p>
          <button type="button" className="unearth-button" disabled={bulk !== null || busyId !== null} onClick={promoteAll}>
            {bulk ? `Adding ${bulk.done + 1} of ${bulk.total}…` : `Promote all (${bulkable.length})`}
          </button>
          {bulkable.length < proposals.length && (
            <span className="entity-meta"> Seat assignments and members already on file are not included.</span>
          )}
        </p>
      )}
      <ul>
        {proposals.map((p) => {
          const onFile = p.diff_hint === "unchanged";
          const needsSeat = p.route === "seat";
          return (
            <li key={p.id}>
              <span className="spider-candidate-info">
                <strong>{p.full_name}</strong>
                {p.title && ` — ${p.title}`}
                <span className="entity-meta">
                  {" "}
                  {onFile ? "· already on file" : "· new"}
                  {p.appointed_by_text && ` · appointed by ${p.appointed_by_text}`}
                  {p.term_text && ` · ${p.term_text}`}
                  {` · confidence ${Number(p.confidence).toFixed(2)}`}
                  {p.warnings.length > 0 && ` · ${p.warnings.join("; ")}`}
                </span>
                <blockquote className="entity-meta" style={{ margin: "2px 0" }}>
                  “{p.evidence_text}” — <a href={p.source_url} target="_blank" rel="noopener noreferrer">source</a>
                </blockquote>
              </span>
              {needsSeat && !onFile && (
                <span className="spider-candidate-form">
                  {seats.length === 0 ? (
                    <span className="entity-meta">add a seat to this body first</span>
                  ) : (
                    <select value={defaultSeat(p)} onChange={(e) => setSeatChoice((cur) => ({ ...cur, [p.id]: e.target.value }))}>
                      {seats.map((s) => (
                        <option key={s.id} value={s.id}>{s.title}</option>
                      ))}
                    </select>
                  )}
                </span>
              )}
              {!onFile && (
                <button type="button" className="unearth-button" disabled={busyId === p.id || (needsSeat && seats.length === 0)} onClick={() => promote(p)}>
                  {busyId === p.id ? "…" : needsSeat ? "Assign to seat" : "Add as member"}
                </button>
              )}{" "}
              <button type="button" className="unearth-button reject-button" disabled={busyId === p.id} onClick={() => reject(p)}>
                {onFile ? "Dismiss" : "Reject"}
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
