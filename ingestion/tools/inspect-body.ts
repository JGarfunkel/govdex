// inspect-body — read-only lookup for one body: its seats and current role
// holders, current/ended body_memberships, and member_proposals by status.
// Answers "why does (or doesn't) the members glyph light up for this body?"
// — the glyph's memberCount is filled seats + current memberships (see
// loadBodies in apps/api/src/lib/geoPayload.ts).
//
// Usage:
//   npx tsx ingestion/tools/inspect-body.ts <body-id>
//   npx tsx ingestion/tools/inspect-body.ts "<name pattern>"     (ILIKE %pattern%)
import "dotenv/config";
import { getPool } from "@govdex/db";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function main() {
  const arg = process.argv[2];
  if (!arg) {
    console.error('Usage: npx tsx ingestion/tools/inspect-body.ts <body-id | "name pattern">');
    process.exit(1);
  }
  const pool = getPool();

  const { rows: bodies } = await pool.query(
    `select b.id, b.name, bc.code as category, b.jurisdiction_id, j.name as jurisdiction, b.parent_body_id, b.website
       from bodies b
       join body_categories bc on bc.id = b.category_id
       join jurisdictions j on j.id = b.jurisdiction_id
      where ${UUID_RE.test(arg) ? "b.id = $1" : "b.name ilike $1"}
      order by j.name, b.name`,
    [UUID_RE.test(arg) ? arg : `%${arg}%`],
  );
  if (bodies.length === 0) {
    console.log("No matching body.");
    await pool.end();
    return;
  }
  if (bodies.length > 1) {
    console.log(`${bodies.length} bodies match; pass an id:`);
    for (const b of bodies) console.log(`  ${b.id}  ${b.name} (${b.category}) — ${b.jurisdiction}`);
    await pool.end();
    return;
  }

  const b = bodies[0];
  console.log(`${b.name} [${b.category}]\n  id: ${b.id}\n  jurisdiction: ${b.jurisdiction} (${b.jurisdiction_id})\n  website: ${b.website ?? "-"}`);

  const { rows: seats } = await pool.query(
    `select s.title, o.full_name, r.start_date, r.end_date
       from seats s
       left join roles r on r.seat_id = s.id
       left join officials o on o.id = r.official_id
      where s.body_id = $1
      order by s.title, r.end_date nulls first`,
    [b.id],
  );
  console.log(`\nSeats / roles (${seats.length} rows):`);
  for (const s of seats) {
    const state = !s.full_name ? "vacant / none recorded" : s.end_date ? `ended ${s.end_date.toISOString?.().slice(0, 10) ?? s.end_date}` : "current";
    console.log(`  ${s.title}: ${s.full_name ?? "-"} (${state})`);
  }

  const { rows: members } = await pool.query(
    `select o.full_name, m.title, m.appointed_by_text, m.term_text, m.end_date, m.verification
       from body_memberships m join officials o on o.id = m.official_id
      where m.body_id = $1
      order by m.end_date nulls first, o.full_name`,
    [b.id],
  );
  console.log(`\nbody_memberships (${members.filter((m) => !m.end_date).length} current, ${members.length} total):`);
  for (const m of members) {
    console.log(
      `  ${m.end_date ? "ended  " : "current"} ${m.full_name}${m.title ? ` — ${m.title}` : ""}` +
        `${m.term_text ? ` [${m.term_text}]` : ""}${m.appointed_by_text ? ` (appointed by ${m.appointed_by_text})` : ""} · ${m.verification}`,
    );
  }

  const { rows: props } = await pool.query(
    `select status_id, route, count(*)::int as n from member_proposals where body_id = $1 group by 1, 2 order by 1, 2`,
    [b.id],
  );
  console.log("\nmember_proposals:");
  if (props.length === 0) console.log("  none");
  for (const p of props) console.log(`  ${p.status_id} (${p.route}): ${p.n}`);

  const filled = seats.filter((s) => s.full_name && !s.end_date).length;
  const current = members.filter((m) => !m.end_date).length;
  console.log(`\nmemberCount (glyph): ${filled} filled seats + ${current} current memberships = ${filled + current}`);
  await pool.end();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
