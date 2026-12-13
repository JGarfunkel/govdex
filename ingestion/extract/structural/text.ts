// Structural extraction of body text (mission, goals) from headed sections and
// inline labels. Pure; takes a parsed Page. See member-extraction-plan.md §20.2.
import { labelKey, type Block, type Section } from "./dom";
import type { FacetStatus, Outcome, Page } from "./types";
import { normalize } from "../validate";

export interface TextCandidate {
  kind: string;
  text: string; // verbatim; list items one per line
  label_on_page: string;
  scope: "this_body" | "parent_or_jurisdiction" | "unclear";
  confidence: number;
  selector: string;
  flags: string[];
}

const MAX_GOAL_ITEMS = 25;

// label sets, matched on labelKey()
const STRONG_MISSION = [
  "mission", "mission statement", "purpose", "charge", "purpose statement", "statement of purpose",
  "purpose and function", "purpose & function", "mission and purpose", "mission & purpose", "mission and vision",
  "mission & vision", "vision and mission", "vision & mission", "mission and values", "mission & values",
];
// "Overview" / "About" sections are the body's own description of itself and count as mission
// text, nearly as good as an explicit Mission heading (decided: they are settled, not sent to
// the model). They rank below an explicit Mission/Purpose heading and below inline labels
// when a page has both. Deliberately not here: "Responsibilities"/"Duties" (often statute lists).
const OVERVIEW_MISSION = ["about", "about us", "overview", "what we do", "role", "function", "functions"];
const STRONG_GOALS = [
  "goals", "objectives", "goals and objectives", "goals & objectives", "board goals", "committee goals",
  "priorities", "strategic goals", "strategic priorities", "aims", "goals and priorities", "goals & priorities",
];
// headings that carry both: leading prose is mission, a list is goals
const BOTH = [
  "mission and goals", "mission & goals", "mission goals and objectives", "mission goals & objectives",
  "mission and objectives", "mission & objectives", "purpose and goals", "purpose & goals", "goals and mission",
];

// "The mission of the Board of Architectural Review is to preserve..." (a sentence, not a label)
const MISSION_SENTENCE = /^(?:the\s+)?(?:mission|purpose)\s+of\s+(?:the\s+)?[^.]{3,120}?\s+is\s+to\b/i;

const INLINE = /^(mission statement|mission|purpose|goals|objectives|priorities)\s*[:–—-]\s*(\S.*)$/i;

// weak = an Overview/About-style heading (lower confidence, otherwise treated like mission)
type Match = { kind: "mission" | "goals" | "both"; weak: boolean; named?: boolean };

const NAME_STOP = new Set(["the", "of", "and", "&"]);
const nameTokens = (s: string) => normalize(s).replace(/[^a-z0-9 ]+/g, " ").split(/\s+/).filter((t) => t && !NAME_STOP.has(t)).join(" ");

