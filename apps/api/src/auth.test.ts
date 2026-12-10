import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Firebase and the DB are mocked: these tests pin the app-side auth contract
// (token -> user row, never trusting unverified email, dev-bypass guards).
// The DB-side permission rules are covered by permissions.integration.test.ts.

const verifyIdToken = vi.fn();
const query = vi.fn();
let localDb = true;

vi.mock("firebase-admin/app", () => ({
  getApps: () => [{}], // pretend already initialised; skips credential check
  initializeApp: vi.fn(),
  cert: vi.fn(),
}));
vi.mock("firebase-admin/auth", () => ({ getAuth: () => ({ verifyIdToken }) }));
vi.mock("./db", () => ({ getPool: () => ({ query }) }));
vi.mock("@govdex/db", () => ({ isLocalDatabase: () => localDb }));

const ENV_KEYS = ["AUTH", "LOCAL_UNAUTH_CAN_EDIT", "NODE_ENV"] as const;
const savedEnv: Record<string, string | undefined> = {};

async function loadAuth(env: Partial<Record<(typeof ENV_KEYS)[number], string>> = {}) {
  for (const k of ENV_KEYS) delete process.env[k];
  Object.assign(process.env, env);
  vi.resetModules();
  return import("./auth");
}

function mockRes() {
  const res: any = { statusCode: 200, body: undefined };
  res.status = (c: number) => ((res.statusCode = c), res);
  res.json = (b: unknown) => ((res.body = b), res);
  return res;
}

const userRow = (over = {}) => ({
  id: "u1",
  firebase_uid: "uid1",
  email: "a@example.com",
  display_name: null,
  global_role: "viewer",
  official_id: null,
  ...over,
});

beforeEach(() => {
  for (const k of ENV_KEYS) savedEnv[k] = process.env[k];
  verifyIdToken.mockReset();
  query.mockReset();
  localDb = true;
});
afterEach(() => {
  for (const k of ENV_KEYS) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
});

describe("authMiddleware: token handling", () => {
  it("401s with no Authorization header and never calls Firebase", async () => {
    const { authMiddleware } = await loadAuth();
    const res = mockRes();
    const next = vi.fn();
    await authMiddleware({ headers: {} } as any, res, next);
    expect(res.statusCode).toBe(401);
    expect(next).not.toHaveBeenCalled();
    expect(verifyIdToken).not.toHaveBeenCalled();
  });

  it("401s when Firebase rejects the token (expired/forged)", async () => {
    verifyIdToken.mockRejectedValue(new Error("Firebase ID token has expired"));
    const { authMiddleware } = await loadAuth();
    const res = mockRes();
    const next = vi.fn();
    await authMiddleware({ headers: { authorization: "Bearer bad" } } as any, res, next);
    expect(res.statusCode).toBe(401);
    expect(res.body).toEqual({ message: "Firebase ID token has expired" });
    expect(next).not.toHaveBeenCalled();
  });

  it("strips the Bearer prefix before verifying", async () => {
    verifyIdToken.mockResolvedValue({ uid: "uid1", email: "a@example.com", email_verified: true });
    query.mockResolvedValueOnce({ rows: [userRow()] });
    const { authMiddleware } = await loadAuth();
    await authMiddleware({ headers: { authorization: "Bearer tok123" } } as any, mockRes(), vi.fn());
    expect(verifyIdToken).toHaveBeenCalledWith("tok123");
  });

  it("attaches the existing user matched by firebase_uid", async () => {
    verifyIdToken.mockResolvedValue({ uid: "uid1", email: "a@example.com", email_verified: true });
    query.mockResolvedValueOnce({ rows: [userRow({ global_role: "admin" })] });
    const { authMiddleware } = await loadAuth();
    const req: any = { headers: { authorization: "Bearer t" } };
    const next = vi.fn();
    await authMiddleware(req, mockRes(), next);
    expect(next).toHaveBeenCalledOnce();
    expect(req.govdexUser.global_role).toBe("admin");
    expect(query).toHaveBeenCalledTimes(1); // uid hit: no relink/insert
  });
});

