// Extract board members, body text (mission) and meeting schedule from a body's
// web page as PROPOSALS for scribe review. Never writes officials/seats/roles.
//
//   npx tsx ingestion/extract/run.ts --body <uuid> [--url <url>] [--facet members,text,schedule]
//   npx tsx ingestion/extract/run.ts --jurisdiction <uuid> [--limit N]
//     --dry-run     run extraction and print results, store nothing
//     --force       re-run facets already run on this exact page content
//     --facet       members | text | text:<kind> | schedule | all (default all)
//     --extractor   auto (default) | rules | model
//                   auto:  structural rules first; the model only for facets the rules could
//                          not settle (a signal was found but not extractable)
//                   rules: structural only, never calls the model (needs no API key)
//                   model: the model for everything (the pre-structural behavior)
//     --model-on-empty  in auto, also ask the model about facets where the rules found no
//                   signal at all (costs a call on most pages; off by default)
//
// Env: ANTHROPIC_API_KEY (not needed for --extractor rules), EXTRACT_MODEL (default
//      claude-haiku-5-5), EXTRACT_MAX_TOKENS_PER_RUN (0 = unlimited).
import "dotenv/config";
import { pathToFileURL } from "node:url";
import { getPool } from "@govdex/db";
import { politeFetch } from "../spider/fetcher";
import { callTool, extractModel, usageTotals } from "../lib/llm/client";
import { reduceHtml } from "./reduce";
import { buildSystemPrompt, PROMPT_VERSION, type Facet } from "./prompts";
import { anySettled, runRules, RULES_VERSION } from "./rules";
import { findForwardLink } from "./structural/redirect";
import { buildTool } from "./toolSchema";
import { memberRoute } from "./routing";
import {
  dedupeMembers, normalize, onePerKind, rosterSizeWarning, validateMember, validateSchedule, validateText,
  type Member, type BodyText, type Schedule,
} from "./validate";
import {
  currentMembers, departedNames, findSource, hintFor, loadBody, loadJurisdictionBodies, loadTextKinds,
  markFacetsRun, replaceProposals, upsertSource, type BodyRow,
} from "./store";

export interface Args {
  body?: string;
  jurisdiction?: string;
  url?: string;
  facets: Set<Facet>;
  textKinds: Set<string> | null; // null = all
  dryRun: boolean;
  force: boolean;
  limit: number;
  extractor: Extractor;
  modelOnEmpty: boolean;
}

export type Extractor = "auto" | "rules" | "model";

