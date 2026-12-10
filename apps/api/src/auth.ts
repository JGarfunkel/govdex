import type { NextFunction, Request, Response } from "express";
import { getApps, initializeApp, cert } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";
import { getPool } from "./db";
import { isLocalDatabase } from "@govdex/db";

export interface AuthedUser {
  id: string;
  firebase_uid: string;
  email: string;
  display_name: string | null;
  global_role: string;
  official_id: string | null;
}

declare module "express-serve-static-core" {
  interface Request {
    govdexUser?: AuthedUser;
  }
}

// Lazily initialized so importing this module doesn't blow up when Firebase
// admin credentials aren't configured yet (e.g. local dev before the user has
// created a Firebase project) — the failure only happens when a request
// actually needs auth, with a clear message, not at process boot.
function getFirebaseAuth() {
  if (getApps().length === 0) {
    const projectId = process.env.FIREBASE_ADMIN_PROJECT_ID;
    const clientEmail = process.env.FIREBASE_ADMIN_CLIENT_EMAIL;
    const privateKey = process.env.FIREBASE_ADMIN_PRIVATE_KEY?.replace(/\\n/g, "\n");
    if (!projectId || !clientEmail || !privateKey) {
      throw new Error(
        "Firebase Admin credentials are not configured (FIREBASE_ADMIN_PROJECT_ID / " +
          "FIREBASE_ADMIN_CLIENT_EMAIL / FIREBASE_ADMIN_PRIVATE_KEY). Set these in .env " +
          "from your Firebase project's service account before using authenticated routes.",
      );
    }
    initializeApp({ credential: cert({ projectId, clientEmail, privateKey }) });
  }
  return getAuth();
}

// First login provisions a row at the lowest privilege. Elevation to
// scribe/editor/admin is a separate admin action, never inferred from the token.
//
// Match order: firebase_uid, then a *verified* email (users.email is unique, and
// the same person has a different uid in the dev vs prod Firebase projects, or
// an import-created stub with a null uid — relink that row instead of failing
// with users_email_key), then insert.
const USER_COLS = "id, firebase_uid, email, display_name, global_role, official_id";

async function resolveUser(
  uid: string,
  email: string | undefined,
  emailVerified: boolean,
  name?: string,
): Promise<AuthedUser> {
  const pool = getPool();
  const byUid = await pool.query(`select ${USER_COLS} from users where firebase_uid = $1`, [uid]);
  if (byUid.rows[0]) return backfillName(byUid.rows[0], name);

  if (email && emailVerified) {
    const linked = await pool.query(
      `update users set firebase_uid = $1 where lower(email) = lower($2) returning ${USER_COLS}`,
      [uid, email],
    );
    if (linked.rows[0]) return backfillName(linked.rows[0], name);
  }

  const { rows } = await pool.query(
    `insert into users (firebase_uid, email, display_name, global_role)
       values ($1, $2, $3, 'viewer')
     on conflict (firebase_uid) do update set firebase_uid = excluded.firebase_uid
     returning ${USER_COLS}`,
    [uid, email ?? null, name?.trim() || null],
  );
  return rows[0];
}

// Real names matter in the admin UI: take the provider's name (Google etc.)
// the first time we see one, but never overwrite a name an admin has set.
async function backfillName(user: AuthedUser, name: string | undefined): Promise<AuthedUser> {
  const clean = name?.trim();
  if (user.display_name || !clean) return user;
  await getPool().query("update users set display_name = $2 where id = $1 and display_name is null", [user.id, clean]);
  return { ...user, display_name: clean };
}

// Dev-only bypass: set AUTH=none to skip Firebase entirely and act as a
// fixed local admin user. Never enable this in production.
const AUTH_DISABLED = process.env.AUTH === "none";
if (AUTH_DISABLED && process.env.NODE_ENV === "production") {
  throw new Error("AUTH=none must not be set when NODE_ENV=production");
}
// ...and never against a non-local database (e.g. running the local server
// with .env.proddb), where it would mint a local-dev admin on prod data.
if (AUTH_DISABLED && !isLocalDatabase()) {
  throw new Error("AUTH=none is only allowed when DATABASE_URL points at localhost; unset AUTH for a remote database");
}

// Dev-only bypass for the EntityPage edit UI: set LOCAL_UNAUTH_CAN_EDIT=true
// to let every request edit as the local admin user, no sign-in required.
// Unlike AUTH=none this one is quietly ignored (not a boot-time throw) once
// NODE_ENV=production, since it's meant to be left on in a shared .env and
// only matters for the apps/web client bypass in RootLayout.
const LOCAL_UNAUTH_CAN_EDIT =
  process.env.LOCAL_UNAUTH_CAN_EDIT === "true" && process.env.NODE_ENV !== "production" && isLocalDatabase();

export async function authMiddleware(req: Request, res: Response, next: NextFunction) {
  if (AUTH_DISABLED || LOCAL_UNAUTH_CAN_EDIT) {
    try {
      req.govdexUser = await resolveLocalDevUser();
      next();
    } catch (err) {
      res.status(500).json({ message: err instanceof Error ? err.message : "Failed to resolve local dev user" });
    }
    return;
  }

  const token = req.headers.authorization?.replace(/^Bearer /, "");
  if (!token) {
    res.status(401).json({ message: "Missing bearer token" });
    return;
  }
  try {
    const decoded = await getFirebaseAuth().verifyIdToken(token);
    req.govdexUser = await resolveUser(
      decoded.uid,
      decoded.email,
      decoded.email_verified === true,
      typeof decoded.name === "string" ? decoded.name : undefined,
    );
    next();
  } catch (err) {
    res.status(401).json({ message: err instanceof Error ? err.message : "Invalid token" });
  }
}

async function resolveLocalDevUser(): Promise<AuthedUser> {
  const { rows } = await getPool().query(
    `insert into users (firebase_uid, email, global_role)
       values ('local-dev', 'dev@localhost', 'admin')
     on conflict (firebase_uid) do update set global_role = 'admin'
     returning id, firebase_uid, email, display_name, global_role, official_id`,
  );
  return rows[0];
}

// Gate for admin-only routes. Runs after authMiddleware.
export function requireAdmin(req: Request, res: Response, next: NextFunction) {
  if (req.govdexUser?.global_role !== "admin") {
    res.status(403).json({ message: "Admin access required" });
    return;
  }
  next();
}
