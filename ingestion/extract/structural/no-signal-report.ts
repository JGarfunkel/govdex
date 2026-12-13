// Write a Markdown page listing cached pages where the structural rules found NO
// signal, so they can be eyeballed for misses (plan §20.7: "misses by layout").
//
//   npx tsx ingestion/extract/structural/no-signal-report.ts [--out data/govdex/extract-no-signal.md]
import "dotenv/config";
import fs from "node:fs";
import path from "node:path";
import { listCachedPages, readCachedPage } from "../../spider/cache";
import { getPool } from "@govdex/db";
import { advisoryBodies, cacheByKey, resolveFromCache, urlKey, type ScopedBody } from "./scope";
import { reduceHtml, MIN_USEFUL_CHARS } from "../reduce";
import { buildPage, extractMembers, extractSchedule, extractText } from "./index";

const argv = process.argv.slice(2);
const out = argv.includes("--out") ? argv[argv.indexOf("--out") + 1] : "data/govdex/extract-no-signal.md";
const kinds = new Map([["mission", { maxChars: 1500 }], ["goals", { maxChars: 2500 }]]);
const esc = (s: string) => s.replace(/\|/g, "\\|").replace(/\s+/g, " ").trim();

interface Row { body: string; jur: string; hint: boolean; url: string; title: string; chars: number; profile: string; heads: string[]; members: boolean; mission: boolean; goals: boolean; schedule: boolean; snippet: string }
const rows: Row[] = [];
const shells: string[] = [];

const scoped = new Map<string, ScopedBody>((await advisoryBodies()).map((b) => [urlKey(b.website), b]));
const seen = new Set<string>();
let outOfScope = 0;
const cache = cacheByKey();
const followed: string[] = [];
const stubs: string[] = [];

for (const e of listCachedPages()) {
  const sb = scoped.get(urlKey(e.url));
  if (!sb) { outOfScope++; continue; }
  seen.add(urlKey(e.url));
  let html: string;
  try { html = readCachedPage(e); } catch { continue; }
  const res = resolveFromCache(html, e.url, sb.name, cache);
  html = res.html;
  if (res.followed) followed.push(`- [${esc(sb.name)}](${e.url}) → [${esc(res.followed.text)}](${res.url})`);
  if (res.stubUncached) stubs.push(`- [${esc(sb.name)}](${e.url}) → ${res.stubUncached.url} (not cached)`);
  const r = reduceHtml(html);
  if (r.text.length < MIN_USEFUL_CHARS) { shells.push(e.url); continue; }
  const page = buildPage(html);
  const m = extractMembers(page);
  const t = extractText(page, sb.name, kinds);
  const s = extractSchedule(page);
  rows.push({
    body: sb.name, jur: sb.jurisdiction, hint: !!t.hints.mission,
    url: res.url,
    title: page.title.slice(0, 80),
    chars: r.text.length,
    profile: page.profile?.id ?? "-",
    heads: page.sections.map((x) => x.heading?.text).filter((x): x is string => !!x).slice(0, 14),
    members: m.status !== "empty",
    mission: t.kindStatus.mission !== "empty",
    goals: t.kindStatus.goals !== "empty",
    schedule: s.status !== "empty",
    snippet: r.text.replace(/^TITLE:.*\n/, "").replace(/\s+/g, " ").slice(0, 220),
  });
}

const none = rows.filter((r) => !r.members && !r.mission && !r.schedule); // goals is rare; not a "signal" for this view
const lines: string[] = [];
lines.push("# Pages with no structural signal", "");
lines.push(`Generated ${new Date().toISOString().slice(0, 10)} from the spider page cache, **advisory boards only** (bodies in the database with category 'advisory' and a website: ${scoped.size}). ${rows.length} usable cached pages (+ ${shells.length} JS shells/short pages; ${outOfScope} other cached pages are not advisory boards and were ignored).`, "");
lines.push("A page has *no signal* for a facet when the rules saw nothing to extract: no members heading over a list/table, no mission/goals/overview heading or label, no weekday meeting phrase. These are the places a miss could hide.", "");
lines.push("| Facet | pages with no signal |", "|---|---|");
lines.push(`| all of members, mission, schedule | ${none.length} |`);
lines.push(`| members | ${rows.filter((r) => !r.members).length} |`);
lines.push(`| mission | ${rows.filter((r) => !r.mission).length} |`);
lines.push(`| goals | ${rows.filter((r) => !r.goals).length} |`);
lines.push(`| schedule | ${rows.filter((r) => !r.schedule).length} |`, "");

lines.push(`## No signal on members, mission or schedule (${none.length})`, "");
lines.push("Headings are what the rules saw on the page (first 14). Every page here is a body the database calls an advisory board, so each one is a possible miss (or a body whose page is just a stub / link to elsewhere).", "");
for (const r of none.sort((a, b) => a.url.localeCompare(b.url))) {
  lines.push(`### [${esc(r.body)}](${r.url}) — ${esc(r.jur)}`);
  lines.push(`${r.chars} chars · profile ${r.profile}${r.hint ? " · unlabeled opening paragraph sent to the model to confirm" : ""}`);
  lines.push(r.heads.length ? `Headings: ${r.heads.map(esc).join(" · ")}` : "Headings: (none)");
  lines.push(`> ${esc(r.snippet)}`, "");
}

const compact = (name: string, pick: (r: Row) => boolean) => {
  const list = rows.filter(pick).sort((a, b) => a.url.localeCompare(b.url));
  lines.push(`## No signal on ${name} (${list.length})`, "");
  for (const r of list) lines.push(`- [${esc(r.body)}](${r.url}) — ${esc(r.jur)}`);
  lines.push("");
};
compact("members only", (r) => !r.members && (r.mission || r.schedule));
compact("mission only", (r) => !r.mission && (r.members || r.schedule));
compact("schedule only", (r) => !r.schedule && (r.members || r.mission));

const uncached = [...scoped.entries()].filter(([k]) => !seen.has(k)).map(([, b]) => b);
lines.push(`## Advisory bodies whose page is not in the cache (${uncached.length})`, "", "No analysis possible until the page is fetched.", "");
for (const b of uncached) lines.push(`- [${esc(b.name)}](${b.website}) — ${esc(b.jurisdiction)}`);
lines.push("");

lines.push(`## Stub pages followed to the real page (${followed.length})`, "", "The body's website was a directory stub whose only content was a link to its real page; the real page was analyzed instead. Consider updating `bodies.website`.", "", ...followed, "");
lines.push(`## Stub pages whose real page is not cached (${stubs.length})`, "", "Fetch these, then re-run.", "", ...stubs, "");

lines.push(`## Skipped: JS shells / too little text (${shells.length})`, "");
for (const u of shells.sort()) lines.push(`- ${u}`);
lines.push("");

fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, lines.join("\n"));
await getPool().end();
console.log(`wrote ${out}: ${none.length} pages with no signal on members/mission/schedule`);
