// backfill-page-cache-to-r2 — push every page in the local disk cache
// (ingestion/spider/cache.ts) up to Cloudflare R2, gzipped. Ongoing fetches
// mirror themselves via savePage()'s write-through; this covers what was
// fetched before that existed, anything written while R2 was unreachable, and
// raw (pre-gzip) objects from the first version of the mirror.
//
// Resumable: each page is HEADed first and skipped if R2 already holds a
// gzipped copy at least as fresh as the local one. Run from the machine that
// has data/govdex/page-cache; R2_* must be in .env.
//
// Usage:
//   npx tsx ingestion/tools/backfill-page-cache-to-r2.ts [--dry-run] [--force]
//                                                        [--limit N] [--concurrency N]
//   --dry-run      report what would upload; touch nothing
//   --force        skip the HEAD check and re-upload everything
//   --limit N      only consider the first N cached pages
//   --concurrency  parallel uploads (default 8)
import "dotenv/config";
import { getCachedPage, headCachedPage, isR2Configured, putCachedPageGzipped } from "@govdex/storage";
import { listCachedPages, readCachedPageGzipped, type CacheEntry } from "../spider/cache";

function argValue(name: string): number | undefined {
  const i = process.argv.indexOf(name);
  if (i === -1) return undefined;
  const n = Number(process.argv[i + 1]);
  if (!Number.isInteger(n) || n < 1) {
    console.error(`${name} needs a positive integer`);
    process.exit(1);
  }
  return n;
}

const dryRun = process.argv.includes("--dry-run");
const force = process.argv.includes("--force");
const limit = argValue("--limit");
const concurrency = argValue("--concurrency") ?? 8;

type Outcome = "uploaded" | "skipped" | "failed";

async function backfillOne(page: CacheEntry): Promise<Outcome> {
  if (!force) {
    const remote = await headCachedPage(page.url);
    // Skip only if R2 has a gzipped copy no older than ours. A raw copy from
    // the pre-gzip mirror gets rewritten; so does a stale one.
    if (remote && remote.gzipped && remote.fetchedAt >= page.fetchedAt) return "skipped";
  }
  if (dryRun) return "uploaded";
  const gz = readCachedPageGzipped(page);
  await putCachedPageGzipped(
    page.url,
    gz,
    {
      jurisdictionId: page.jurisdictionId,
      sourceBodyId: page.sourceBodyId,
      fetchedAt: page.fetchedAt,
      contentType: page.contentType,
    },
    { throwOnError: true },
  );
  return "uploaded";
}

async function main() {
  if (!isR2Configured()) {
    console.error("R2 is not configured — set R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY and R2_BUCKET first.");
    process.exit(1);
  }

  const all = listCachedPages();
  const pages = limit ? all.slice(0, limit) : all;
  console.log(
    `${dryRun ? "[dry run] " : ""}Backfilling ${pages.length} of ${all.length} cached page(s) to R2 (concurrency ${concurrency}${force ? ", force" : ""})...`,
  );

  const counts: Record<Outcome, number> = { uploaded: 0, skipped: 0, failed: 0 };
  const failures: { url: string; error: string }[] = [];
  let next = 0;
  let finished = 0;

  async function worker() {
    while (next < pages.length) {
      const page = pages[next++];
      let outcome: Outcome;
      try {
        outcome = await backfillOne(page);
      } catch (err) {
        outcome = "failed";
        failures.push({ url: page.url, error: err instanceof Error ? err.message : String(err) });
      }
      counts[outcome]++;
      finished++;
      if (outcome === "failed" || finished % 100 === 0 || finished === pages.length) {
        console.log(`  [${finished}/${pages.length}] ${outcome === "failed" ? "FAILED " + page.url : "up " + counts.uploaded + ", skipped " + counts.skipped}`);
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, pages.length) }, worker));

  console.log(
    `\n${dryRun ? "Would upload" : "Uploaded"} ${counts.uploaded}, skipped ${counts.skipped} (already in R2), failed ${counts.failed}.`,
  );
  for (const f of failures.slice(0, 20)) console.log(`  failed: ${f.url} — ${f.error}`);
  if (failures.length > 20) console.log(`  ...and ${failures.length - 20} more`);

  // Spot-check: read a few uploaded pages back through the same path the
  // cloud will use, to catch gzip/encoding problems now rather than later.
  if (!dryRun && counts.uploaded > 0) {
    const sample = pages.filter((_, i) => i % Math.max(1, Math.floor(pages.length / 5)) === 0).slice(0, 5);
    let bad = 0;
    for (const p of sample) {
      const got = await getCachedPage(p.url);
      if (!got || got.html.length === 0) {
        bad++;
        console.log(`  verify FAILED: ${p.url}`);
      }
    }
    console.log(`Verified ${sample.length - bad}/${sample.length} sampled page(s) read back from R2.`);
    if (bad > 0) process.exitCode = 1;
  }

  if (counts.failed > 0) process.exitCode = 1;
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
