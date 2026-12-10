"use client";

import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { useAuth } from "./AuthProvider";
import { govdexFetchJson } from "../lib/api";

// null = no jurisdiction in scope (fall back to the global signed-in check).
const JurisdictionEditContext = createContext<boolean | null>(null);

// Wrap a page that is about one jurisdiction. Asks the API whether the signed-in
// user may edit it (GET /jurisdictions/:id/can-edit, which reads the DB's
// user_edit_tier — the scope rule is never reimplemented here), so edit
// affordances only appear where a save would actually be accepted.
export function JurisdictionEditProvider({ jurisdictionId, children }: { jurisdictionId: string; children: ReactNode }) {
  const { canEdit: signedIn, idToken } = useAuth();
  const [allowed, setAllowed] = useState(false);

  useEffect(() => {
    if (!signedIn) {
      setAllowed(false);
      return;
    }
    let cancelled = false;
    govdexFetchJson<{ canEdit: boolean }>(`/jurisdictions/${jurisdictionId}/can-edit`, { idToken: idToken ?? undefined })
      .then((r) => !cancelled && setAllowed(r.canEdit))
      .catch(() => !cancelled && setAllowed(false));
    return () => {
      cancelled = true;
    };
    // idToken refreshes hourly; only whether we have one matters here (same as AuthProvider's /me fetch).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signedIn, jurisdictionId, idToken === null]);

  return <JurisdictionEditContext.Provider value={allowed}>{children}</JurisdictionEditContext.Provider>;
}

// Drop-in replacement for useAuth().canEdit in components that edit
// jurisdiction-anchored data: inside a JurisdictionEditProvider it also
// requires permission for that jurisdiction.
export function useCanEdit(): boolean {
  const scoped = useContext(JurisdictionEditContext);
  const { canEdit, isAdmin } = useAuth();
  // Admins may edit anything (user_edit_tier says so for every jurisdiction), so
  // don't make them wait on, or depend on, the per-jurisdiction fetch.
  if (isAdmin) return true;
  return scoped === null ? canEdit : canEdit && scoped;
}
