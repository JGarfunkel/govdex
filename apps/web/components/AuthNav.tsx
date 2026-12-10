"use client";

import Link from "next/link";
import { useAuth } from "./AuthProvider";

// Header login/logout entry. Sign-in itself happens on /login (Firebase).
export function AuthNav() {
  const { user, loading, signOut, isAdmin } = useAuth();

  // Avoid flashing "Sign in" at a signed-in user while Firebase restores the session.
  if (loading) return null;

  if (!user) {
    return (
      <Link href="/login" className="site-nav-link">
        Sign in
      </Link>
    );
  }

  return (
    <>
      {isAdmin && (
        <Link href="/admin/users" className="site-nav-link">
          Admin
        </Link>
      )}
      <Link href="/user" className="site-nav-link">
        Profile
      </Link>
      <button type="button" className="site-menu-button" onClick={() => void signOut()}>
        Sign out
      </button>
    </>
  );
}
