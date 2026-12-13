"use client";

import { useCallback } from "react";
import { useRouter } from "next/navigation";
import { expireClientCache } from "../app/expireClientCache";

// Drop-in for router.refresh() after an edit/import/promote. router.refresh()
// only refreshes the current route, but an edit on one page (a body) changes
// what another (its jurisdiction) shows, and Next's client Router Cache would
// keep serving that other page stale for minutes. Only editors pay this cost;
// ordinary visitors keep normal client-side caching.
export function useRefreshAfterEdit(): () => Promise<void> {
  const router = useRouter();
  return useCallback(async () => {
    try {
      await expireClientCache();
    } catch {
      // best-effort: the plain refresh below still updates this page
    }
    router.refresh();
  }, [router]);
}
