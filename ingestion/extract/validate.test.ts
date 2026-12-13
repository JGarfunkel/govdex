import { describe, expect, it } from "vitest";
import {
  dedupeMembers, isPossiblyStale, looksLikeDatedList, normalize, onePerKind, rosterSizeWarning,
  validateMember, validateSchedule, validateText,
} from "./validate";
import { memberRoute } from "./routing";

const SRC = normalize(`
## Town Board
Jane Q. Doe - Supervisor - Term expires 12/31/2027 <jane@town.gov>
Robert O'Brien, Councilman
Hon. Maria Garcia — Deputy Supervisor
Town Clerk
Our Mission: The Planning Board guides orderly growth of the town through careful review of applications.
Regular meetings are held the first and third Monday of each month at 7:30 PM at Town Hall.
`);

const good = {
  name_raw: "Jane Q. Doe", full_name: "Jane Q. Doe", title: "Supervisor", term_text: "Term expires 12/31/2027",
  email: "jane@town.gov", evidence_text: "Jane Q. Doe - Supervisor - Term expires 12/31/2027 <jane@town.gov>", confidence: 0.95,
};

describe("validateMember", () => {
  it("accepts a well-supported member", () => {
    const v = validateMember(good, SRC);
    expect(v.ok).toBe(true);
    expect(v.value?.email).toBe("jane@town.gov");
  });
  it("rejects evidence not in the source", () => {
    expect(validateMember({ ...good, evidence_text: "Jane Q. Doe - Mayor" }, SRC).ok).toBe(false);
  });
  it("rejects a hallucinated name token even if evidence matches", () => {
    const v = validateMember(
      { ...good, name_raw: "Jane Q. Doe", full_name: "Jane Zebrowski", evidence_text: "Jane Q. Doe - Supervisor" }, SRC);
    expect(v.ok).toBe(false);
    expect(v.reasons.join()).toMatch(/zebrowski/);
  });
  it("rejects when name_raw is not inside evidence", () => {
    expect(validateMember({ ...good, name_raw: "Robert O'Brien" }, SRC).ok).toBe(false);
  });
  it("rejects boilerplate and single-token names", () => {
    expect(validateMember({ name_raw: "Town Clerk", full_name: "Town Clerk", evidence_text: "Town Clerk", confidence: 1 }, SRC).ok).toBe(false);
    expect(validateMember({ name_raw: "Jane", full_name: "Jane", evidence_text: "Jane Q. Doe", confidence: 1 }, SRC).ok).toBe(false);
  });
  it("handles apostrophes and honorifics", () => {
    expect(validateMember({ name_raw: "Robert O'Brien", full_name: "Robert O'Brien", title: "Councilman", evidence_text: "Robert O'Brien, Councilman", confidence: 0.9 }, SRC).ok).toBe(true);
    const h = validateMember({ name_raw: "Hon. Maria Garcia", full_name: "Maria Garcia", title: "Deputy Supervisor", evidence_text: "Hon. Maria Garcia — Deputy Supervisor", confidence: 0.9 }, SRC);
    expect(h.ok).toBe(true);
  });
  it("drops an email or title that is not in the source, with a warning", () => {
    const v = validateMember({ ...good, email: "fake@x.org", title: "Emperor" }, SRC);
    expect(v.ok).toBe(true);
    expect(v.value?.email).toBeNull();
    expect(v.value?.title).toBeNull();
    expect(v.warnings.length).toBe(2);
  });
  it("dedupes and warns on implausible rosters", () => {
    const m = { full_name: "A B", title: "X" };
    expect(dedupeMembers([m, { ...m }, { full_name: "a b", title: "x" }])).toHaveLength(1);
    expect(rosterSizeWarning(0, "seat")).toMatch(/0 members/);
    expect(rosterSizeWarning(20, "seat")).toMatch(/implausibly/);
    expect(rosterSizeWarning(20, "membership")).toBeNull();
  });
});

