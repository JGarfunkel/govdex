"use client";

import { useEffect, useState } from "react";
import { govdexFetchJson } from "../lib/api";

export interface UserResult {
  id: string;
  email: string;
  display_name: string | null;
}

export const userLabel = (u: { display_name: string | null; email: string }) => u.display_name?.trim() || u.email;

// Debounced typeahead over GET /admin/users?q= (admin only). Shows real names,
// with the email alongside only to tell namesakes apart.
export function UserPicker({
  idToken,
  onSelect,
}: {
  idToken: string | undefined;
  onSelect: (user: UserResult) => void;
}) {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<UserResult[]>([]);

  useEffect(() => {
    if (query.trim().length < 2) {
      setResults([]);
      return;
    }
    let cancelled = false;
    const timer = setTimeout(() => {
      govdexFetchJson<{ users: UserResult[] }>(`/admin/users?${new URLSearchParams({ q: query })}`, { idToken })
        .then((d) => !cancelled && setResults(d.users.slice(0, 20)))
        .catch(() => !cancelled && setResults([]));
    }, 300);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [query, idToken]);

  return (
    <span className="picker">
      <input type="text" value={query} placeholder="Search people by name…" onChange={(e) => setQuery(e.target.value)} />
      {results.length > 0 && (
        <ul className="picker-results">
          {results.map((u) => (
            <li key={u.id}>
              <button
                type="button"
                onClick={() => {
                  setQuery("");
                  setResults([]);
                  onSelect(u);
                }}
              >
                {userLabel(u)} <span className="entity-meta">{u.display_name ? `(${u.email})` : ""}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </span>
  );
}
