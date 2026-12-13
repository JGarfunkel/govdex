// Applies migrations/*.sql in filename order, tracking progress in
// schema_migrations so re-runs only pick up new files. Each migration runs in
// its own transaction (Postgres DDL is transactional, so a failing file rolls
// back cleanly rather than leaving the schema half-applied).
//
// Usage:
//   npx tsx packages/db/src/migrate.ts            # apply pending migrations
//   npx tsx packages/db/src/migrate.ts --baseline # record pending migrations
//                                                  # as applied without running
//                                                  # them (a db that already
//                                                  # has that schema, e.g. via
//                                                  # `npm run govdex:db:schema`)
//   npx tsx packages/db/src/migrate.ts --dry-run  # list pending, change nothing
//
// Against prod (DATABASE_URL from prod.env):
//   pnpm govdex:db:migrate:prod:dry
//   pnpm govdex:db:migrate:prod
import "dotenv/config";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { getPool } from "./pool";

const migrationsDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "migrations");

async function ensureMigrationsTable() {
  await getPool().query(`
    create table if not exists schema_migrations (
      id         text primary key,
      applied_at timestamptz not null default now()
    )
  `);
}

async function pendingMigrations(dryRun = false): Promise<string[]> {
  const files = (await readdir(migrationsDir)).filter((f) => f.endsWith(".sql")).sort();
  const exists = dryRun
    ? (await getPool().query("select to_regclass('schema_migrations') as t")).rows[0].t
    : true;
  const { rows } = exists
    ? await getPool().query<{ id: string }>("select id from schema_migrations")
    : { rows: [] as { id: string }[] };
  const applied = new Set(rows.map((r) => r.id));
  return files.filter((f) => !applied.has(f));
}

async function main() {
  const baseline = process.argv.includes("--baseline");
  const dryRun = process.argv.includes("--dry-run");
  const pool = getPool();

  // Show the target (host + db name only, never credentials).
  try {
    const u = new URL(process.env.DATABASE_URL!);
    console.log(`Target: ${u.hostname}${u.pathname}${dryRun ? " (dry run)" : ""}`);
  } catch {
    console.log("Target: (unparseable DATABASE_URL)");
  }

  // A dry run must not write, so skip creating schema_migrations; if it
  // doesn't exist yet, every file is pending.
  if (!dryRun) await ensureMigrationsTable();
  const pending = await pendingMigrations(dryRun);

  if (pending.length === 0) {
    console.log("No pending migrations.");
  }

  for (const file of pending) {
    if (dryRun) {
      console.log(`Pending ${file}`);
      continue;
    }
    if (baseline) {
      await pool.query("insert into schema_migrations (id) values ($1)", [file]);
      console.log(`Baselined ${file} (not executed)`);
      continue;
    }

    const sql = await readFile(path.join(migrationsDir, file), "utf8");
    const client = await pool.connect();
    try {
      await client.query("begin");
      await client.query(sql);
      await client.query("insert into schema_migrations (id) values ($1)", [file]);
      await client.query("commit");
      console.log(`Applied ${file}`);
    } catch (err) {
      await client.query("rollback");
      throw err;
    } finally {
      client.release();
    }
  }

  await pool.end();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
