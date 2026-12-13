// Deterministic validation of model output, run before anything is stored.
// Everything here is pure. The model's text is only ever accepted if it can be
// found in the page text the model was given (after normalization), which is
// what makes hallucinated names and invented passages structurally impossible
// to store.

export function normalize(s: string): string {
  return s
    .normalize("NFKC")
    .replace(/[\u2018\u2019\u201a\u201b]/g, "'")
    .replace(/[\u201c\u201d\u201e\u201f]/g, '"')
    .replace(/[\u2010-\u2015\u2212]/g, "-")
    .replace(/\u00a0/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

/** True if `needle` occurs in the already-normalized `haystackNorm`. */
export function appears(haystackNorm: string, needle: string | null | undefined): boolean {
  if (!needle) return false;
  const n = normalize(needle);
  return n.length > 0 && haystackNorm.includes(n);
}

export interface Verdict<T> {
  ok: boolean;
  value?: T;
  reasons: string[]; // why rejected (ok=false)
  warnings: string[]; // stored with the proposal (ok=true)
}

const clamp01 = (n: unknown) => (typeof n === "number" && isFinite(n) ? Math.min(1, Math.max(0, n)) : 0);
const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);

// ---------------------------------------------------------------- members

export interface RawMember {
  name_raw?: unknown;
  full_name?: unknown;
  title?: unknown;
  term_text?: unknown;
  appointed_by_text?: unknown;
  email?: unknown;
  evidence_text?: unknown;
  confidence?: unknown;
}

export interface Member {
  name_raw: string;
  full_name: string;
  title: string | null;
  term_text: string | null;
  appointed_by_text: string | null;
  email: string | null;
  evidence_text: string;
  confidence: number;
}

const ROLE_WORDS = new Set([
  "town", "village", "city", "county", "board", "of", "the", "trustees", "trustee", "clerk", "supervisor", "mayor",
  "council", "councilmember", "committee", "commission", "department", "office", "contact", "us", "chair", "chairman",
  "chairperson", "member", "members", "meet", "staff", "hall", "attorney", "administrator", "manager", "legislator",
  "legislature", "executive", "deputy", "director", "planning", "zoning", "appeals", "school", "district", "new", "york",
  "read", "more", "view", "all", "and",
]);
const HONORIFICS = /^(hon\.?|honorable|mr\.?|mrs\.?|ms\.?|miss|dr\.?|rev\.?|esq\.?)$/i;

function nameTokens(name: string): string[] {
  return normalize(name)
    .split(/[\s,]+/)
    .map((t) => t.replace(/^[^a-z0-9]+|[^a-z0-9]+$/g, ""))
    .filter(Boolean);
}

export function validateMember(raw: RawMember, sourceNorm: string): Verdict<Member> {
  const reasons: string[] = [];
  const warnings: string[] = [];
  const name_raw = str(raw.name_raw);
  const full_name = str(raw.full_name);
  const evidence = str(raw.evidence_text);

  if (!name_raw || !full_name || !evidence) {
    return { ok: false, reasons: ["missing name_raw/full_name/evidence_text"], warnings };
  }
  if (evidence.length > 400) reasons.push("evidence_text too long");
  if (!appears(sourceNorm, evidence)) reasons.push("evidence_text not found in source");
  if (!appears(normalize(evidence), name_raw)) reasons.push("name_raw not inside evidence_text");

  const tokens = nameTokens(full_name).filter((t) => !HONORIFICS.test(t));
  if (tokens.length < 2) reasons.push("single-token name");
  // Every name token must be in the page (word-level, so "ann" doesn't match "annual").
  const sourceWords = new Set(sourceNorm.split(/[^a-z0-9'.-]+/).map((w) => w.replace(/^[^a-z0-9]+|[^a-z0-9]+$/g, "")));
  for (const t of tokens) {
    if (!sourceWords.has(t)) {
      reasons.push(`name token "${t}" not in source`);
      break;
    }
  }
  if (tokens.length > 0 && tokens.every((t) => ROLE_WORDS.has(t))) reasons.push("looks like a role/boilerplate, not a person");
  if (reasons.length) return { ok: false, reasons, warnings };

  let email = str(raw.email);
  if (email && !appears(sourceNorm, email)) {
    warnings.push("email not found in source; dropped");
    email = null;
  }
  const verbatim = (label: string, v: unknown): string | null => {
    const s = str(v);
    if (s && !appears(sourceNorm, s)) {
      warnings.push(`${label} not found in source; dropped`);
      return null;
    }
    return s;
  };
  return {
    ok: true,
    reasons,
    warnings,
    value: {
      name_raw,
      full_name,
      title: verbatim("title", raw.title),
      term_text: verbatim("term_text", raw.term_text),
      appointed_by_text: verbatim("appointed_by_text", raw.appointed_by_text),
      email,
      evidence_text: evidence,
      confidence: clamp01(raw.confidence),
    },
  };
}

/** Drop duplicates (same normalized name + title) within a run. */
export function dedupeMembers<T extends { full_name: string; title: string | null }>(items: T[]): T[] {
  const seen = new Set<string>();
  return items.filter((m) => {
    const k = `${normalize(m.full_name)}|${normalize(m.title ?? "")}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

export function rosterSizeWarning(count: number, route: "seat" | "membership"): string | null {
  if (count === 0) return "roster page yielded 0 members";
  if (route === "seat" && count > 15) return `implausibly many members for a seated body (${count})`;
  if (route === "membership" && count > 40) return `implausibly many members (${count})`;
  return null;
}

// ---------------------------------------------------------------- body text

export interface RawText {
  kind?: unknown;
  text?: unknown;
  label_on_page?: unknown;
  scope?: unknown;
  confidence?: unknown;
}
export interface BodyText {
  kind: string;
  text: string;
  label_on_page: string | null;
  scope: "this_body" | "parent_or_jurisdiction" | "unclear";
  confidence: number;
}

const SCOPES = new Set(["this_body", "parent_or_jurisdiction", "unclear"]);
const MIN_TEXT_CHARS = 20;

export function validateText(
  raw: RawText,
  sourceNorm: string,
  allowed: Map<string, { maxChars: number }>,
  opts: { perLine?: boolean } = {},
): Verdict<BodyText> {
  const reasons: string[] = [];
  const warnings: string[] = [];
  const kind = str(raw.kind);
  const text = str(raw.text);
  if (!kind || !allowed.has(kind)) return { ok: false, reasons: [`kind "${kind}" not requested`], warnings };
  if (!text) return { ok: false, reasons: ["empty text"], warnings };
  const max = allowed.get(kind)!.maxChars;
  if (text.length < MIN_TEXT_CHARS) reasons.push("text too short");
  if (text.length > max) reasons.push(`text longer than ${max} chars`);
  // perLine is for rule-extracted text (lists, joined paragraphs): each line must be a verbatim
  // span of the source. Model output keeps the strict contiguous check.
  const verbatim = opts.perLine
    ? text.split("\n").map((l) => l.trim()).filter(Boolean).every((l) => appears(sourceNorm, l))
    : appears(sourceNorm, text);
  if (!verbatim) reasons.push("text is not a verbatim span of the source");
  const emails = (text.match(/[\w.+-]+@[\w-]+\.[\w.]+/g) ?? []).length;
  const phones = (text.match(/\(?\d{3}\)?[-. ]\d{3}[-. ]\d{4}/g) ?? []).length;
  if (emails + phones >= 2) reasons.push("looks like contact info, not prose");
  if (reasons.length) return { ok: false, reasons, warnings };

  const scope = SCOPES.has(String(raw.scope)) ? (raw.scope as BodyText["scope"]) : "unclear";
  if (scope !== "this_body") warnings.push(`scope=${scope}`);
  return {
    ok: true,
    reasons,
    warnings,
    value: { kind, text, label_on_page: str(raw.label_on_page), scope, confidence: clamp01(raw.confidence) },
  };
}

/** One proposal per kind: keep the highest-confidence item. */
export function onePerKind<T extends { kind: string; confidence: number }>(items: T[]): T[] {
  const best = new Map<string, T>();
  for (const i of items) {
    const cur = best.get(i.kind);
    if (!cur || i.confidence > cur.confidence) best.set(i.kind, i);
  }
  return [...best.values()];
}

// ---------------------------------------------------------------- schedule

export const MEETING_TYPES = ["regular", "work_session", "special", "public_hearing", "committee", "other"] as const;

export interface RawSchedule {
  meeting_type?: unknown;
  schedule_text?: unknown;
  location_text?: unknown;
  exceptions_text?: unknown;
  as_of_text?: unknown;
  evidence_text?: unknown;
  confidence?: unknown;
}
export interface Schedule {
  meeting_type: string;
  schedule_text: string;
  location_text: string | null;
  exceptions_text: string | null;
  as_of_text: string | null;
  evidence_text: string;
  confidence: number;
  possibly_stale: boolean;
  diff_hint: "new" | "unchanged" | "differs";
}

const MONTHS = "jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?";
const DATED = new RegExp(`\\b(?:${MONTHS})\\.?\\s+\\d{1,2}(?:st|nd|rd|th)?\\b`, "gi");

/** A list of specific dated meetings is a calendar, not a recurring pattern. */
export function looksLikeDatedList(text: string): boolean {
  return (text.match(DATED) ?? []).length >= 3;
}

/** Stale when it names a year before `now`'s and none at or after it. */
export function isPossiblyStale(texts: Array<string | null>, now = new Date()): boolean {
  const years = texts
    .flatMap((t) => (t ?? "").match(/\b20\d{2}\b/g) ?? [])
    .map(Number);
  if (years.length === 0) return false;
  const y = now.getFullYear();
  return Math.max(...years) < y;
}

export function validateSchedule(
  raw: RawSchedule,
  sourceNorm: string,
  currentCadence: string | null,
  now = new Date(),
): Verdict<Schedule> {
  const reasons: string[] = [];
  const warnings: string[] = [];
  const schedule_text = str(raw.schedule_text);
  const evidence = str(raw.evidence_text);
  if (!schedule_text || !evidence) return { ok: false, reasons: ["missing schedule_text/evidence_text"], warnings };
  if (!appears(sourceNorm, schedule_text)) reasons.push("schedule_text not found in source");
  if (!appears(sourceNorm, evidence)) reasons.push("evidence_text not found in source");
  if (looksLikeDatedList(schedule_text)) reasons.push("dated list of meetings (calendar, not a pattern)");
  if (reasons.length) return { ok: false, reasons, warnings };

  const verbatim = (label: string, v: unknown): string | null => {
    const s = str(v);
    if (s && !appears(sourceNorm, s)) {
      warnings.push(`${label} not found in source; dropped`);
      return null;
    }
    return s;
  };
  const location_text = verbatim("location_text", raw.location_text);
  const exceptions_text = verbatim("exceptions_text", raw.exceptions_text);
  const as_of_text = verbatim("as_of_text", raw.as_of_text);
  const meeting_type = (MEETING_TYPES as readonly string[]).includes(String(raw.meeting_type))
    ? String(raw.meeting_type)
    : "other";

  const possibly_stale = isPossiblyStale([as_of_text, schedule_text, evidence], now);
  if (possibly_stale) warnings.push("possibly_stale");

  const diff_hint = !currentCadence?.trim()
    ? "new"
    : normalize(currentCadence) === normalize(schedule_text)
      ? "unchanged"
      : "differs";

  return {
    ok: true,
    reasons,
    warnings,
    value: {
      meeting_type,
      schedule_text,
      location_text,
      exceptions_text,
      as_of_text,
      evidence_text: evidence,
      confidence: clamp01(raw.confidence),
      possibly_stale,
      diff_hint,
    },
  };
}
