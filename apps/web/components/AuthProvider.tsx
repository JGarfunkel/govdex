"use client";

import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { onIdTokenChanged, signOut, type User } from "firebase/auth";
import { getFirebaseAuth, isFirebaseConfigured } from "../lib/firebase-client";
import { govdexFetchJson } from "../lib/api";

export interface Profile {
  id: string;
  email: string;
  display_name: string | null;
  global_role: string;
  is_admin: boolean;
}

interface AuthState {
  user: User | null;
  idToken: string | null;
  loading: boolean;
  // True once it's safe to show edit affordances: either a signed-in user,
  // or the LOCAL_UNAUTH_CAN_EDIT dev bypass (see RootLayout, which reads the
  // env var server-side and passes it down — it's already false in prod).
  canEdit: boolean;
  // Server-side view of the signed-in user (GET /me); null until loaded or when signed out.
  profile: Profile | null;
  isAdmin: boolean;
  signOut: () => Promise<void>;
}

const AuthContext = createContext<AuthState>({
  user: null,
  idToken: null,
  loading: true,
  canEdit: false,
  profile: null,
  isAdmin: false,
  signOut: async () => {},
});

export function useAuth() {
  return useContext(AuthContext);
}

export function AuthProvider({
  children,
  localUnauthCanEdit = false,
}: {
  children: ReactNode;
  localUnauthCanEdit?: boolean;
}) {
  const [user, setUser] = useState<User | null>(null);
  const [idToken, setIdToken] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [profile, setProfile] = useState<Profile | null>(null);
  const uid = user?.uid ?? null;

  useEffect(() => {
    // No Firebase project configured yet: the rest of the site must stay
    // readable by guests, so behave as permanently signed-out rather than
    // throwing (see isFirebaseConfigured in lib/firebase-client).
    if (!isFirebaseConfigured()) {
      setLoading(false);
      return;
    }
    const auth = getFirebaseAuth();
    // onIdTokenChanged (not onAuthStateChanged): Firebase ID tokens expire after
    // an hour and the SDK refreshes them silently; this fires on each refresh so
    // idToken never goes stale and the API doesn't start returning 401s mid-session.
    const unsubscribe = onIdTokenChanged(auth, async (nextUser) => {
      setUser(nextUser);
      setIdToken(nextUser ? await nextUser.getIdToken() : null);
      setLoading(false);
    });
    return unsubscribe;
  }, []);

  // Keyed on uid, not idToken: tokens refresh hourly and the profile needn't refetch.
  // The local-dev bypass has no Firebase user, but the API still resolves one.
  useEffect(() => {
    if (loading || (!uid && !localUnauthCanEdit)) {
      setProfile(null);
      return;
    }
    let cancelled = false;
    govdexFetchJson<Profile>("/me", { idToken: idToken ?? undefined })
      .then((p) => !cancelled && setProfile(p))
      .catch(() => !cancelled && setProfile(null));
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [uid, loading, localUnauthCanEdit, idToken === null]);

  return (
    <AuthContext.Provider
      value={{
        user,
        idToken,
        loading,
        profile,
        isAdmin: profile?.is_admin ?? false,
        canEdit: !loading && (localUnauthCanEdit || Boolean(user)),
        signOut: () => (isFirebaseConfigured() ? signOut(getFirebaseAuth()) : Promise.resolve()),
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}
