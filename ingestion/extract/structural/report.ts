// Run the structural extractors over the spider's page cache and print what they
// find, so layouts/CMS clusters can be seen and profiles chosen by frequency
// (plan §20.7). No network, no DB, no model.
//
//   npx tsx ingestion/extract/structural/report.ts [--filter <url-substring>] [--facet members|text|schedule] [--verbose]
import "dotenv/config";
import { listCachedPages, readCachedPage } from "../../spider/cache";
import { getPool } from "@govdex/db";
import { advisoryBodies, cacheByKey, resolveFromCache, urlKey, type ScopedBody } from "./scope";
import { reduceHtml } from "../reduce";
import { normalize, validateMember, validateSchedule, validateText } from "../validate";
import { buildPage, extractMembers, extractSchedule, extractText } from "./index";

const argv = process.argv.slice(2);
const get = (f: string) => (argv.includes(f) ? argv[argv.indexOf(f) + 1] : undefined);
const filter = get("--filter");
const only = get("--facet");
const verbose = argv.includes("--verbose");
const kinds = new Map([["mission", { maxChars: 1500 }], ["goals", { maxChars: 2500 }]]);

const tally: Record<string, Record<string, number>> = { members: {}, text: {}, schedule: {} };
const bump = (f: string, k: string) => (tally[f][k] = (tally[f][k] ?? 0) + 1);
let pages = 0;
const profiles: Record<string, number> = {};

// Only pages the database recognizes as advisory boards are analyzed (see scope.ts).
const scoped = new Map<string, ScopedBody>((await advisoryBodies()).map((b) => [urlKey(b.website), b]));
let outOfScope = 0;
const cache = cacheByKey();
let followedCount = 0, stubUncachedCount = 0;

for (const e of listCachedPages()) {
  const sb = scoped.get(urlKey(e.url));
  if (!sb) { outOfScope++; continue; }
  if (filter && !e.url.includes(filter)) continue;
  let html: string;
  try { html = readCachedPage(e); } catch { continue; }
  const res = resolveFromCache(html, e.url, sb.name, cache);
  html = res.html;
  if (res.followed) { followedCount++; console.log(`${e.url}\n  stub -> followed "${res.followed.text}" -> ${res.url}`); }
  if (res.stubUncached) { stubUncachedCount++; console.log(`${e.url}\n  STUB: links to ${res.stubUncached.url} (not cached)`); }
  const reduced = reduceHtml(html);
  if (reduced.needsBrowser) { bump("members", "needs_browser"); continue; }
  pages++;
  const page = buildPage(html);
  profiles[page.profile?.id ?? "(none)"] = (profiles[page.profile?.id ?? "(none)"] ?? 0) + 1;
  const src = normalize(reduced.text);
  const bodyName = sb.name;
  const lines: string[] = [];

  if (!only || only === "members") {
    const m = extractMembers(page);
    const ok = m.items.filter((c) => validateMember({ ...c }, src).ok);
    const rate = m.items.length ? ok.length / m.items.length : 0;
    const status = m.status === "settled" && rate < 0.7 ? "unsettled" : m.status;
    bump("members", status);
    if (status !== "empty") lines.push(`  members ${status}: ${ok.length}/${m.items.length} valid ${m.items[0]?.layout ?? ""} ` + ok.slice(0, verbose ? 99 : 3).map((c) => `${c.full_name}${c.title ? " — " + c.title : ""}`).join("; ") + ` ${m.notes.join(" ")}`);
    if (verbose) for (const c of m.items.filter((c) => !validateMember({ ...c }, src).ok)) lines.push(`    invalid: ${c.name_raw} :: ${validateMember({ ...c }, src).reasons.join(",")}`);
  }
  if (!only || only === "text") {
    const t = extractText(page, bodyName, kinds);
    for (const k of kinds.keys()) bump("text", `${k}:${t.kindStatus[k]}`);
    for (const c of t.items) {
      const v = validateText({ ...c }, src, kinds, { perLine: true });
      bump("text", v.ok ? "valid" : "INVALID");
      lines.push(`  ${c.kind} [${c.flags.join(",")}] ${c.scope} ${v.ok ? "" : "REJECT " + v.reasons.join(",")}: ${c.text.replace(/\n/g, " ⏎ ").slice(0, verbose ? 600 : 110)}`);
    }
    if (verbose) t.notes.forEach((n) => lines.push("  note: " + n));
  }
  if (!only || only === "schedule") {
    const s = extractSchedule(page);
    bump("schedule", s.status);
    for (const c of s.items) {
      const v = validateSchedule({ ...c }, src, null);
      lines.push(`  schedule ${v.ok ? "" : "REJECT " + v.reasons.join(",")}: ${c.schedule_text.slice(0, 160)}${c.location_text ? " @ " + c.location_text : ""}`);
    }
  }
  if (lines.length) console.log(`${e.url}\n${lines.join("\n")}`);
}
console.log(`\nstub pages followed: ${followedCount}; stub pages whose target is not cached: ${stubUncachedCount}`);
console.log(`${pages} advisory-board pages (excluding needs_browser); ${outOfScope} cached pages skipped as not advisory boards; ${scoped.size} advisory bodies with a website`);
await getPool().end();
console.log("profiles:", profiles);
console.log(JSON.stringify(tally, null, 1));
