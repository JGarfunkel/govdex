"use client";

import { useCallback, useEffect, useState } from "react";
import { AccordionSection } from "./Accordion";
import { useAuth } from "./AuthProvider";
import { UserPicker, userLabel } from "./UserPicker";
import { govdexFetchJson } from "../lib/api";

interface Editor {
  assignment_id?: string; // admin view only
  user_id?: string; // admin view only
  email?: string; // admin view only
  display_name: string | null;
  direct: boolean;
  via_jurisdiction_name: string;
}

// "Editors" accordion on a jurisdiction page. Everyone sees who can edit here
// (real names; direct assignees plus those inheriting from a parent
// jurisdiction). Admins additionally get remove buttons and an "Add editors"
// typeahead. Fetched client-side so it's never stale behind the page cache.
export function JurisdictionEditors({ jurisdictionId }: { jurisdictionId: string }) {
  const { idToken, isAdmin, loading } = useAuth();
  const [editors, setEditors] = useState<Editor[] | null>(null);
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    const path = isAdmin ? `/admin/jurisdictions/${jurisdictionId}/editors` : `/jurisdictions/${jurisdictionId}/editors`;
    let stale = false;
    govdexFetchJson<{ editors: Editor[] }>(path, { idToken: idToken ?? undefined })
      .then((d) => {
        if (stale) return;
        setEditors(d.editors);
        setError(null);
      })
      .catch((e) => !stale && setError(e.message));
    return () => {
      stale = true;
    };
  }, [jurisdictionId, isAdmin, idToken]);

  useEffect(() => {
    // isAdmin flips to true once /me resolves, which re-runs load; the cleanup
    // discards the earlier public-list response (and its error) when that happens.
    if (!loading) return load();
  }, [loading, load]);

  async function add(userId: string) {
    setError(null);
    try {
      await govdexFetchJson(`/admin/users/${userId}/assignments`, {
        method: "POST",
        idToken: idToken ?? undefined,
        body: JSON.stringify({ jurisdiction_id: jurisdictionId }),
      });
      void load();
    } catch (e) {
      setError((e as Error).message);
    }
  }

  async function remove(assignmentId: string) {
    setError(null);
    try {
      await govdexFetchJson(`/admin/assignments/${assignmentId}`, { method: "DELETE", idToken: idToken ?? undefined });
      void load();
    } catch (e) {
      setError((e as Error).message);
    }
  }

  if (!editors && !error) return null;

  return (
    <AccordionSection title="Editors" count={editors?.length}>
      {editors?.length === 0 && <p className="field-blank">No one is assigned to edit this jurisdiction.</p>}
      <ul className="entity-list">
        {editors?.map((e, i) => (
          <li key={e.assignment_id ?? i}>
            {e.user_id ? (
              <a href={`/admin/users/${e.user_id}`}>{userLabel({ display_name: e.display_name, email: e.email ?? "" })}</a>
            ) : (
              (e.display_name ?? "Unnamed user")
            )}
            {!e.direct && <span className="entity-meta"> — via {e.via_jurisdiction_name}</span>}
            {isAdmin && e.direct && e.assignment_id && (
              <>
                {" "}
                <button type="button" onClick={() => remove(e.assignment_id!)}>
                  remove
                </button>
              </>
            )}
          </li>
        ))}
      </ul>
      {isAdmin &&
        (adding ? (
          <p>
            Add editor: <UserPicker idToken={idToken ?? undefined} onSelect={(u) => void add(u.id)} />{" "}
            <button type="button" onClick={() => setAdding(false)}>
              done
            </button>
          </p>
        ) : (
          <p>
            <button type="button" onClick={() => setAdding(true)}>
              Add editors
            </button>
          </p>
        ))}
      {error && <p className="warning">{error}</p>}
    </AccordionSection>
  );
}
