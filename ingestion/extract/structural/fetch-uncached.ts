// Fetch the advisory-board pages the spider never cached (the "not in the cache" list in
// data/govdex/extract-no-signal.md), one at a time with a pause between requests.
// politeFetch honors robots.txt, backs a dead host off, and saves each page to the cache.
//
//   npx tsx ingestion/extract/structural/fetch-uncached.ts [--dry-run] [--delay-ms 2000]
import "dotenv/config";
import { advisoryBodies, cacheByKey, urlKey } from "./scope";
import { politeFetch } from "../../spider/fetcher";

const argv = process.argv.slice(2);
const dryRun = argv.includes("--dry-run");
const di = argv.indexOf("--delay-ms");
const delay = di >= 0 ? Number(argv[di + 1]) : 2000;

const cache = cacheByKey();
const todo = (await advisoryBodies()).filter((b) => !cache.has(urlKey(b.website)));
console.log(`${todo.length} advisory bodies with a website not in the cache${dryRun ? " (dry run)" : ""}`);

const tally = { fetched: 0, failed: 0 };
const failed: string[] = [];
for (const [i, b] of todo.entries()) {
  if (dryRun) { console.log(`  ${b.jurisdiction} — ${b.name}: ${b.website}`); continue; }
  const html = await politeFetch(b.website, { sourceBodyId: b.id });
  if (html) { tally.fetched++; console.log(`  [${i + 1}/${todo.length}] ok   ${b.website} (${html.length} chars)`); }
  else { tally.failed++; failed.push(`${b.jurisdiction} — ${b.name}: ${b.website}`); console.log(`  [${i + 1}/${todo.length}] FAIL ${b.website}`); }
  if (i < todo.length - 1) await new Promise((r) => setTimeout(r, delay));
}
if (!dryRun) {
  console.log(`\nfetched ${tally.fetched}, failed/skipped ${tally.failed}`);
  for (const f of failed) console.log(`  not cached: ${f}`);
}
process.exit(0);
