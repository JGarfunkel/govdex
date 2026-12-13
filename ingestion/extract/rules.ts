// Rules (structural) extraction, validated. Runs the DOM extractors from
// ./structural and holds their output to the SAME validators as model output
// (validate.ts), against the same reduced text. Decides per facet whether the
// result is settled or the model should be asked. Plan §20.1, §20.5.
import { buildPage, extractMembers, extractSchedule, extractText, RULES_VERSION } from "./structural";
import type { FacetStatus } from "./structural";
import {
  dedupeMembers, normalize, onePerKind, validateMember, validateSchedule, validateText,
  type BodyText, type Member, type Schedule,
} from "./validate";

export { RULES_VERSION };

// Share of structural member candidates that must pass validation for the roster to
// count as settled. Below it the layout was probably misread: ask the model instead.
export const MEMBER_SETTLE_RATE = 0.7;

export interface RuleItem<T> {
  value: T;
  selector: string;
  flags: string[]; // structural flags + validator warnings
}

export interface RuleResult {
  profile: string | null;
  members?: { status: FacetStatus; items: Array<RuleItem<Member>>; notes: string[] };
  texts?: { kindStatus: Record<string, FacetStatus>; items: Array<RuleItem<BodyText>>; notes: string[]; hints: Record<string, string> };
  schedule?: { status: FacetStatus; items: Array<RuleItem<Schedule>>; notes: string[] };
}

export function runRules(
  html: string,
  reducedText: string,
  body: { name: string; meeting_cadence: string | null },
  want: { members: boolean; text: boolean; schedule: boolean },
  kinds: Array<{ id: string; maxChars: number }>,
): RuleResult {
  const page = buildPage(html);
  const src = normalize(reducedText);
  const res: RuleResult = { profile: page.profile?.id ?? null };

  if (want.members) {
    const r = extractMembers(page);
    const notes = [...r.notes];
    const valid: Array<RuleItem<Member>> = [];
    for (const c of r.items) {
      const v = validateMember({ ...c }, src);
      if (v.ok) valid.push({ value: v.value!, selector: c.selector, flags: [`layout:${c.layout}`, ...v.warnings] });
      else notes.push(`reject member "${c.name_raw}": ${v.reasons.join("; ")}`);
    }
    const kept = dedupeMembers(valid.map((x) => x.value));
    const items = valid.filter((x) => kept.includes(x.value));
    let status = r.status;
    if (r.status === "settled" && (items.length < 2 || items.length / r.items.length < MEMBER_SETTLE_RATE)) {
      status = "unsettled";
      notes.push(`members: only ${items.length}/${r.items.length} candidates validated; treating as unsettled`);
    }
    res.members = { status, items, notes };
  }

  if (want.text) {
    const allowed = new Map(kinds.map((k) => [k.id, { maxChars: k.maxChars }]));
    const r = extractText(page, body.name, allowed);
    const notes = [...r.notes];
    const kindStatus = { ...r.kindStatus };
    const valid: Array<BodyText & { selector: string; flags: string[] }> = [];
    for (const c of r.items) {
      const v = validateText({ ...c }, src, allowed, { perLine: true });
      if (v.ok) valid.push({ ...v.value!, selector: c.selector, flags: [...c.flags, ...v.warnings] });
      else {
        notes.push(`reject ${c.kind} "${c.label_on_page}": ${v.reasons.join("; ")}`);
        kindStatus[c.kind] = "unsettled";
      }
    }
    const items = onePerKind(valid).map(({ selector, flags, ...value }) => ({ value, selector, flags }));
    res.texts = { kindStatus, items, notes, hints: r.hints };
  }

  if (want.schedule) {
    const r = extractSchedule(page);
    const notes = [...r.notes];
    const items: Array<RuleItem<Schedule>> = [];
    let failed = 0; // failures other than "dated list" (a calendar, which the model would also reject)
    for (const c of r.items) {
      const v = validateSchedule({ ...c }, src, body.meeting_cadence);
      if (v.ok) items.push({ value: v.value!, selector: c.selector, flags: [...c.flags, ...v.warnings] });
      else {
        notes.push(`reject schedule "${c.schedule_text.slice(0, 60)}": ${v.reasons.join("; ")}`);
        if (!v.reasons.some((x) => x.startsWith("dated list"))) failed++;
      }
    }
    // Candidates that all failed validation (e.g. a dated list) are a signal, not "none".
    const status: FacetStatus = items.length ? "settled" : failed || r.status === "unsettled" ? "unsettled" : "empty";
    res.schedule = { status, items, notes };
  }
  return res;
}

/** True if the rules settled at least one facet/kind (so the page has real content for us). */
export function anySettled(r: RuleResult): boolean {
  return (
    r.members?.status === "settled" ||
    r.schedule?.status === "settled" ||
    Object.values(r.texts?.kindStatus ?? {}).includes("settled")
  );
}
