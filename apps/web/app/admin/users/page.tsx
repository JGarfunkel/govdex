"use client";

import { useCallback, useEffect, useState } from "react";
import { useAuth } from "../../../components/AuthProvider";
import { AssignmentList, type Assignment } from "../../../components/AssignmentList";
import { userLabel } from "../../../components/UserPicker";
import { govdexFetchJson } from "../../../lib/api";

interface AdminUser {
  id: string;
  email: string;
  display_name: string | null;
  global_role: string;
  assignments: Assignment[];
}

export default function AdminUsersPage() {
  const { idToken, loading, isAdmin, profile } = useAuth();
  const [users, setUsers] = useState<AdminUser[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState("");

  const load = useCallback(() => {
    govdexFetchJson<{ users: AdminUser[] }>("/admin/users", { idToken: idToken ?? undefined })
      .then((d) => setUsers(d.users))
      .catch((e) => setError(e.message));
  }, [idToken]);

  useEffect(() => {
    if (isAdmin) load();
  }, [isAdmin, load]);

  if (loading || (!profile && !error)) return <main><p>Loading…</p></main>;
  if (!isAdmin) return <main><p className="warning">Admin access required.</p></main>;
  if (error) return <main><p className="warning">{error}</p></main>;
  if (!users) return <main><p>Loading users…</p></main>;

  const f = filter.trim().toLowerCase();
  const shown = users.filter((u) => !f || userLabel(u).toLowerCase().includes(f) || u.email.toLowerCase().includes(f));

  return (
    <main>
      <h1>Users</h1>
      <p>
        <input type="text" value={filter} placeholder="Filter by name…" onChange={(e) => setFilter(e.target.value)} />
      </p>
      <ul>
        {shown.map((u) => (
          <li key={u.id}>
            <a href={`/admin/users/${u.id}`}>{userLabel(u)}</a>{" "}
            <span className="entity-meta">
              {u.display_name ? `${u.email} · ` : ""}
              {u.global_role}
            </span>
            <AssignmentList userId={u.id} assignments={u.assignments} idToken={idToken ?? undefined} onChanged={load} />
          </li>
        ))}
      </ul>
    </main>
  );
}
