// Structural extraction of a body's recurring meeting pattern (text only, per plan
// §15/§20.3). Finds candidate SENTENCES (or labeled rows) by lexical pattern; the
// verbatim sentence becomes schedule_text. No weekday/ordinal/time parsing.
import { labelKey } from "./dom";
import type { Outcome, Page } from "./types";

export interface ScheduleCandidate {
  meeting_type: string;
  schedule_text: string;
  location_text: string | null;
  exceptions_text: string | null;
  as_of_text: string | null;
  evidence_text: string;
  confidence: number;
  selector: string;
  flags: string[];
}

const WEEKDAY = "(?:mon|tues?|wed(?:nes)?|thu(?:rs?)?|fri|sat(?:ur)?|sun)(?:day)?s?\\b\\.?";
const ORDINAL = "(?:first|second|third|fourth|fifth|last|1st|2nd|3rd|4th|5th)";
const WEEKDAY_RE = new RegExp(`\\b${WEEKDAY}`, "i");
// "second Thursday", "1st and 3rd Mondays", "every Tuesday", "Mondays", "weekly", "monthly"
const PATTERN_RE = new RegExp(
  `\\b(?:${ORDINAL}(?:\\s*(?:,|and|&|or)\\s*${ORDINAL})*\\s+${WEEKDAY}|(?:every|each|alternate)\\s+(?:other\\s+)?${WEEKDAY}|(?:every|each)\\s+(?:other\\s+)?(?:week|month)|(?:weekly|bi-?weekly|monthly|quarterly))`,
  "i",
);
const MEETS_RE = /\b(meets?|meeting\b[^.]{0,40}\b(?:is|are|will be)\s+held|(?:is|are)\s+held|held\s+on|convenes?)\b/i;
// Sentences about deadlines, submissions or classes mention weekdays without being meeting patterns.
const NEG_RE = /\b(deadline|submitted|submission|submit|agendas?\s+(?:are|will)|prepared|training|classes|class\b|registration|pick-?up|collection)\b/i;
const TIME_RE = /\b\d{1,2}(?::\d{2})?\s*(?:a\.?m\.?|p\.?m\.?)|\bnoon\b|\b\d{1,2}:\d{2}\b/i;
const EXCEPT_RE = /\b(no meetings?|except|unless|will not meet|not held|cancel(?:l?ed)?|summer recess|dark in)\b/i;
const YEAR_RE = /\b20\d{2}\b/;
const SCHEDULE_HEADINGS = ["meetings", "meeting schedule", "meeting information", "meeting dates", "meeting times", "when", "schedule", "meeting time"];

/** Split on sentence ends, but not inside "p.m.", "a.m." or "Dr." style abbreviations. ("St." is not guarded: a location sentence ending "Main St." is more common than "St. Mary".) */
function sentences(text: string): string[] {
  const guarded = text.replace(/\b([ap])\.m\./gi, "$1\u0001m\u0001").replace(/\b(Mt|Dr|Mr|Mrs|Ms|No)\./g, "$1\u0001");
  return guarded
    .split(/(?<=[.!?])\s+(?=[A-Z])|\n+/)
    .map((s) => s.replace(/\u0001/g, ".").trim())
    .filter(Boolean);
}

function typeOf(s: string): string {
  if (/work sessions?/i.test(s)) return "work_session";
  if (/public hearings?/i.test(s)) return "public_hearing";
  if (/special meetings?/i.test(s)) return "special";
  if (/\bcommittee\b/i.test(s) && !/\bregular\b/i.test(s)) return "committee";
  return "regular";
}

function locationOf(s: string): string | null {
  // only from the same sentence, after the weekday/time part: "... at 7:30 PM in the Town Hall, 123 Main St."
  const m = /\b(?:in|at)\s+((?:the\s+)?[A-Z][^.;]{4,110})$/.exec(s.replace(/[.!]+$/, ""));
  if (!m) return null;
  const loc = m[1].trim();
  return TIME_RE.test(loc) ? null : loc; // "at 7:30 PM" is a time, not a place
}

function consider(text: string, sel: string, heading: string | null, inMeetingsSection: boolean, out: ScheduleCandidate[]): boolean {
  let signal = false;
  const sents = sentences(text);
  for (let i = 0; i < sents.length; i++) {
    const s = sents[i];
    if (s.length > 400) continue;
    const hasDay = WEEKDAY_RE.test(s);
    const pattern = PATTERN_RE.test(s);
    // Requires a weekday plus either a recurring-phrase, or "meets/held" language (in or out of a Meetings section).
    const meets = MEETS_RE.test(s);
    // "meets ... <weekday>" anywhere; or, inside a Meetings section, a bare pattern/time phrase.
    if (!hasDay || !(meets || (inMeetingsSection && (pattern || TIME_RE.test(s)) && !NEG_RE.test(s)))) continue;
    if (!meets && NEG_RE.test(s)) continue;
    signal = true;
    const exc = sents.slice(i + 1, i + 3).find((x) => EXCEPT_RE.test(x));
    const yearSource = YEAR_RE.test(s) ? s : heading && YEAR_RE.test(heading) ? heading : null;
    out.push({
      meeting_type: typeOf(s),
      schedule_text: s,
      location_text: locationOf(s),
      exceptions_text: exc ?? null,
      as_of_text: yearSource,
      evidence_text: text.length <= 400 ? text : s,
      confidence: pattern && inMeetingsSection ? 0.9 : pattern ? 0.8 : 0.65,
      selector: sel,
      flags: [],
    });
  }
  return signal;
}

export function extractSchedule(page: Page): Outcome<ScheduleCandidate> {
  const items: ScheduleCandidate[] = [];
  const notes: string[] = [];
  let signal = false;
  const extraHeads = (page.profile?.headings?.schedule ?? []).map(labelKey);
  const heads = new Set([...SCHEDULE_HEADINGS, ...extraHeads]);

  for (const sec of page.sections) {
    const inMeetings = !!sec.heading && heads.has(labelKey(sec.heading.text));
    const heading = sec.heading?.text ?? null;
    for (const b of sec.blocks) {
      const texts: Array<{ t: string; sel: string }> = [];
      if (b.kind === "para") texts.push({ t: b.text, sel: b.sel });
      else if (b.kind === "list") b.items.forEach((i) => texts.push({ t: i.text, sel: b.sel }));
      else if (b.kind === "dl") {
        // Term: Meetings / When / Where  -> "<def>" ; keep the definition as the sentence source
        for (const p of b.pairs) if (heads.has(labelKey(p.term))) texts.push({ t: p.def, sel: b.sel });
      }
      for (const x of texts) if (consider(x.t, x.sel, heading, inMeetings, items)) signal = true;
    }
  }

  // Dedupe identical sentences (sidebars repeat).
  const seen = new Set<string>();
  const uniq = items.filter((i) => (seen.has(i.schedule_text) ? false : (seen.add(i.schedule_text), true)));
  if (uniq.length < items.length) notes.push(`schedule: ${items.length - uniq.length} duplicate sentence(s) dropped`);
  return { status: uniq.length ? "settled" : signal ? "unsettled" : "empty", items: uniq, notes };
}

