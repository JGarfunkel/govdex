// Verifies that the TS mirrors in packages/shared/src/enums.ts match the live
// database: Postgres enum types (pg_enum) and text columns constrained by a
// CHECK (col in (...)). Exits non-zero on any mismatch.
//
// Usage: pnpm govdex:db:verify
import "dotenv/config";
import * as enums from "../../shared/src/enums";
import { getPool } from "./pool";

// Postgres enum type -> TS constant that mirrors it.
const ENUM_MIRRORS: Record<string, readonly string[]> = {
  verification_status: enums.VERIFICATION_STATUSES,
  origin_kind: enums.ORIGIN_KINDS,
  edit_tier: enums.EDIT_TIERS,
  relation_type: enums.RELATION_TYPES,
  coverage_kind: enums.COVERAGE_KINDS,
  selection_method: enums.SELECTION_METHODS,
  global_role: enums.GLOBAL_ROLES,
  assignment_scope: enums.ASSIGNMENT_SCOPES,
  revision_status: enums.REVISION_STATUSES,
  revision_op: enums.REVISION_OPS,
  channel_kind: enums.CHANNEL_KINDS,
  channel_status: enums.CHANNEL_STATUSES,
};

// Enum types intentionally without a TS mirror (reported as info, not errors).
const UNMIRRORED_OK = new Set(["contract_term", "crawl_job_status"]);

// text column with CHECK (col in (...)) -> TS constant.
const CHECK_MIRRORS: { table: string; column: string; values: readonly string[] }[] = [
  { table: "frictions", column: "status", values: enums.FRICTION_STATUSES },
];

const diff = (db: readonly string[], ts: readonly string[]) => ({
  missingInTs: db.filter((v) => !ts.includes(v)),
  missingInDb: ts.filter((v) => !db.includes(v)),
});

async function main() {
  const pool = getPool();
  const errors: string[] = [];
  let checked = 0;

  const { rows } = await pool.query<{ name: string; labels: string[] }>(
    `select t.typname as name, array_agg(e.enumlabel::text order by e.enumsortorder) as labels
       from pg_type t
       join pg_enum e on e.enumtypid = t.oid
       join pg_namespace n on n.oid = t.typnamespace
      where n.nspname = current_schema()
      group by t.typname`,
  );
  const dbEnums = new Map(rows.map((r) => [r.name, r.labels]));

  for (const [name, ts] of Object.entries(ENUM_MIRRORS)) {
    const labels = dbEnums.get(name);
    if (!labels) {
      errors.push(`enum ${name}: exists in enums.ts but not in the database`);
      continue;
    }
    checked++;
    const d = diff(labels, ts);
    if (d.missingInTs.length) errors.push(`enum ${name}: in DB but not enums.ts: ${d.missingInTs.join(", ")}`);
    if (d.missingInDb.length) errors.push(`enum ${name}: in enums.ts but not DB: ${d.missingInDb.join(", ")}`);
  }
  for (const name of dbEnums.keys()) {
    if (!(name in ENUM_MIRRORS) && !UNMIRRORED_OK.has(name)) {
      errors.push(`enum ${name}: exists in the database but has no TS mirror (add it to enums.ts + verify.ts)`);
    }
  }

  for (const { table, column, values } of CHECK_MIRRORS) {
    const res = await pool.query<{ def: string }>(
      `select pg_get_constraintdef(c.oid) as def
         from pg_constraint c
         join pg_class r on r.oid = c.conrelid
         join pg_namespace n on n.oid = r.relnamespace
        where c.contype = 'c' and r.relname = $1 and n.nspname = current_schema()
          and pg_get_constraintdef(c.oid) ilike '%' || $2 || '%'`,
      [table, column],
    );
    // Defs look like: CHECK ((status = ANY (ARRAY['new'::text, 'confirmed'::text, ...])))
    const def = res.rows.map((r) => r.def).find((d) => /ARRAY\[/.test(d));
    if (!def) {
      errors.push(`check ${table}.${column}: no CHECK (... in (...)) constraint found`);
      continue;
    }
    checked++;
    const labels = [...def.matchAll(/'([^']*)'::text/g)].map((m) => m[1]);
    const d = diff(labels, values);
    if (d.missingInTs.length) errors.push(`check ${table}.${column}: in DB but not enums.ts: ${d.missingInTs.join(", ")}`);
    if (d.missingInDb.length) errors.push(`check ${table}.${column}: in enums.ts but not DB: ${d.missingInDb.join(", ")}`);
  }

  await pool.end();

  if (errors.length) {
    console.error(`db:verify FAILED (${errors.length} problem${errors.length === 1 ? "" : "s"}):`);
    for (const e of errors) console.error(`  - ${e}`);
    process.exit(1);
  }
  console.log(`db:verify OK — ${checked} enum/check definitions match enums.ts`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