function parseArgs(argv: string[]): Args {
  const get = (f: string) => {
    const i = argv.indexOf(f);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const facets = new Set<Facet>();
  const kinds = new Set<string>();
  let allKinds = true;
  for (const f of (get("--facet") ?? "all").split(",").map((s) => s.trim())) {
    if (f === "all") (["members", "text", "schedule"] as Facet[]).forEach((x) => facets.add(x));
    else if (f === "members" || f === "schedule") facets.add(f);
    else if (f === "text") facets.add("text");
    else if (f.startsWith("text:")) {
      facets.add("text");
      kinds.add(f.slice(5));
      allKinds = false;
    } else throw new Error(`unknown --facet "${f}"`);
  }
  return {
    body: get("--body"),
    jurisdiction: get("--jurisdiction"),
    url: get("--url"),
    facets,
    textKinds: allKinds ? null : kinds,
    dryRun: argv.includes("--dry-run"),
    force: argv.includes("--force"),
    limit: Number(get("--limit") ?? 25),
    extractor: parseExtractor(get("--extractor")),
    modelOnEmpty: argv.includes("--model-on-empty"),
  };
}

function parseExtractor(v: string | undefined): Extractor {
  if (v === undefined) return "auto";
  if (v === "auto" || v === "rules" || v === "model") return v;
  throw new Error(`--extractor must be auto, rules or model (got "${v}")`);
}

// Skip key: a facet is skipped only if this exact page was already run with the same
// prompt version, rules version and extractor settings.
// Candidate passages the rules found without a label (the unheaded paragraph under the page
// title). The model confirms or rejects; whatever it returns is still validated as verbatim.
function leadHints(kinds: Array<{ id: string }>, hints: Record<string, string>): string {
  return kinds
    .filter((k) => hints[k.id])
    .map((k) =>
      `\nCANDIDATE for kind "${k.id}" (an unlabeled paragraph directly under the page title; no heading says what it is). ` +
      `Return it verbatim as kind "${k.id}" only if it is this body's own description of what it is, does or is for ` +
      `(an "About" passage). If it is a news item, meeting log, announcement or anything else, omit the kind:\n<<<\n${hints[k.id]}\n>>>\n`,
    )
    .join("");
}

function statusOf(rules: ReturnType<typeof runRules> | null, f: Facet): string {
  if (!rules) return "unsettled";
  if (f === "members") return rules.members?.status ?? "empty";
  if (f === "schedule") return rules.schedule?.status ?? "empty";
  const st = Object.values(rules.texts?.kindStatus ?? {});
  return st.includes("unsettled") ? "unsettled" : st.includes("settled") ? "settled" : "empty";
}

const token = (f: Facet, a: Pick<Args, "extractor" | "modelOnEmpty">) =>
  `${f}@${PROMPT_VERSION[f]}+${RULES_VERSION}:${a.extractor}${a.modelOnEmpty ? "+empty" : ""}`;

export async function processBody(
  body: BodyRow,
  args: Args,
  allKinds: Awaited<ReturnType<typeof loadTextKinds>>,
  result?: { summary?: string },
) {
  console.log(`\n== ${body.name} (${body.jurisdiction_name}) [${body.category_code}] ${body.id}`);
  let url = args.url ?? body.website;
  if (!url) return console.log("  no URL (bodies.website empty; pass --url)");

  const route = memberRoute(body.category_code);
  let facets = [...args.facets];
  if (facets.includes("members") && !route) {
    console.log(`  members: out of scope for category ${body.category_code}; skipping that facet`);
    facets = facets.filter((f) => f !== "members");
  }
  const kinds = allKinds.filter((k) => !args.textKinds || args.textKinds.has(k.id));
  if (facets.includes("text") && kinds.length === 0) facets = facets.filter((f) => f !== "text");
  if (facets.length === 0) return;

  let html = await politeFetch(url, { jurisdictionId: body.jurisdiction_id, sourceBodyId: body.id });
  if (!html) return console.log(`  could not fetch ${url}`);
  let reduced = reduceHtml(html);

  // Lazy redirect: bodies.website sometimes is a directory stub whose only content is a link
  // to the real page ("Link: <Body Name> Page"). If the rules settle nothing here and such a
  // link exists, analyze the linked page instead (one hop). bodies.website is not changed.
  const fwd = findForwardLink(html, url, body.name);
  if (fwd && !reduced.needsBrowser) {
    const probe = runRules(html, reduced.text, body, { members: true, text: true, schedule: true }, kinds);
    if (!anySettled(probe)) {
      const next = await politeFetch(fwd.url, { jurisdictionId: body.jurisdiction_id, sourceBodyId: body.id });
      if (next) {
        console.log(`  stub page; following "${fwd.text}" -> ${fwd.url}  (consider setting bodies.website to this URL)`);
        url = fwd.url;
        html = next;
        reduced = reduceHtml(html);
      } else console.log(`  stub page links to ${fwd.url} but it could not be fetched`);
    }
  }
  console.log(`  ${url}: ${reduced.text.length} chars${reduced.truncated ? " (truncated)" : ""}`);

  if (reduced.needsBrowser) {
    console.log("  needs_browser: reduced text too short (JS-rendered?); not extracting");
    if (!args.dryRun) await upsertSource(body.id, url, reduced.hash, reduced.text, true);
    return;
  }

  const existing = args.dryRun
    ? await findSource(body.id, url, reduced.hash)
    : await upsertSource(body.id, url, reduced.hash, reduced.text, false);
  if (!args.force && existing) {
    const done = facets.filter((f) => existing.facets.includes(token(f, args)));
    for (const f of done) console.log(`  ${f}: unchanged page + same prompt version; skipped (--force to re-run)`);
    facets = facets.filter((f) => !done.includes(f));
  }
  if (facets.length === 0) return;

  // ---- 1. rules (structural) -------------------------------------------------
  const unseated = route === "membership";
  const rules =
    args.extractor === "model"
      ? null
      : runRules(
          html, reduced.text, body,
          { members: facets.includes("members"), text: facets.includes("text"), schedule: facets.includes("schedule") },
          kinds,
        );
  if (rules) {
    console.log(`  rules${rules.profile ? ` (cms profile: ${rules.profile})` : ""}: ` +
      [rules.members && `members ${rules.members.status}`,
        rules.texts && `text ${Object.entries(rules.texts.kindStatus).map(([k, v]) => `${k} ${v}`).join(", ")}`,
        rules.schedule && `schedule ${rules.schedule.status}`].filter(Boolean).join("; "));
    for (const n of [...(rules.members?.notes ?? []), ...(rules.texts?.notes ?? []), ...(rules.schedule?.notes ?? [])]) {
      console.log(`    note: ${n}`);
    }
  }

  // ---- 2. which facets/kinds need the model -----------------------------------
  // unsettled = a signal was found that the rules could not extract; empty = no signal.
  const wantsModel = (st: string | undefined) => st === "unsettled" || (st === "empty" && args.modelOnEmpty);
  const askMembers = facets.includes("members") && (args.extractor === "model" || wantsModel(rules?.members?.status));
  const askKinds = facets.includes("text")
    ? kinds.filter((k) => args.extractor === "model" || wantsModel(rules?.texts?.kindStatus[k.id]))
    : [];
  const askSchedule = facets.includes("schedule") && (args.extractor === "model" || wantsModel(rules?.schedule?.status));
  const modelFacets: Facet[] = [...(askMembers ? ["members" as const] : []), ...(askKinds.length ? ["text" as const] : []), ...(askSchedule ? ["schedule" as const] : [])];
  if (args.extractor === "rules" && facets.some((f) => !["settled"].includes(statusOf(rules, f)))) {
    console.log("  --extractor rules: the model is not called; unsettled/empty facets yield only what the rules validated");
  }

  let input: Record<string, unknown> = {};
  const model = extractModel();
  if (args.extractor !== "rules" && modelFacets.length) {
    const system = buildSystemPrompt(modelFacets, { unseated });
    const tool = buildTool(modelFacets, { unseated, textKinds: askKinds });
    const user =
      `Body: ${body.name}\nJurisdiction: ${body.jurisdiction_name}\nBody type: ${body.category_code}\n` +
      `Page URL: ${url}\nRequested sections: ${modelFacets.join(", ")}\n` +
      leadHints(askKinds, rules?.texts?.hints ?? {}) +
      `\n--- PAGE TEXT ---\n${reduced.text}`;
    const called = await callTool<Record<string, unknown>>({ model, system, user, tool });
    input = called.input;
    console.log(`  model ${model} for [${modelFacets.join(", ")}]: ${called.usage.inputTokens} in / ${called.usage.outputTokens} out tokens`);
    if (input.notes) console.log(`  note: ${String(input.notes)}`);
  } else if (args.extractor !== "rules") {
    console.log("  model: not needed (rules settled every requested facet, or found no signal)");
  }

  const sourceNorm = normalize(reduced.text);
  const rulesBy = `rules:${RULES_VERSION}${rules?.profile ? ":" + rules.profile : ""}`;
  const out: Parameters<typeof replaceProposals>[2] = {};

  // ---- 3a. members ------------------------------------------------------------
  if (facets.includes("members") && route) {
    let chosen: Array<{ m: Member; extractedBy: string; selector: string | null; flags: string[] }> = [];
    const r = rules?.members;
    if (r && r.status === "settled") {
      chosen = r.items.map((x) => ({ m: x.value, extractedBy: rulesBy, selector: x.selector, flags: x.flags }));
    } else {
      if (askMembers && args.extractor !== "rules") {
        const rawList = Array.isArray(input.members) ? (input.members as never[]) : [];
        const accepted: Member[] = [];
        for (const raw of rawList) {
          const v = validateMember(raw, sourceNorm);
          if (v.ok) accepted.push(v.value!);
          else console.log(`  reject member "${(raw as { name_raw?: string }).name_raw}": ${v.reasons.join("; ")}`);
        }
        chosen = dedupeMembers(accepted).map((m) => ({ m, extractedBy: `model:${model}:${PROMPT_VERSION.members}`, selector: null, flags: [] }));
        if (input.page_is_roster === false) chosen = [];
      }
      // Nothing from the model (or not asked / rules-only): keep what the rules validated, flagged partial.
      if (chosen.length === 0 && r && r.items.length) {
        chosen = r.items.map((x) => ({ m: x.value, extractedBy: rulesBy, selector: x.selector, flags: ["partial_rules_result", ...x.flags] }));
      }
    }
    const members = chosen.map((c) => c.m);
    const current = await currentMembers(body.id, route);
    const pageWarn = askMembers && input.page_is_roster === false ? "model says page is not a roster" : rosterSizeWarning(members.length, route);
    console.log(`  members (${route}): ${members.length}${pageWarn ? `  WARNING: ${pageWarn}` : ""}`);
    out.members = chosen.map((c) => {
      const hint = hintFor(c.m, current);
      const warnings = [...(pageWarn ? [pageWarn] : []), ...c.flags];
      console.log(`    - [${c.extractedBy.split(":")[0]}] ${c.m.full_name}${c.m.title ? ` — ${c.m.title}` : ""}${c.m.appointed_by_text ? ` [${c.m.appointed_by_text}]` : ""}` +
        `${c.m.term_text ? ` (${c.m.term_text})` : ""}  conf ${c.m.confidence.toFixed(2)}  ${hint.diff_hint}`);
      return { m: c.m, route, hint, warnings, extractedBy: c.extractedBy, selector: c.selector };
    });
    const gone = departedNames(members, current);
    if (gone.length) console.log(`    not listed (info only; a scribe ends roles): ${gone.join(", ")}`);
  }

  // ---- 3b. body text (per kind) -----------------------------------------------
  if (facets.includes("text")) {
    const allowed = new Map(kinds.map((k) => [k.id, { maxChars: k.maxChars }]));
    const byKind = new Map<string, { t: BodyText; extractedBy: string; selector: string | null; flags: string[] }>();
    // rules first (settled kinds win; unsettled/weak ones are the fallback if the model returns nothing)
    for (const x of rules?.texts?.items ?? []) {
      byKind.set(x.value.kind, { t: x.value, extractedBy: rulesBy, selector: x.selector, flags: x.flags });
    }
    if (askKinds.length && args.extractor !== "rules") {
      const rawList = Array.isArray(input.texts) ? (input.texts as never[]) : [];
      const asked = new Map(askKinds.map((k) => [k.id, { maxChars: k.maxChars }]));
      const accepted: BodyText[] = [];
      for (const raw of rawList) {
        const v = validateText(raw, sourceNorm, asked);
        if (v.ok) accepted.push(v.value!);
        else console.log(`  reject text: ${v.reasons.join("; ")}`);
      }
      for (const t of onePerKind(accepted)) {
        byKind.set(t.kind, { t, extractedBy: `model:${model}:${PROMPT_VERSION.text}`, selector: null, flags: [] }); // model overrides weak/partial rules
      }
    }
    void allowed;
    out.texts = [...byKind.values()].map(({ t, extractedBy, selector, flags }) => {
      // Ambiguity goes up: non-this_body scope targets the parent body when there is one.
      const up = t.scope !== "this_body" && body.parent_body_id;
      const warnings = [...(t.scope !== "this_body" ? [`scope=${t.scope}`, up ? "targeted to parent body" : "no parent body; kept on this body for scribe"] : []), ...flags];
      console.log(`  text[${t.kind}] [${extractedBy.split(":")[0]}] (${t.scope}) conf ${t.confidence.toFixed(2)}: ${t.text.replace(/\n/g, " / ").slice(0, 160)}${t.text.length > 160 ? "…" : ""}`);
      return { t, targetBodyId: up ? body.parent_body_id! : body.id, warnings, extractedBy, selector };
    });
    if (out.texts.length === 0) console.log("  text: none found");
  }

  // ---- 3c. schedule -----------------------------------------------------------
  if (facets.includes("schedule")) {
    let chosen: Array<{ s: Schedule; extractedBy: string; selector: string | null; warnings: string[] }> = [];
    const r = rules?.schedule;
    if (r && r.status === "settled") {
      chosen = r.items.map((x) => ({ s: x.value, extractedBy: rulesBy, selector: x.selector, warnings: x.flags }));
    } else if (askSchedule && args.extractor !== "rules") {
      const rawList = Array.isArray(input.schedule) ? (input.schedule as never[]) : [];
      for (const raw of rawList) {
        const v = validateSchedule(raw, sourceNorm, body.meeting_cadence);
        if (v.ok) chosen.push({ s: v.value!, extractedBy: `model:${model}:${PROMPT_VERSION.schedule}`, selector: null, warnings: v.warnings });
        else console.log(`  reject schedule: ${v.reasons.join("; ")}`);
      }
    }
    for (const c of chosen) {
      console.log(`  schedule[${c.s.meeting_type}] [${c.extractedBy.split(":")[0]}] ${c.s.diff_hint}${c.s.possibly_stale ? " STALE?" : ""}: ${c.s.schedule_text}` +
        `${c.s.location_text ? ` @ ${c.s.location_text}` : ""}${c.warnings.length ? `  (${c.warnings.join(", ")})` : ""}`);
    }
    if (chosen.length === 0) console.log("  schedule: none found");
    out.schedule = chosen.map((c) => ({ s: c.s, warnings: c.warnings, extractedBy: c.extractedBy, selector: c.selector }));
  }

  if (result) {
    result.summary = `${out.members?.length ?? 0} member(s), ${out.texts?.length ?? 0} text(s), ${out.schedule?.length ?? 0} schedule item(s) proposed`;
  }
  if (args.dryRun) return console.log("  --dry-run: nothing stored");
  const source = existing!;
  await replaceProposals(source.id, body.id, out);
  await markFacetsRun(source.id, facets.map((f) => token(f, args)));
  console.log("  stored as proposals");
}

// Used by the crawl worker after a body crawl: extract proposals for one body.
// Needs ANTHROPIC_API_KEY (callers should check); never throws on a missing URL.
export async function extractBodyById(bodyId: string): Promise<string> {
  const body = await loadBody(bodyId);
  if (!body) return "body not found";
  const args: Args = {
    facets: new Set<Facet>(["members", "text", "schedule"]),
    textKinds: null,
    dryRun: false,
    force: false,
    limit: 1,
    extractor: "auto",
    modelOnEmpty: false,
  };
  const result: { summary?: string } = {};
  await processBody(body, args, await loadTextKinds(), result);
  return result.summary ?? "nothing new to propose (page unchanged, unreachable, or out of scope)";
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!args.body && !args.jurisdiction) throw new Error("pass --body <id> or --jurisdiction <id>");
  if (args.url && !args.body) throw new Error("--url needs --body");

  const textKinds = await loadTextKinds();
  let bodies: BodyRow[];
  if (args.body) {
    const b = await loadBody(args.body);
    if (!b) throw new Error(`no body ${args.body}`);
    bodies = [b];
  } else {
    bodies = (await loadJurisdictionBodies(args.jurisdiction!)).slice(0, args.limit);
  }

  for (const b of bodies) {
    try {
      await processBody(b, args, textKinds);
    } catch (err) {
      console.error(`  FAILED ${b.name}: ${err instanceof Error ? err.message : err}`);
      if (String(err).includes("EXTRACT_MAX_TOKENS_PER_RUN")) break;
    }
  }
  const u = usageTotals();
  console.log(`\nTokens this run: ${u.inputTokens} in / ${u.outputTokens} out`);
  await getPool().end();
}

const isMain = process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url;
if (isMain) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