function classify(heading: string, extra: Page["profile"], bodyName = ""): Match | null {
  const k = labelKey(heading);
  // A section headed with the body's own name ("Conservation Advisory Council", often after the
  // roster and links) is the body describing itself: an About section.
  if (bodyName && nameTokens(heading) === nameTokens(bodyName)) return { kind: "mission", weak: true, named: true };
  const extraFor = (name: "mission" | "goals") => (extra?.headings?.[name] ?? []).map(labelKey);
  if (BOTH.includes(k)) return { kind: "both", weak: false };
  if (STRONG_MISSION.includes(k) || extraFor("mission").includes(k)) return { kind: "mission", weak: false };
  if (STRONG_GOALS.includes(k) || extraFor("goals").includes(k)) return { kind: "goals", weak: false };
  if (OVERVIEW_MISSION.includes(k) || /^about (the )?[a-z &'-]{3,60}$/.test(k)) return { kind: "mission", weak: true };
  return null;
}

function textBlocks(sec: Section): Block[] {
  // paragraphs and lists up to the first table/dl (those mean the section is something else)
  const out: Block[] = [];
  for (const b of sec.blocks) {
    if (b.kind === "table" || b.kind === "dl") break;
    if (b.aside) continue; // sidebar boxes ("What's new") are not the body's text
    out.push(b);
  }
  return out;
}

const listText = (b: Extract<Block, { kind: "list" }>) =>
  b.items.map((i) => "  ".repeat(i.depth) + i.text).join("\n");

function scopeFor(page: Page, bodyName: string, heading: string | null): TextCandidate["scope"] {
  const bn = normalize(bodyName).replace(/^(the|town of|village of|city of) /, "");
  const here = normalize(`${page.title} ${page.h1}`);
  if (bn && here.includes(bn)) return "this_body";
  if (heading && /\b(town|village|city|county|district|municipality)\b/i.test(heading) && !normalize(heading).includes(bn)) {
    return "parent_or_jurisdiction";
  }
  return "unclear";
}

export function extractText(
  page: Page,
  bodyName: string,
  kinds: Map<string, { maxChars: number }>,
): Outcome<TextCandidate> & { kindStatus: Record<string, FacetStatus>; hints: Record<string, string> } {
  const notes: string[] = [];
  const want = (k: string) => kinds.has(k);
  const found: TextCandidate[] = [];
  const signal = new Set<string>();
  const strongMission = page.sections.some((s) => s.heading && classify(s.heading.text, page.profile, bodyName)?.kind === "mission" && !classify(s.heading.text, page.profile, bodyName)!.weak);

  const add = (c: Omit<TextCandidate, "scope"> & { heading: string | null }) => {
    const { heading, ...rest } = c;
    const max = kinds.get(rest.kind)?.maxChars ?? 1500;
    let text = rest.text;
    const flags = [...rest.flags];
    if (text.length > max && rest.kind !== "goals") {
      // too long: only the first paragraph, flagged
      text = text.split("\n")[0];
      flags.push("truncated_to_first");
    }
    if (text.length > max || text.length < 20) {
      notes.push(`${rest.kind}: "${heading ?? rest.label_on_page}" skipped (length ${text.length})`);
      return;
    }
    found.push({ ...rest, text, flags, scope: scopeFor(page, bodyName, heading) });
  };

  for (const sec of page.sections) {
    // ---- headed sections
    if (sec.heading) {
      const m = classify(sec.heading.text, page.profile, bodyName);
      if (m?.named && sec.heading.level === 1) continue; // the page title itself, not a section
      if (m && m.weak && strongMission) continue; // an Overview/About section is skipped when the page has an explicit Mission/Purpose heading
      if (m) {
        for (const k of m.kind === "both" ? ["mission", "goals"] : [m.kind]) signal.add(k);
        const blocks = textBlocks(sec);
        // Contact lines ("Contact the Chair at x@y.gov") end many About sections; they are not body text.
        const CONTACT = /@|\(\d{3}\)\s*\d{3}|\d{3}[-.]\d{3}[-.]\d{4}|^\s*(?:contact|call|email|e-mail)\b/i;
        const paras = blocks.filter((b): b is Extract<Block, { kind: "para" }> => b.kind === "para" && !CONTACT.test(b.text));
        const lists = blocks.filter((b): b is Extract<Block, { kind: "list" }> => b.kind === "list");
        const sel = sec.heading.sel;
        const label = sec.heading.text;
        const base = { label_on_page: label, selector: sel, heading: label };
        const conf = m.weak ? 0.8 : 0.9;
        const flags = m.named ? ["label:body-name"] : m.weak ? [`label:${labelKey(sec.heading.text)}`] : [];

        const missionFrom = (usePara: typeof paras, useLists: typeof lists) => {
          const lines = [...usePara.filter((p) => p.text.length >= 15 || usePara.length === 1).map((p) => p.text), ...useLists.map(listText)];
          return lines.join("\n");
        };

        if (m.kind === "both") {
          if (want("mission") && paras.length) add({ ...base, kind: "mission", text: missionFrom(paras, []), confidence: conf, flags: [...flags, "split_from_combined"] });
          if (want("goals") && lists.length) add({ ...base, kind: "goals", text: listText(lists[0]), confidence: conf, flags: [...flags, "split_from_combined"] });
        } else if (m.named && !(paras[0] && paras[0].text.length >= 60 && /[.!?]/.test(paras[0].text))) {
          // A body-name heading is only an About section when it opens with prose; otherwise it is a
          // page title over contact boilerplate ("Link: …", "Physical Address").
          notes.push(`mission: body-name heading "${label}" does not open with prose; skipped`);
        } else if (m.kind === "mission" && want("mission")) {
          // A bare Mission heading followed by a list keeps the list as part of the mission.
          const text = missionFrom(paras, lists);
          if (text) add({ ...base, kind: "mission", text, confidence: conf, flags });
          else notes.push(`mission: heading "${label}" has no text blocks`);
        } else if (m.kind === "goals" && want("goals")) {
          if (lists.length) {
            const items = lists[0].items.length;
            if (items > MAX_GOAL_ITEMS) notes.push(`goals: "${label}" list has ${items} items (> ${MAX_GOAL_ITEMS}); skipped`);
            else add({ ...base, kind: "goals", text: listText(lists[0]), confidence: conf, flags });
          } else if (paras.length) {
            add({ ...base, kind: "goals", text: paras.map((p) => p.text).join("\n"), confidence: conf, flags: [...flags, "prose_goals"] });
          } else notes.push(`goals: heading "${label}" has no text blocks`);
        }
      }
    }

    // ---- inline labels: "Purpose: To hear complaints...", "Our Goals - ..."
    for (const b of sec.blocks) {
      if (b.kind !== "para" || b.aside) continue;
      if (want("mission") && MISSION_SENTENCE.test(b.text)) {
        signal.add("mission");
        add({ kind: "mission", text: b.text, label_on_page: "(sentence)", selector: b.sel, heading: sec.heading?.text ?? null, confidence: 0.8, flags: ["mission_sentence"] });
        continue;
      }
      const m = INLINE.exec(b.text);
      if (!m) continue;
      const k = labelKey(m[1]);
      const kind = STRONG_GOALS.includes(k) ? "goals" : "mission";
      if (!want(kind)) continue;
      signal.add(kind);
      add({ kind, text: m[2].trim(), label_on_page: m[1], selector: b.sel, heading: sec.heading?.text ?? null, confidence: 0.85, flags: ["inline_label"] });
    }
  }

  // One candidate per kind: strongest label first, then nearest the top (already in order).
  const best = new Map<string, TextCandidate>();
  for (const c of found) {
    const cur = best.get(c.kind);
    if (!cur || c.confidence > cur.confidence) best.set(c.kind, c);
    else if (cur && c.confidence === cur.confidence) notes.push(`${c.kind}: also found under "${c.label_on_page}" (kept first)`);
  }
  const items = [...best.values()];
  // An opening paragraph with no heading at all (directly under the page title), when the page has
  // no mission signal: not trusted by the rules, but worth asking the model to confirm it is the
  // body's own description. It travels to the model as a hint, never as a proposal.
  const hints: Record<string, string> = {};
  if (want("mission") && !signal.has("mission")) {
    const lead = leadParagraph(page);
    if (lead) {
      signal.add("mission");
      hints.mission = lead;
      notes.push("mission: unlabeled opening paragraph found; model asked to confirm it is an About/mission passage");
    }
  }

  // Status per asked kind. A kind with no signal is "empty" (never "checked, none").
  const kindStatus: Record<string, FacetStatus> = {};
  for (const k of kinds.keys()) {
    const it = items.find((i) => i.kind === k);
    kindStatus[k] = it ? "settled" : signal.has(k) ? "unsettled" : "empty";
  }
  const status: FacetStatus = Object.values(kindStatus).includes("unsettled")
    ? "unsettled"
    : items.length
      ? "settled"
      : "empty";
  return { status, items, notes, kindStatus, hints };
}

const LEAD_MIN = 80;
const LEAD_MAX = 1500;

/** First prose paragraph under the page's own title heading (h1, else the first h2), if any. */
export function leadParagraph(page: Page): string | null {
  const sec =
    page.sections.find((s) => s.heading?.level === 1 && s.blocks.length) ??
    page.sections.find((s) => s.heading?.level === 2 && s.blocks.length);
  const first = sec?.blocks.find((b) => !b.aside);
  if (!first || first.kind !== "para") return null;
  const t = first.text;
  if (t.length < LEAD_MIN || !/[.!?]["')”]?(\s|$)/.test(t)) return null; // needs to read like prose
  if ((t.match(/@|\(\d{3}\)|\d{3}[-.]\d{3}[-.]\d{4}/g) ?? []).length >= 2) return null; // contact block
  return t.slice(0, LEAD_MAX);
}
