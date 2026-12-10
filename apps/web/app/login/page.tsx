"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import {
  createUserWithEmailAndPassword,
  GoogleAuthProvider,
  sendPasswordResetEmail,
  signInWithEmailAndPassword,
  signInWithPopup,
} from "firebase/auth";
import { getFirebaseAuth } from "../../lib/firebase-client";
import { useAuth } from "../../components/AuthProvider";

type Mode = "signin" | "signup" | "reset";

const TITLES: Record<Mode, string> = {
  signin: "Sign in",
  signup: "Create an account",
  reset: "Reset your password",
};

const SUBMIT_LABELS: Record<Mode, string> = {
  signin: "Sign in",
  signup: "Sign up",
  reset: "Send reset link",
};

function describeError(err: unknown): string {
  const code = (err as { code?: string })?.code;
  switch (code) {
    case "auth/invalid-credential":
    case "auth/wrong-password":
    case "auth/user-not-found":
      return "That email and password don't match.";
    case "auth/invalid-email":
      return "That doesn't look like a valid email address.";
    case "auth/email-already-in-use":
      return "An account with that email already exists. Try signing in instead.";
    case "auth/weak-password":
      return "Choose a password with at least 6 characters.";
    case "auth/too-many-requests":
      return "Too many attempts. Wait a moment and try again.";
    case "auth/popup-closed-by-user":
    case "auth/cancelled-popup-request":
      return "Sign-in was cancelled.";
  }
  return err instanceof Error ? err.message : "Something went wrong.";
}

export default function LoginPage() {
  const router = useRouter();
  const { user } = useAuth();
  const [mode, setMode] = useState<Mode>("signin");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  function switchMode(next: Mode) {
    setMode(next);
    setError(null);
    setNotice(null);
  }

  async function run(action: () => Promise<void>) {
    setError(null);
    setNotice(null);
    setBusy(true);
    try {
      await action();
    } catch (err) {
      setError(describeError(err));
    } finally {
      setBusy(false);
    }
  }

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    void run(async () => {
      const auth = getFirebaseAuth();
      if (mode === "reset") {
        await sendPasswordResetEmail(auth, email);
        // Same message whether or not the address has an account, so this
        // form can't be used to discover who is registered.
        setNotice("If an account exists for that address, a reset link is on its way.");
        return;
      }
      if (mode === "signup") {
        await createUserWithEmailAndPassword(auth, email, password);
      } else {
        await signInWithEmailAndPassword(auth, email, password);
      }
      router.push("/user");
    });
  }

  function handleGoogleSignIn() {
    void run(async () => {
      await signInWithPopup(getFirebaseAuth(), new GoogleAuthProvider());
      router.push("/user");
    });
  }

  if (user) {
    return (
      <main>
        <div className="auth-card">
          <h1>You're signed in</h1>
          <p>
            Signed in as <strong>{user.email}</strong>.
          </p>
          <p>
            <a href="/user">Go to your profile &rarr;</a>
          </p>
        </div>
      </main>
    );
  }

  return (
    <main>
      <div className="auth-card">
        <h1>{TITLES[mode]}</h1>
        {mode === "reset" && (
          <p className="auth-hint">Enter your email and we'll send you a link to choose a new password.</p>
        )}

        <form onSubmit={handleSubmit} className="auth-form">
          <label>
            Email
            <input
              type="email"
              autoComplete="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
          </label>
          {mode !== "reset" && (
            <label>
              Password
              <input
                type="password"
                autoComplete={mode === "signup" ? "new-password" : "current-password"}
                required
                minLength={mode === "signup" ? 6 : undefined}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
            </label>
          )}
          <button type="submit" className="auth-primary" disabled={busy}>
            {SUBMIT_LABELS[mode]}
          </button>
        </form>

        {mode !== "reset" && (
          <>
            <div className="auth-divider">
              <span>or</span>
            </div>
            <button type="button" className="auth-google" onClick={handleGoogleSignIn} disabled={busy}>
              <i className="ti ti-brand-google" /> Continue with Google
            </button>
          </>
        )}

        {error && (
          <p className="warning" role="alert">
            {error}
          </p>
        )}
        {notice && (
          <p className="auth-notice" role="status">
            {notice}
          </p>
        )}

        <p className="auth-links">
          {mode === "signin" && (
            <>
              <button type="button" className="auth-link" onClick={() => switchMode("reset")}>
                Forgot password?
              </button>
              {" · "}
              New here?{" "}
              <button type="button" className="auth-link" onClick={() => switchMode("signup")}>
                Sign up
              </button>
            </>
          )}
          {mode === "signup" && (
            <>
              Already have an account?{" "}
              <button type="button" className="auth-link" onClick={() => switchMode("signin")}>
                Sign in
              </button>
            </>
          )}
          {mode === "reset" && (
            <button type="button" className="auth-link" onClick={() => switchMode("signin")}>
              &larr; Back to sign in
            </button>
          )}
        </p>
      </div>
    </main>
  );
}
