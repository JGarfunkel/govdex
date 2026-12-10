"use client";

import { useEffect, useState } from "react";
import { useAuth } from "../../components/AuthProvider";
import { govdexFetchJson } from "../../lib/api";

interface QueueResponse {
  profile: { email: string; display_name: string | null; global_role: string; is_admin: boolean };
  jurisdictions: { jurisdiction_id: string; name: string; concept: string; grant_reason: string }[];
  assignments: { jurisdiction_id: string; name: string; concept: string; scope: string }[];
  needsAttention: { body_id: string; body_name: string; jurisdiction_id: string; jurisdiction_name: string; body_unverified: boolean; has_unknown_channel: boolean }[];
}

type AttentionBody = QueueResponse["needsAttention"][number];

// The API returns rows ordered by jurisdiction name, so a Map keeps that order.
function groupByJurisdiction(rows: AttentionBody[], names: Map<string, string>) {
  const groups = new Map<string, { jurisdiction_id: string; name: string; bodies: AttentionBody[] }>();
  for (const b of rows) {
    let g = groups.get(b.jurisdiction_id);
    if (!g) {
      g = { jurisdiction_id: b.jurisdiction_id, name: b.jurisdiction_name ?? names.get(b.jurisdiction_id) ?? b.jurisdiction_id, bodies: [] };
      groups.set(b.jurisdiction_id, g);
    }
    g.bodies.push(b);
  }
  return [...groups.values()];
}

export default function UserPage() {
  const { user, idToken, loading } = useAuth();
  const [data, setData] = useState<QueueResponse | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!idToken) return;
    govdexFetchJson<QueueResponse>("/user/queue", { idToken }).then(setData).catch((e) => setError(e.message));
  }, [idToken]);

  if (loading) return <main><p>Loading…</p></main>;
  if (!user) return <main><p>Please <a href="/login">sign in</a> first.</p></main>;
  if (error) return <main><p className="warning">{error}</p></main>;
  if (!data) return <main><p>Loading queue…</p></main>;

  return (
    <main>
      <h1>{data.profile.display_name || data.profile.email}</h1>
      <dl>
        <dt>Email</dt>
        <dd>{data.profile.email}</dd>
        <dt>Role</dt>
        <dd>
          {data.profile.global_role}
          {data.profile.is_admin && " (administrator)"}
        </dd>
      </dl>
      <p>
        <a href="/user/revisions">Revisions to accept</a> &middot;{" "}
        <a href="/user/candidates">Spider candidates</a>
      </p>

      <h2>Your assigned jurisdictions</h2>
      {(data.assignments ?? []).length === 0 && <p>None assigned.</p>}
      <ul>
        {(data.assignments ?? []).map((j) => (
          <li key={j.jurisdiction_id}>
            <a href={`/user/jurisdictions/${j.jurisdiction_id}`}>{j.name}</a> ({j.concept}, {j.scope})
          </li>
        ))}
      </ul>

      <h2>Needs attention</h2>
      {(data.needsAttention ?? []).length === 0 && <p>Nothing needs attention.</p>}
      <ul>
        {groupByJurisdiction(
          data.needsAttention ?? [],
          new Map(data.jurisdictions.map((j) => [j.jurisdiction_id, j.name])),
        )
          // Suppress jurisdictions whose only issue is a single unverified body.
          .filter((g) => !(g.bodies.length === 1 && g.bodies[0].body_unverified && !g.bodies[0].has_unknown_channel))
          .map((g) => {
          const unverified = g.bodies.filter((b) => b.body_unverified).length;
          const unknown = g.bodies.filter((b) => b.has_unknown_channel).length;
          const summary = [
            unverified > 0 && `${unverified} unverified ${unverified === 1 ? "body" : "bodies"}`,
            unknown > 0 && `${unknown} with unknown channel status`,
          ].filter(Boolean).join(", ");
          return (
            <li key={g.jurisdiction_id}>
              <details>
                <summary>
                  <a href={`/user/jurisdictions/${g.jurisdiction_id}`}>{g.name}</a> — {summary}
                </summary>
                <ul>
                  {g.bodies.map((b) => (
                    <li key={b.body_id}>
                      <a href={`/user/bodies/${b.body_id}`}>{b.body_name}</a>
                      {b.body_unverified && " — unverified"}
                      {b.has_unknown_channel && " — channel status unknown"}
                    </li>
                  ))}
                </ul>
              </details>
            </li>
          );
        })}
      </ul>
    </main>
  );
}
