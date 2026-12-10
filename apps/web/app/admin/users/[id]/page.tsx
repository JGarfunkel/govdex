"use client";

import { use, useCallback, useEffect, useState } from "react";
import { useAuth } from "../../../../components/AuthProvider";
import { AssignmentList, type Assignment } from "../../../../components/AssignmentList";
import { userLabel } from "../../../../components/UserPicker";
import { govdexFetchJson } from "../../../../lib/api";

interface AdminUser {
  id: string;
  email: string;
  display_name: string | null;
  global_role: string;
  assignments: Assignment[];
}

const ROLES = ["admin", "editor", "scribe", "official", "viewer"];

export default function AdminUserPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const { idToken, loading, isAdmin, profile } = useAuth();
  const [user, setUser] = useState<AdminUser | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [name, setName] = useState("");

  const load = useCallback(() => {
    govdexFetchJson<AdminUser>(`/admin/users/${id}`, { idToken: idToken ?? undefined })
      .then((u) => {
        setUser(u);
        setName(u.display_name ?? "");
      })
      .catch((e) => setError(e.message));
  }, [id, idToken]);

  useEffect(() => {
    if (isAdmin) load();
  }, [isAdmin, load]);

  async function patch(body: { display_name?: string; global_role?: string }) {
    setError(null);
    try {
      const u = await govdexFetchJson<AdminUser>(`/admin/users/${id}`, {
        method: "PATCH",
        idToken: idToken ?? undefined,
        body: JSON.stringify(body),
      });
      setUser(u);
      setName(u.display_name ?? "");
    } catch (e) {
      setError((e as Error).message);
    }
  }

  if (loading || (!profile && !error)) return <main><p>Loading…</p></main>;
  if (!isAdmin) return <main><p className="warning">Admin access required.</p></main>;
  if (!user) return <main>{error ? <p className="warning">{error}</p> : <p>Loading user…</p>}</main>;

  return (
    <main>
      <p><a href="/admin/users">&larr; All users</a></p>
      <h1>{userLabel(user)}</h1>
      {error && <p className="warning">{error}</p>}
      <dl>
        <dt>Name</dt>
        <dd>
          <input type="text" value={name} placeholder="Full name" onChange={(e) => setName(e.target.value)} />{" "}
          <button type="button" disabled={name.trim() === (user.display_name ?? "")} onClick={() => patch({ display_name: name })}>
            save
          </button>
        </dd>
        <dt>Email</dt>
        <dd>{user.email}</dd>
        <dt>Role</dt>
        <dd>
          <select value={user.global_role} onChange={(e) => patch({ global_role: e.target.value })}>
            {ROLES.map((r) => (
              <option key={r} value={r}>
                {r}
              </option>
            ))}
          </select>
        </dd>
      </dl>

      <h2>Jurisdictions</h2>
      <p className="entity-meta">Assigning a jurisdiction also grants everything within it.</p>
      <AssignmentList userId={user.id} assignments={user.assignments} idToken={idToken ?? undefined} onChanged={load} />
    </main>
  );
}