describe("authMiddleware: first-login provisioning", () => {
  it("relinks an existing row by VERIFIED email (dev vs prod uid, import stubs)", async () => {
    verifyIdToken.mockResolvedValue({ uid: "newuid", email: "Jon@Example.com", email_verified: true });
    query
      .mockResolvedValueOnce({ rows: [] }) // by uid
      .mockResolvedValueOnce({ rows: [userRow({ firebase_uid: "newuid", global_role: "admin" })] }); // relink
    const { authMiddleware } = await loadAuth();
    const req: any = { headers: { authorization: "Bearer t" } };
    await authMiddleware(req, mockRes(), vi.fn());
    const [sql, params] = query.mock.calls[1];
    expect(sql).toMatch(/update users set firebase_uid/);
    expect(sql).toMatch(/lower\(email\) = lower\(\$2\)/);
    expect(params).toEqual(["newuid", "Jon@Example.com"]);
    expect(req.govdexUser.global_role).toBe("admin");
  });

  it("does NOT relink on an unverified email (account-takeover guard)", async () => {
    verifyIdToken.mockResolvedValue({ uid: "attacker", email: "admin@example.com", email_verified: false });
    query
      .mockResolvedValueOnce({ rows: [] }) // by uid
      .mockResolvedValueOnce({ rows: [userRow({ id: "u9", firebase_uid: "attacker" })] }); // insert
    const { authMiddleware } = await loadAuth();
    await authMiddleware({ headers: { authorization: "Bearer t" } } as any, mockRes(), vi.fn());
    const sqls = query.mock.calls.map((c) => c[0] as string);
    expect(sqls.some((s) => /update users set firebase_uid/.test(s))).toBe(false);
    expect(sqls[1]).toMatch(/insert into users/);
  });

  it("provisions brand-new users as 'viewer', never from token claims", async () => {
    verifyIdToken.mockResolvedValue({ uid: "n", email: "n@example.com", email_verified: true, role: "admin", admin: true });
    query
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [] }) // no email match
      .mockResolvedValueOnce({ rows: [userRow({ firebase_uid: "n" })] });
    const { authMiddleware } = await loadAuth();
    await authMiddleware({ headers: { authorization: "Bearer t" } } as any, mockRes(), vi.fn());
    const [sql, params] = query.mock.calls[2];
    expect(sql).toMatch(/insert into users/);
    expect(sql).toMatch(/'viewer'/);
    expect(sql).not.toMatch(/'admin'/);
    expect(params).toEqual(["n", "n@example.com"]);
  });
});

describe("dev-bypass guards", () => {
  it("AUTH=none refuses to load under NODE_ENV=production", async () => {
    await expect(loadAuth({ AUTH: "none", NODE_ENV: "production" })).rejects.toThrow(/AUTH=none/);
  });

  it("AUTH=none refuses to load against a non-local database", async () => {
    localDb = false;
    await expect(loadAuth({ AUTH: "none" })).rejects.toThrow(/localhost/);
  });

  it("AUTH=none on a local DB acts as the local admin", async () => {
    query.mockResolvedValueOnce({ rows: [userRow({ firebase_uid: "local-dev", global_role: "admin" })] });
    const { authMiddleware } = await loadAuth({ AUTH: "none" });
    const req: any = { headers: {} };
    const next = vi.fn();
    await authMiddleware(req, mockRes(), next);
    expect(next).toHaveBeenCalled();
    expect(req.govdexUser.global_role).toBe("admin");
  });

  it("LOCAL_UNAUTH_CAN_EDIT is ignored in production: still requires a token", async () => {
    const { authMiddleware } = await loadAuth({ LOCAL_UNAUTH_CAN_EDIT: "true", NODE_ENV: "production" });
    const res = mockRes();
    const next = vi.fn();
    await authMiddleware({ headers: {} } as any, res, next);
    expect(res.statusCode).toBe(401);
    expect(next).not.toHaveBeenCalled();
  });

  it("LOCAL_UNAUTH_CAN_EDIT is ignored against a non-local database", async () => {
    localDb = false;
    const { authMiddleware } = await loadAuth({ LOCAL_UNAUTH_CAN_EDIT: "true" });
    const res = mockRes();
    await authMiddleware({ headers: {} } as any, res, vi.fn());
    expect(res.statusCode).toBe(401);
  });
});
