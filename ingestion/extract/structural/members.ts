// Structural extraction of board members from roster layouts: JSON-LD Person,
// repeated cards, tables, lists under a members heading, definition lists.
// Candidates go through the same validateMember as model output. Plan §20.4.
import { textOf, type N } from "../reduce";
import { labelKey, selectorOf } from "./dom";
import type { MemberLayout } from "./profiles";
import type { Outcome, Page } from "./types";

export interface MemberCandidate {
  name_raw: string;
  full_name: string;
  title: string | null;
  term_text: string | null;
  email: string | null;
  evidence_text: string;
  confidence: number;
  selector: string;
  layout: MemberLayout;
}

// ------------------------------------------------------------------ name / title parsing

const TITLE_WORDS = [
  "chair", "chairman", "chairwoman", "chairperson", "co-chair", "cochair", "vice", "supervisor", "mayor", "deputy",
  "trustee", "trustees", "councilman", "councilwoman", "councilmember", "councilperson", "council", "legislator",
  "alderman", "alderwoman", "commissioner", "member", "members", "secretary", "treasurer", "clerk", "president",
  "liaison", "director", "alternate", "attorney", "counsel", "chief", "executive", "justice", "assessor",
  "ex-officio", "officio", "at-large", "ward", "district", "student", "resident",
];
const TITLE_RE = new RegExp(`\\b(?:${TITLE_WORDS.map((w) => w.replace("-", "[- ]?")).join("|")})\\b`, "i");

// Tokens that make a string a body/page label rather than a person. Deliberately excludes
// words that are also common surnames (Park, Hall, Page, Fire...).
const NOT_A_NAME = new Set(
  (
    "board committee commission department town village city county office services service center library police " +
    "court meeting meetings agenda agendas minutes budget contact home about news staff directory information " +
    "applications application forms form calendar events public notice notices appeals planning zoning advisory task " +
    "force authority association historic preservation review conservation environmental sustainability read more " +
    "view all download pdf email phone fax click here learn website page links link resources resource documents " +
    "document updates update vacancies vacancy apply new york state"
  ).split(" "),
);

const HONORIFIC = /^(hon\.?|honorable|mr\.?|mrs\.?|ms\.?|miss|dr\.?|rev\.?|reverend|sen\.?|rep\.?)$/i;
const SUFFIX = /^(jr\.?|sr\.?|ii|iii|iv|esq\.?|ph\.?d\.?|m\.?d\.?|p\.?e\.?|aicp|rla|cpa|aia)$/i;
const PARTICLE = /^(de|del|della|di|da|la|le|van|von|der|den|ter|bin|al|el|st\.?|mac|mc)$/i;
const CRED_TAIL = /,\s*(?:PE|P\.E\.|AICP|RLA|Esq\.?|CPA|AIA|PhD|Ph\.D\.|MD|M\.D\.|LEED[^,]*)\s*$/i;

export interface Parsed {
  name_raw: string;
  full_name: string;
  title: string | null;
  term_text: string | null;
}

