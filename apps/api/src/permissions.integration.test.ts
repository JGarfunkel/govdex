import { afterAll, describe, expect, it } from "vitest";
import pg from "pg";

// Exercises the REAL permission functions in schema.sql against the local
// Postgres (checklist item 3c). Everything runs inside one transaction that is
// rolled back, so nothing persists. Skips itself unless DATABASE_URL points at
// localhost (loaded from .env if not already set) and the DB is reachable.

try {
  process.loadEnvFile?.(".env");
} catch {
  /* no .env — rely on the real environment */
}

function isLocal(url: string | undefined): url is string {
  if (!url) return false;
  try {
    return ["localhost", "127.0.0.1", "::1", "[::1]"].includes(new URL(url).hostname);
  } catch {
    return false;
  }
}

let client: pg.Client | null = null;
if (isLocal(process.env.DATABASE_URL)) {
  const c = new pg.Client({ connectionString: process.env.DATABASE_URL, connectionTimeoutMillis: 3000 });
  try {
    await c.connect();
    await c.query("begin");
    client = c;
  } catch {
    await c.end().catch(() => {});
  }
}

afterAll(async () => {
  if (client) {
    await client.query("rollback");
    await client.end();
  }
});

const suite = client ? describe : describe.skip;

suite("scribe edit scope & tiers (real DB functions)", () => {
  const ids: Record<string, string> = {};

  async function one<T = any>(sql: string, params: unknown[] = []): Promise<T> {
    return (await client!.query(sql, params)).rows[0];
  }
  async function can(user: string, table: string, col: string | null, jur: string | null) {
    return (await one("select can_edit_field($1,$2,$3,$4) as ok", [ids[user], table, col, jur ? ids[jur] : null])).ok as boolean;
  }

  it("builds fixtures", async () => {
    const profile = await one("insert into profiles (code, name) values ('ZZ-TEST','Test') returning id");
    const concept = await one(
      "insert into type_concepts (code, level) values ('zz_test_concept','municipal') returning id",
    );
    const mkJur = async (key: string) => {
      ids[key] = (
        await one("insert into jurisdictions (name, profile_id, concept_id) values ($1,$2,$3) returning id", [
          key,
          profile.id,
          concept.id,
        ])
      ).id;
    };
    for (const k of ["state", "countyA", "townA", "countyB", "districtD"]) await mkJur(k);
    const rel = (from: string, to: string, r: string) =>
      client!.query("insert into jurisdiction_relations (from_id,to_id,relation) values ($1,$2,$3)", [ids[from], ids[to], r]);
    await rel("countyA", "state", "within");
    await rel("townA", "countyA", "within");
    await rel("countyB", "state", "within");
    await rel("districtD", "townA", "overlaps");

    const mkUser = async (key: string, role: string) => {
      ids[key] = (
        await one("insert into users (firebase_uid, email, global_role) values ($1,$2,$3) returning id", [
          `zz-${key}`,
          `${key}@zz-test.invalid`,
          role,
        ])
      ).id;
    };
    await mkUser("admin", "admin");
    await mkUser("viewer", "viewer");
    await mkUser("scribe", "viewer"); // email/password signup lands as viewer; scope comes from assignment
    await client!.query("insert into scribe_assignments (user_id, jurisdiction_id) values ($1,$2)", [
      ids.scribe,
      ids.countyA,
    ]);
  });

  it("new/unassigned user (viewer) can edit nothing, anywhere", async () => {
    for (const j of ["state", "countyA", "townA", "countyB"]) {
      expect(await can("viewer", "crawl_jobs", null, j)).toBe(false);
      expect(await can("viewer", "bodies", "name", j)).toBe(false);
    }
  });

  it("admin can edit every jurisdiction", async () => {
    for (const j of ["state", "countyA", "townA", "countyB", "districtD"]) {
      expect(await can("admin", "crawl_jobs", null, j)).toBe(true);
    }
  });

  it("scribe may edit the assigned jurisdiction, descendants, and one-hop overlaps", async () => {
    for (const j of ["countyA", "townA", "districtD"]) {
      expect(await can("scribe", "crawl_jobs", null, j)).toBe(true);
      expect(await can("scribe", "bodies", "name", j)).toBe(true);
    }
  });

  it("scribe may NOT edit upward (parent state) or sideways (sibling county)", async () => {
    expect(await can("scribe", "crawl_jobs", null, "state")).toBe(false);
    expect(await can("scribe", "crawl_jobs", null, "countyB")).toBe(false);
  });

  it("scribe is blocked from admin/editor-tier tables and columns even in scope", async () => {
    expect(await can("scribe", "jurisdiction_relations", null, "countyA")).toBe(false);
    expect(await can("scribe", "jurisdiction_identifiers", null, "countyA")).toBe(false);
    expect(await can("scribe", "jurisdictions", "geometry", "countyA")).toBe(false);
    expect(await can("scribe", "users", "global_role", null)).toBe(false);
  });

  it("scope grows when the assignment is added and vanishes when it is removed", async () => {
    expect(await can("scribe", "crawl_jobs", null, "countyB")).toBe(false);
    await client!.query("insert into scribe_assignments (user_id, jurisdiction_id) values ($1,$2)", [
      ids.scribe,
      ids.countyB,
    ]);
    expect(await can("scribe", "crawl_jobs", null, "countyB")).toBe(true);
    await client!.query("delete from scribe_assignments where user_id=$1", [ids.scribe]);
    expect(await can("scribe", "crawl_jobs", null, "countyA")).toBe(false);
  });

  it("trigger backstop: a non-admin cannot change global_role (self-escalation)", async () => {
    await client!.query("savepoint s");
    await client!.query("select set_config('app.user_id', $1, true)", [ids.scribe]);
    await expect(
      client!.query("update users set global_role='admin' where id=$1", [ids.scribe]),
    ).rejects.toThrow(/only admins may change global_role/);
    await client!.query("rollback to savepoint s");
  });

  it("trigger backstop: an admin may change global_role", async () => {
    await client!.query("savepoint s");
    await client!.query("select set_config('app.user_id', $1, true)", [ids.admin]);
    await client!.query("update users set global_role='editor' where id=$1", [ids.viewer]);
    await client!.query("rollback to savepoint s");
  });
});
