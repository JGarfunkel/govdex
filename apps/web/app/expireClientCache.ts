"use server";

import { cookies } from "next/headers";

// Setting a cookie in a Server Action makes Next drop the browser's whole
// Router Cache. Editors call this after a write (see useRefreshAfterEdit) so
// the other pages they've already visited — e.g. a body's jurisdiction page —
// aren't shown stale. Server-side caches are expired separately by the API
// (withUser -> /revalidate); this touches nothing but the visitor's own cache.
export async function expireClientCache(): Promise<void> {
  (await cookies()).set("govdex_edit_at", String(Date.now()), { path: "/", sameSite: "lax", httpOnly: true });
}
