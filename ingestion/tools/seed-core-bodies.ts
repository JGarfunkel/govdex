// seed-core-bodies — seed a jurisdiction's chief executive office and
// governing body directly (the two top-level slots every jurisdiction page
// shows), without waiting on the spider or a profile's default_body_name.
// t04-bodies only derives the governing body, and only where a profile says
// has_active_government; this fills both slots and is how a city like Boston
// (Mayor + City Council) gets seeded.
//
// Usage:
//   npx tsx ingestion/tools/seed-core-bodies.ts "<jurisdiction>" [--concept=city]
//     [--executive-url=<url>] [--governing-url=<url>]
//     [--executive="Mayor"] [--governing="City Council"]
//     [--no-executive] [--no-governing] [--force] [--dry-run]
//   npx tsx ingestion/tools/seed-core-bodies.ts --all-concept=city [--dry-run]
//
// The URL is the input: --executive-url / --governing-url become the body's
// website and are how an existing body is recognised (scheme, "www." and
// trailing slash ignored), so no title needs to be typed. The title is only a
// label and defaults by concept (city: Mayor / City Council, town: Supervisor /
// Town Board, village: Mayor / Board of Trustees, county: County Executive /
// County Legislature); --executive / --governing override it for a new row.
//
// Idempotent: a slot that already has a top-level body of its category is left
// alone. --force instead adopts the existing body with the given URL (or, with
// no URL, the same name) — e.g. a "Mayor's Office" that was promoted as an
// advisory board — by setting its category and is_governmental, even if a
// scribe created it by hand. Bulk mode never forces.
import "dotenv/config";
import { getPool } from "@govdex/db";
import { getBodyCategoryId } from "../lib/identifiers";
import { upsertBodyByName } from "../lib/upsert";

const DEFAULTS: Record<string, { executive: string; governing: string }> = {
  city: { executive: "Mayor", governing: "City Council" },
  town: { executive: "Supervisor", governing: "Town Board" },
  village: { executive: "Mayor", governing: "Board of Trustees" },
  county: { executive: "County Executive", governing: "County Legislature" },
};

// Scheme, "www.", query/fragment and trailing slashes don't make two URLs
// different offices.
function normalizeUrl(u: string): string {
  try {
    const url = new URL(u);
    return `${url.hostname.replace(/^www\./i, "")}${url.pathname.replace(/\/+$/, "")}`.toLowerCase();
  } catch {
    return u.trim().toLowerCase();
  }
}

interface Jur {
  id: string;
  name: string;
  concept: string;
  website: string | null;
}