/** Strip honorifics/suffixes and decide whether the string looks like a person's name. */
export function asName(s: string): { name_raw: string; full_name: string } | null {
  const raw = s.replace(CRED_TAIL, "").replace(/\s+/g, " ").trim().replace(/[,;:]+$/, "");
  if (!raw || raw.length > 60 || /[\d@/\\|<>[\]{}]/.test(raw)) return null;
  const toks = raw.replace(/\s*[\u201c"][^\u201d"]{1,20}[\u201d"]\s*/g, (m) => ` ${m.trim().replace(/[\u201c\u201d"]/g, "")} `).split(" ").filter(Boolean);
  const core = toks.filter((t) => !HONORIFIC.test(t) && !SUFFIX.test(t.replace(/,$/, "")));
  if (core.length < 2 || core.length > 5) return null;
  for (const t of core) {
    const bare = t.replace(/[.,]+$/, "");
    const low = bare.toLowerCase();
    if (NOT_A_NAME.has(low) || TITLE_RE.test(low) && !PARTICLE.test(low)) return null;
    if (PARTICLE.test(bare)) continue;
    if (!/^(?:[A-Z][a-z'’.-]*|[A-Z]\.|[A-Z][A-Z'’.-]+|[A-Z][a-z]+[A-Z][a-z]+|[A-Z]['’][A-Z][a-z]+|[A-Z][a-z]+-[A-Z][a-z]+)$/.test(bare)) return null;
  }
  const full = core.join(" ").replace(/,$/, "");
  return { name_raw: raw, full_name: full };
}

const TERM_RE = /\(?\b(?:term(?:\s+expires?)?|expires?|exp\.)\b[^)\n|;]*\)?/i;
const SEP = [" - ", " – ", " — ", ", ", ": ", " | "];

/** "Jane Doe, Chair", "Chair - Jane Doe", "Jane Doe (Vice Chair)", "Jane Doe" -> parts. */
export function parseEntry(text: string): Parsed | null {
  // Extra lines inside one item/cell ("... Term Expiration: April 2027") are details of the
  // first line, not more people: take a term from them, ignore the rest.
  const [head, ...more] = text.split("\n");
  const p = parseLine(head);
  if (p && !p.term_text) {
    const m = more.map((l) => TERM_RE.exec(l)).find(Boolean);
    if (m) p.term_text = m[0].replace(/^\(|\)$/g, "").trim();
  }
  return p;
}

function parseLine(text: string): Parsed | null {
  let t = text.replace(/\s+/g, " ").trim();
  if (!t || t.length > 200) return null;
  let term_text: string | null = null;
  // trailing "3/13/2019 - 12/31/2024" appointment/term dates
  const dm = /\s*\(?\b\d{1,2}\/\d{1,2}\/\d{2,4}(?:\s*[-\u2013\u2014]\s*\d{1,2}\/\d{1,2}\/\d{2,4})?\)?\s*$/.exec(t);
  if (dm) {
    term_text = dm[0].replace(/^\s*\(|\)\s*$/g, "").trim();
    t = t.slice(0, dm.index).replace(/[\s,;:-]+$/, "").trim();
  }
  const tm = TERM_RE.exec(t);
  if (tm) {
    term_text = term_text ?? tm[0].replace(/^\(|\)$/g, "").trim();
    t = (t.slice(0, tm.index) + " " + t.slice(tm.index + tm[0].length)).replace(/\s+/g, " ").replace(/[\s,;:-]+$/, "").trim();
  }
  const paren = /^(.*?)\s*\(([^)]+)\)\s*$/.exec(t);
  if (paren) {
    const n = asName(paren[1]);
    if (n) return { ...n, title: paren[2].trim() || null, term_text };
  }
  const whole = asName(t);
  if (whole) return { ...whole, title: null, term_text };
  let best: { idx: number; sep: string } | null = null;
  for (const sep of SEP) {
    const idx = t.indexOf(sep);
    if (idx > 0 && (!best || idx < best.idx)) best = { idx, sep };
  }
  if (!best) return null;
  const left = t.slice(0, best.idx).trim();
  let right = t.slice(best.idx + best.sep.length).trim();
  const ln = asName(left);
  if (ln && right) {
    // "Curtis Brewington, Sr. - Chair": the suffix belongs to the name, not the title
    right = right.replace(/^(?:jr\.?|sr\.?|esq\.?|ii|iii|iv)\s*(?:[,\-\u2013\u2014]\s*)?/i, "").trim();
    // a date range / year is a term, not a title
    if (/\b(?:19|20)\d{2}\b/.test(right) && !TITLE_RE.test(right)) return { ...ln, title: null, term_text: term_text ?? right.slice(0, 80) };
    if (right && right.length <= 80) return { ...ln, title: right, term_text };
    if (!right) return { ...ln, title: null, term_text };
  }
  const rn = asName(right);
  if (rn && TITLE_RE.test(left) && left.length <= 80) return { ...rn, title: left, term_text };
  return null;
}

const hasTitle = (p: Parsed) => !!p.title && TITLE_RE.test(p.title);

// ------------------------------------------------------------------ heading gates

const MEMBER_HEAD = /\b(members?|membership|trustees|commissioners|councilmembers|council members|roster|officers|legislators|board of trustees|board of directors|the board|our board|who we are|meet the)\b/;
const NOT_MEMBER_HEAD = /\b(staff|liaison|contacts?|former|past|emeritus|alumni|vacanc\w*|openings?|apply|application|ex officio staff)\b/;

function memberHeading(h: string | null, page: Page): "yes" | "no" | "unknown" {
  if (!h) return "unknown";
  const k = labelKey(h);
  const extra = (page.profile?.headings?.members ?? []).map(labelKey);
  if (extra.includes(k)) return "yes";
  if (NOT_MEMBER_HEAD.test(k)) return "no";
  return MEMBER_HEAD.test(k) ? "yes" : "unknown";
}

// ------------------------------------------------------------------ layouts

type Out = MemberCandidate[];
const evidence = (s: string) => s.replace(/\s+/g, " ").trim().slice(0, 300);

function fromParsed(p: Parsed, evidenceText: string, email: string | null, selector: string, layout: MemberLayout, confidence: number): MemberCandidate {
  return {
    name_raw: p.name_raw, full_name: p.full_name, title: p.title, term_text: p.term_text, email,
    evidence_text: evidence(evidenceText), confidence, selector, layout,
  };
}

function jsonldMembers(page: Page): Out {
  const out: Out = [];
  const visit = (v: unknown): void => {
    if (Array.isArray(v)) return v.forEach(visit);
    if (!v || typeof v !== "object") return;
    const o = v as Record<string, unknown>;
    const type = ([] as unknown[]).concat(o["@type"] ?? []).map(String);
    if (type.includes("Person") && typeof o.name === "string") {
      const n = asName(o.name);
      if (n) {
        const email = typeof o.email === "string" ? o.email.replace(/^mailto:/i, "") : null;
        out.push({
          ...n, title: typeof o.jobTitle === "string" ? o.jobTitle : null, term_text: null, email,
          evidence_text: n.name_raw, confidence: 0.85, selector: "script[type=application/ld+json]", layout: "jsonld",
        });
      }
    }
    for (const val of Object.values(o)) if (val && typeof val === "object") visit(val);
  };
  page.jsonld.forEach(visit);
  return out;
}

function tableMembers(page: Page): Out {
  const out: Out = [];
  for (const sec of page.sections) {
    const gate = memberHeading(sec.heading?.text ?? null, page);
    if (gate === "no") continue;
    for (const b of sec.blocks) {
      if (b.kind !== "table") continue;
      const hdr = (b.header ?? []).map((h) => labelKey(h));
      let nameCol = hdr.findIndex((h) => /\b(name|member|trustee|commissioner|councilm\w+)\b/.test(h));
      let titleCol = hdr.findIndex((h) => /\b(title|position|office|role|seat|capacity)\b/.test(h));
      let termCol = hdr.findIndex((h) => /\b(term|expires?|expiration)\b/.test(h));
      // "Mr. | David | Gorin" (honorific/title, first, last in separate cells) becomes one name cell.
      const SPLIT_PRE = /^(?:mr|mrs|ms|miss|dr|hon|honorable)\.?$|^(?:deputy mayor|mayor|trustee|supervisor|chair(?:man|woman|person)?|vice[- ]chair\w*|commissioner|councilm\w+)$/i;
      const WORD = /^[A-Z][\p{L}.'’-]*$/u;
      const rows = b.rows
        .filter((r) => !r.cells.some((c) => /^\W*(?:vacan(?:t|cy)|open seat|tbd)\W*$/i.test(c)))
        .map((r) => {
          const c = r.cells.filter(Boolean);
          if (c.length === 3 && SPLIT_PRE.test(c[0]) && WORD.test(c[1]) && WORD.test(c[2])) {
            const pre = /^(?:mr|mrs|ms|miss|dr|hon|honorable)\.?$/i.test(c[0]) ? "" : `, ${c[0]}`;
            return { ...r, cells: [`${c[1]} ${c[2]}${pre}`], ev: `${c[1]} | ${c[2]}` };
          }
          return r;
        });
      if (!rows.length) continue;
      // No usable header: pick the column most often name-like, then the next most title-like.
      const ncols = Math.max(...rows.map((r) => r.cells.length));
      if (nameCol < 0) {
        let bestRate = 0;
        for (let c = 0; c < ncols; c++) {
          const rate = rows.filter((r) => r.cells[c] && parseEntry(r.cells[c])).length / rows.length;
          if (rate > bestRate) [bestRate, nameCol] = [rate, c];
        }
        if (bestRate < 0.6) continue;
      }
      if (titleCol < 0) {
        const cand = Array.from({ length: ncols }, (_, c) => c).filter((c) => c !== nameCol && c !== termCol);
        titleCol = cand.find((c) => rows.filter((r) => r.cells[c] && TITLE_RE.test(r.cells[c])).length / rows.length >= 0.5) ?? -1;
      }
      if (termCol < 0) {
        const isDate = (c: string) => /^\W*\d{1,2}\/\d{1,2}\/\d{2,4}\W*$|^\W*(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.? (?:\d{1,2}, )?\d{4}\W*$/i.test(c);
        termCol = Array.from({ length: ncols }, (_, c) => c).find((c) => c !== nameCol && c !== titleCol && rows.filter((r) => r.cells[c] && isDate(r.cells[c])).length / rows.length >= 0.6) ?? -1;
      }
      const hits: Out = [];
      let named = 0;
      for (const r of rows) {
        const p = r.cells[nameCol] ? parseEntry(r.cells[nameCol]) : null;
        if (!p) continue;
        named++;
        if (!p.title && titleCol >= 0 && r.cells[titleCol]) p.title = r.cells[titleCol].slice(0, 80);
        if (!p.term_text && termCol >= 0 && r.cells[termCol]) p.term_text = r.cells[termCol].slice(0, 80);
        {
          const ev = (r as { ev?: string }).ev;
          const c = fromParsed(p, ev ?? r.cells[nameCol], r.emails[0] ?? null, b.sel, "table", gate === "yes" || hdr.length ? 0.9 : 0.75);
          if (ev) c.name_raw = ev; // split cells: the verbatim span is "First | Last"
          hits.push(c);
        }
      }
      if (named >= 2 && named / rows.length >= 0.6) out.push(...hits);
    }
  }
  return out;
}

function listMembers(page: Page): Out {
  const out: Out = [];
  for (const sec of page.sections) {
    const gate = memberHeading(sec.heading?.text ?? null, page);
    if (gate === "no") continue;
    for (const b of sec.blocks) {
      if (b.kind !== "list") continue;
      const parsed = b.items.map((i) => ({ i, p: parseEntry(i.text) }));
      const named = parsed.filter((x) => x.p);
      const titled = named.filter((x) => hasTitle(x.p!)).length;
      const rate = named.length / b.items.length;
      const ok =
        gate === "yes"
          ? named.length >= 2 && rate >= 0.6
          : named.length >= 3 && rate >= 0.8 && titled / named.length >= 0.6; // ungated: needs strong evidence
      if (!ok) continue;
      for (const { i, p } of named) {
        out.push(fromParsed(p!, i.text, i.emails[0] ?? null, b.sel, "list", gate === "yes" ? 0.9 : 0.7));
      }
    }
  }
  return out;
}

function dlMembers(page: Page): Out {
  const out: Out = [];
  for (const sec of page.sections) {
    if (memberHeading(sec.heading?.text ?? null, page) === "no") continue;
    for (const b of sec.blocks) {
      if (b.kind !== "dl") continue;
      const hits: Out = [];
      for (const pr of b.pairs) {
        const a = asName(pr.def);
        const bTitle = TITLE_RE.test(pr.term);
        if (a && bTitle) hits.push(fromParsed({ ...a, title: pr.term, term_text: null }, `${pr.term} ${pr.def}`, pr.emails[0] ?? null, b.sel, "dl", 0.8));
        else {
          const t = asName(pr.term);
          if (t && TITLE_RE.test(pr.def)) hits.push(fromParsed({ ...t, title: pr.def.slice(0, 80), term_text: null }, `${pr.term} ${pr.def}`, pr.emails[0] ?? null, b.sel, "dl", 0.8));
        }
      }
      if (hits.length >= 2 && hits.length / b.pairs.length >= 0.6) out.push(...hits);
    }
  }
  return out;
}

function paraMembers(page: Page): Out {
  const out: Out = [];
  for (const sec of page.sections) {
    if (memberHeading(sec.heading?.text ?? null, page) !== "yes") continue;
    const paras = sec.blocks.filter((b): b is Extract<typeof b, { kind: "para" }> => b.kind === "para");
    const parsed = paras.map((b) => ({ b, p: parseEntry(b.text) })).filter((x) => x.p);
    if (parsed.length >= 2 && parsed.length / paras.length >= 0.5) {
      for (const { b, p } of parsed) out.push(fromParsed(p!, b.text, null, b.sel, "paras", 0.8));
    }
  }
  return out;
}

const CARD_NAME = "h1,h2,h3,h4,h5,h6,strong,b,a,.name,[itemprop=name]";
const NOT_CARD_PARENT = new Set(["ul", "ol", "table", "tbody", "thead", "tr", "dl", "select", "nav"]);

function cardMembers(page: Page): Out {
  const { $ } = page;
  const out: Out = [];
  const seenParents = new Set<N>();
  $("body *").each((_, el) => {
    const parent = el as unknown as N & { parent?: N };
    if (NOT_CARD_PARENT.has(parent.name ?? "") || seenParents.has(parent)) return;
    const kids = ((parent.children ?? []) as Array<N & { attribs?: Record<string, string> }>).filter((c) => c.type === "tag");
    if (kids.length < 3 || kids.length > 60) return;
    const sig = (c: N & { attribs?: Record<string, string> }) => `${c.name}.${(c.attribs?.class ?? "").split(/\s+/)[0]}`;
    if (new Set(kids.map(sig)).size !== 1) return;
    const hits: Out = [];
    for (const k of kids) {
      const text = textOf((k.children ?? []) as N[]).replace(/\s+/g, " ").trim();
      if (!text || text.length > 300) continue;
      let got: Parsed | null = null;
      $(k as never).find(CARD_NAME).each((_, ne) => {
        if (got) return;
        const nm = asName($(ne).text().replace(/\s+/g, " ").trim());
        if (!nm) return;
        const rest = text.replace($(ne).text().replace(/\s+/g, " ").trim(), " ").replace(/\s+/g, " ").trim().replace(/^[,\-–—:|\s]+/, "");
        const tm = TERM_RE.exec(rest);
        const title = rest.replace(TERM_RE, "").replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim().replace(/^[,\-–—:|\s]+|[,\-–—:|\s]+$/g, "");
        got = { ...nm, title: title && title.length <= 80 && TITLE_RE.test(title) ? title : null, term_text: tm ? tm[0].replace(/^\(|\)$/g, "").trim() : null };
      });
      if (got) {
        const mail = $(k as never).find('a[href^="mailto:" i]').first().attr("href");
        hits.push(fromParsed(got, text, mail ? mail.replace(/^mailto:/i, "").split("?")[0] : null, selectorOf(k as never), "cards", 0.8));
      }
    }
    const titled = hits.filter((h) => h.title).length;
    if (hits.length >= 3 && hits.length / kids.length >= 0.7 && titled / hits.length >= 0.5) {
      out.push(...hits);
      seenParents.add(parent);
    }
  });
  return out;
}

const LAYOUTS: Record<MemberLayout, (p: Page) => Out> = {
  jsonld: jsonldMembers,
  cards: cardMembers,
  table: tableMembers,
  list: listMembers,
  dl: dlMembers,
  paras: paraMembers,
};
const DEFAULT_ORDER: MemberLayout[] = ["jsonld", "table", "list", "dl", "paras", "cards"];

export function extractMembers(page: Page): Outcome<MemberCandidate> {
  const notes: string[] = [];
  const order = page.profile?.memberLayouts ?? DEFAULT_ORDER;
  for (const layout of order) {
    const items = LAYOUTS[layout](page);
    if (items.length >= 2) {
      notes.push(`members: layout=${layout}${page.profile ? ` (profile ${page.profile.id})` : ""}, ${items.length} candidate(s)`);
      return { status: "settled", items, notes };
    }
  }
  // Signal without extraction (a members heading with content we could not parse) is "unsettled".
  // Signal = a members heading whose content could hold people: a list/table/dl, or prose naming
  // 3+ capitalized pairs ("The Board consists of John Smith, chair, ..."). "A roster is available
  // online" is not a signal.
  const proseNames = (t: string) =>
    (t.match(/\b[A-Z][a-z]+(?: [A-Z]\.)? [A-Z][a-zA-Z'\u2019-]+\b/g) ?? []).filter((x) => asName(x)).length;
  const signal = page.sections.some(
    (s) =>
      memberHeading(s.heading?.text ?? null, page) === "yes" &&
      s.blocks.some((b) => b.kind === "list" || b.kind === "table" || b.kind === "dl" || (b.kind === "para" && proseNames(b.text) >= 3)),
  );
  if (signal) notes.push("members: a members heading is present but no layout parsed");
  return { status: signal ? "unsettled" : "empty", items: [], notes };
}