describe("validateText", () => {
  const allowed = new Map([["mission", { maxChars: 1500 }]]);
  const text = "The Planning Board guides orderly growth of the town through careful review of applications.";
  it("accepts a verbatim span and keeps scope", () => {
    const v = validateText({ kind: "mission", text, scope: "unclear", confidence: 0.8 }, SRC, allowed);
    expect(v.ok).toBe(true);
    expect(v.warnings).toContain("scope=unclear");
  });
  it("rejects paraphrase, unrequested kinds, short and over-long text", () => {
    expect(validateText({ kind: "mission", text: "The board guides growth carefully across the whole town.", scope: "this_body", confidence: 1 }, SRC, allowed).ok).toBe(false);
    expect(validateText({ kind: "history", text, scope: "this_body", confidence: 1 }, SRC, allowed).ok).toBe(false);
    expect(validateText({ kind: "mission", text: "Short", scope: "this_body", confidence: 1 }, SRC, allowed).ok).toBe(false);
    expect(validateText({ kind: "mission", text, scope: "this_body", confidence: 1 }, SRC, new Map([["mission", { maxChars: 30 }]])).ok).toBe(false);
  });
  it("keeps the best per kind", () => {
    expect(onePerKind([{ kind: "mission", confidence: 0.4 }, { kind: "mission", confidence: 0.9 }])).toEqual([{ kind: "mission", confidence: 0.9 }]);
  });
});

describe("validateSchedule", () => {
  const sched = "Regular meetings are held the first and third Monday of each month at 7:30 PM";
  const base = { meeting_type: "regular", schedule_text: sched, evidence_text: sched + " at Town Hall.", confidence: 0.9 };
  it("accepts a verbatim pattern; diff hints against current cadence", () => {
    expect(validateSchedule(base, SRC, null).value?.diff_hint).toBe("new");
    expect(validateSchedule(base, SRC, sched.toUpperCase()).value?.diff_hint).toBe("unchanged");
    expect(validateSchedule(base, SRC, "Second Tuesday").value?.diff_hint).toBe("differs");
  });
  it("rejects text not in the source and dated lists", () => {
    expect(validateSchedule({ ...base, schedule_text: "Meets weekly on Friday" }, SRC, null).ok).toBe(false);
    const dated = "Meetings: Jan 9, Feb 13, Mar 12, Apr 9";
    expect(looksLikeDatedList(dated)).toBe(true);
    expect(validateSchedule({ ...base, schedule_text: dated, evidence_text: dated }, normalize(dated), null).ok).toBe(false);
  });
  it("normalizes unknown meeting_type to other and drops unsupported location", () => {
    const v = validateSchedule({ ...base, meeting_type: "weird", location_text: "Moon base" }, SRC, null);
    expect(v.value?.meeting_type).toBe("other");
    expect(v.value?.location_text).toBeNull();
  });
  it("flags stale years", () => {
    const now = new Date("2026-12-10");
    expect(isPossiblyStale(["Schedule for 2024"], now)).toBe(true);
    expect(isPossiblyStale(["2025 and 2026 schedule"], now)).toBe(false);
    expect(isPossiblyStale(["no year"], now)).toBe(false);
  });
});

describe("memberRoute", () => {
  it("routes by category", () => {
    expect(memberRoute("official_elected")).toBe("seat");
    expect(memberRoute("chief_executive")).toBe("seat");
    expect(memberRoute("advisory")).toBe("membership");
    expect(memberRoute("official_appointed")).toBe("membership");
    expect(memberRoute("department")).toBeNull();
  });
});

describe("validateText perLine (rules-extracted lists)", () => {
  const allowed = new Map([["goals", { maxChars: 2500 }]]);
  const src = normalize("Goals - Enhance communication across the town - Inform residents about the airport");
  const list = "Enhance communication across the town\nInform residents about the airport";
  it("accepts a multi-line list when each line is a verbatim span", () => {
    expect(validateText({ kind: "goals", text: list, scope: "this_body", confidence: 1 }, src, allowed, { perLine: true }).ok).toBe(true);
  });
  it("model path stays strict: lines joined across separate places are rejected", () => {
    expect(validateText({ kind: "goals", text: list, scope: "this_body", confidence: 1 }, src, allowed).ok).toBe(false);
  });
  it("still rejects an invented line", () => {
    expect(validateText({ kind: "goals", text: list + "\nAbolish the airport entirely", scope: "this_body", confidence: 1 }, src, allowed, { perLine: true }).ok).toBe(false);
  });
});