async function main() {
  const argv = process.argv.slice(2);
  const positional = argv.filter((a) => !a.startsWith("--"));
  const flags = argv.filter((a) => a.startsWith("--"));
  const flag = (n: string) => flags.find((f) => f.startsWith(`--${n}=`))?.slice(n.length + 3) ?? null;
  const has = (n: string) => flags.includes(`--${n}`);

  const pattern = positional[0];
  const allConcept = flag("all-concept");
  const concept = flag("concept");
  const force = has("force");
  const dryRun = has("dry-run");
  if ((!pattern && !allConcept) || (pattern && allConcept) || (allConcept && force)) {
    console.error('Usage: seed-core-bodies.ts "<jurisdiction>" [--concept=city] [options]  |  --all-concept=<code> [--dry-run]');
    process.exit(1);
  }

  const pool = getPool();
  const jurisdictions = (
    await pool.query<Jur>(
      `select j.id, j.name, tc.code as concept, j.website
         from jurisdictions j join type_concepts tc on tc.id = j.concept_id
        where ${allConcept ? "tc.code = $1" : "j.name ilike $1 and ($2::text is null or tc.code = $2)"}
        order by j.name`,
      allConcept ? [allConcept] : [`%${pattern}%`, concept],
    )
  ).rows;

  if (!allConcept) {
    const exact = jurisdictions.filter((j) => j.name.toLowerCase() === pattern.toLowerCase());
    const pick = exact.length ? exact : jurisdictions;
    if (pick.length !== 1) {
      console.error(pick.length === 0 ? `No jurisdiction matching "${pattern}"` : `"${pattern}" is ambiguous — add --concept=<code>:`);
      for (const j of pick) console.error(`  ${j.name} [${j.concept}] (${j.id})`);
      await pool.end();
      process.exit(1);
    }
    jurisdictions.splice(0, jurisdictions.length, pick[0]);
  }

  const slots = [
    { key: "executive", category: "chief_executive", skip: has("no-executive"), website: flag("executive-url") },
    { key: "governing", category: "official_elected", skip: has("no-governing"), website: flag("governing-url") },
  ] as const;
  for (const s of slots) {
    if (s.website && !/^https?:\/\//i.test(s.website)) {
      console.error(`--${s.key}-url must be a full http(s) URL, got "${s.website}"`);
      await pool.end();
      process.exit(1);
    }
  }

  let created = 0;
  let adopted = 0;
  let skipped = 0;
  for (const j of jurisdictions) {
    for (const slot of slots) {
      if (slot.skip) continue;
      const name = flag(slot.key) ?? DEFAULTS[j.concept]?.[slot.key];
      if (!name) {
        console.warn(`  ${j.name} [${j.concept}]: no default ${slot.key} name for this concept — pass --${slot.key}="…"`);
        continue;
      }
      const categoryId = await getBodyCategoryId(pool, slot.category);
      // An existing body is recognised by its website when a URL was given
      // (the URL is the identity, the title is only a label), else by name.
      const { rows: topLevel } = await pool.query<{
        id: string;
        name: string;
        website: string | null;
        category_id: number;
        is_governmental: boolean;
      }>(
        `select id, name, website, category_id, is_governmental from bodies
          where jurisdiction_id = $1 and parent_body_id is null`,
        [j.id],
      );
      const wanted = slot.website ? normalizeUrl(slot.website) : null;
      const existing = topLevel.filter((b) =>
        wanted ? b.website !== null && normalizeUrl(b.website) === wanted : b.name.trim().toLowerCase() === name.trim().toLowerCase(),
      );
      // Mirrors geoPayload's slots: the chief-executive section is any
      // top-level chief_executive body; the governing section is any top-level
      // governmental body that isn't one.
      const { rows: filled } = await pool.query(
        `select 1 from bodies b join body_categories bc on bc.id = b.category_id
          where b.jurisdiction_id = $1 and b.parent_body_id is null
            and ($2 = 'chief_executive' and bc.code = 'chief_executive'
              or $2 <> 'chief_executive' and b.is_governmental and bc.code <> 'chief_executive')`,
        [j.id, slot.category],
      );

      const same = existing[0];
      if (force && same) {
        if (same.category_id === categoryId && same.is_governmental) {
          skipped++;
          continue;
        }
        console.log(`  ${j.name}: adopt "${same.name}" as ${slot.category}${dryRun ? " (dry run)" : ""}`);
        if (!dryRun) {
          await pool.query(`update bodies set category_id = $2, is_governmental = true where id = $1`, [same.id, categoryId]);
        }
        adopted++;
        continue;
      }
      if (filled.length > 0 || same) {
        skipped++;
        continue;
      }
      console.log(`  ${j.name}: create "${name}" as ${slot.category}${dryRun ? " (dry run)" : ""}`);
      if (!dryRun) {
        await upsertBodyByName(pool, {
          jurisdictionId: j.id,
          categoryId,
          name,
          isGovernmental: true,
          website: slot.website,
        });
      }
      created++;
    }
  }

  console.log(`${dryRun ? "[dry run] would create" : "created"} ${created}, adopted ${adopted}, skipped ${skipped} already-filled slot(s)`);
  await pool.end();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
