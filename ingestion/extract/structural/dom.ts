// Shared DOM helpers for the structural (rules) extractors.
//
// The page is flattened into an ordered list of BLOCKS (heading, paragraph, list,
// table, definition list) in document order, ignoring wrapper nesting, because CMS
// pages routinely close a <section>/<div> between a heading and its content. Blocks
// are then grouped into SECTIONS (a heading plus the blocks up to the next heading).
//
// All text is produced with reduce.ts's own walker, so anything we extract is a
// verbatim span of the reduced text the validators check against.
import type * as cheerio from "cheerio";
import { textOf, type N } from "../reduce";

// `aside` marks blocks inside a sidebar/aside region. Body text (mission/goals) ignores them
// ("What's new" boxes, site announcements); schedules and rosters still use them.
export type Block = (
  | { kind: "heading"; level: number; text: string; sel: string; pseudo: boolean }
  | { kind: "para"; text: string; sel: string }
  | { kind: "list"; items: Array<{ text: string; depth: number; emails: string[] }>; sel: string }
  | {
      kind: "table";
      header: string[] | null;
      rows: Array<{ cells: string[]; emails: string[] }>;
      sel: string;
    }
  | { kind: "dl"; pairs: Array<{ term: string; def: string; emails: string[] }>; sel: string }
) & { aside?: boolean };

export interface Section {
  heading: Extract<Block, { kind: "heading" }> | null;
  blocks: Block[];
}

type El = N & { parent?: El | null; prev?: El | null; next?: El | null };

const HEADING = /^h([1-6])$/;
const INLINE_BLOCKERS = new Set([
  "p", "div", "section", "article", "aside", "main", "header", "ul", "ol", "table", "blockquote", "dl",
  "h1", "h2", "h3", "h4", "h5", "h6", "address", "figure", "hr", "form", "fieldset", "details", "summary",
]);
const PSEUDO_MAX = 70;

/** Short CSS-ish path (tag#id.class, up to 4 ancestors) for "why did the rules pick this". */
export function selectorOf(el: El | null | undefined): string {
  const parts: string[] = [];
  let cur: El | null | undefined = el;
  for (let i = 0; cur && cur.type === "tag" && i < 4; i++) {
    const a = cur.attribs ?? {};
    const cls = (a.class ?? "").split(/\s+/).filter(Boolean).slice(0, 2).join(".");
    parts.unshift(`${cur.name}${a.id ? "#" + a.id.slice(0, 24) : ""}${cls ? "." + cls : ""}`);
    if (a.id) break;
    cur = cur.parent;
  }
  return parts.join(" > ");
}

const emailsIn = ($: cheerio.CheerioAPI, el: El): string[] => {
  const out: string[] = [];
  $(el as never)
    .find('a[href^="mailto:" i]')
    .each((_, a) => {
      const h = ($(a).attr("href") ?? "").replace(/^mailto:/i, "").split("?")[0].trim();
      if (h) out.push(h);
    });
  return out;
};

function children(n: El): El[] {
  return (n.children ?? []) as El[];
}

/** Text of an element's children, excluding nested lists (their items are separate rows). */
function ownText(n: El): string {
  return textOf(children(n).filter((c) => !(c.type === "tag" && (c.name === "ul" || c.name === "ol"))));
}

/** If the element is just one bold/strong run (a fake heading), its text; else null. */
function pseudoHeading($: cheerio.CheerioAPI, el: El): string | null {
  const text = textOf(children(el));
  if (!text || text.length > PSEUDO_MAX || text.includes("\n")) return null;
  const kids = children(el).filter((c) => !(c.type === "text" && !(c.data ?? "").trim()));
  const only = kids.length === 1 ? kids[0] : null;
  const isBold = (c: El | null) => !!c && c.type === "tag" && ["strong", "b"].includes(c.name ?? "");
  if (isBold(only)) return text.replace(/[:.\s]+$/, "");
  // <strong>Mission</strong>: (colon outside the tag) -> still just a label
  if (kids.length === 2 && isBold(kids[0]) && kids[1].type === "text" && /^[\s:.]*$/.test(kids[1].data ?? "")) {
    return text.replace(/[:.\s]+$/, "");
  }
  void $;
  return null;
}

function listItems($: cheerio.CheerioAPI, list: El, depth: number, out: Block & { kind: "list" }): void {
  for (const li of children(list)) {
    if (li.type !== "tag" || li.name !== "li") continue;
    const text = ownText(li);
    const own = $(li as never).clone();
    own.find("ul,ol").remove();
    if (text) out.items.push({ text, depth, emails: emailsIn($, own.get(0) as unknown as El) });
    for (const sub of children(li)) {
      if (sub.type === "tag" && (sub.name === "ul" || sub.name === "ol")) listItems($, sub, depth + 1, out);
    }
  }
}

/** True when `cell` is nothing but bold text (a label row such as "Members: (5 Year Term)"). */
function boldOnly($: cheerio.CheerioAPI, cell: El, text: string): boolean {
  const b = $(cell as never).find("strong, b").first();
  return b.length > 0 && textOf(children(b.get(0) as unknown as El)).replace(/\s+/g, " ").trim() === text.replace(/\s+/g, " ").trim();
}

/**
 * A table as one block, or several when it is a layout table: a row whose only content is one
 * short bold cell is a heading inside the table ("Members: (5 Year Term)"), and the rows after it
 * belong to that heading.
 */
function tableBlocks($: cheerio.CheerioAPI, el: El): Block[] {
  const out: Block[] = [];
  let rows: Array<{ cells: string[]; emails: string[] }> = [];
  let header: string[] | null = null;
  const endChunk = () => {
    if (rows.length) out.push({ kind: "table", header, rows, sel: selectorOf(el) });
    rows = [];
    header = null;
  };
  $(el as never)
    .find("tr")
    .each((_, tr) => {
      // rows of a nested table are part of their cell's text, not rows of this table
      if ($(tr as never).closest("table").get(0) !== (el as unknown)) return;
      const cellEls = children(tr as El).filter((c) => c.type === "tag" && (c.name === "td" || c.name === "th"));
      if (!cellEls.length) return;
      const cells = cellEls.map((c) => textOf(children(c)).replace(/\n+/g, " ").replace(/^[\s|]+|[\s|]+$/g, "").trim());
      if (cells.every((c) => !c)) return;
      const filled = cellEls.filter((_c, i) => cells[i]);
      // "Members: | (4 Year Term)": a bold label plus parenthetical remarks is still a heading row
      const labelIdx = cells.findIndex((c) => c);
      const restParen = cells.every((c, i) => i === labelIdx || !c || /^\(.*\)$/.test(c));
      // ...and so is an all-bold row whose first cell reads like a label rather than a bare column name:
      // "Members (3 Year Terms) | Terms" (but not "Name | Title | Term")
      const restBold = cellEls.every((c, i) => !cells[i] || boldOnly($, c, cells[i]));
      const labelLike = /[:()]/.test(cells[labelIdx]) || cells[labelIdx].split(/\s+/).length >= 2;
      if (filled.length >= 1 && (restParen || (restBold && labelLike)) && cells[labelIdx].length <= PSEUDO_MAX && boldOnly($, filled[0], cells[labelIdx])) {
        endChunk();
        out.push({
          kind: "heading", level: 7, pseudo: true, sel: selectorOf(el),
          text: cells[labelIdx].replace(/[:.\s]+$/, ""),
        });
        return;
      }
      const allTh = cellEls.every((c) => c.name === "th");
      if (allTh && !header && rows.length === 0) header = cells;
      else rows.push({ cells, emails: cellEls.flatMap((c) => emailsIn($, c)) });
    });
  endChunk();
  return out;
}

function dlBlock($: cheerio.CheerioAPI, el: El): Block | null {
  const pairs: Array<{ term: string; def: string; emails: string[] }> = [];
  let term: string | null = null;
  for (const c of children(el)) {
    if (c.type !== "tag") continue;
    if (c.name === "dt") term = textOf(children(c)).replace(/\n+/g, " ");
    else if (c.name === "dd" && term !== null) {
      pairs.push({ term, def: textOf(children(c)).replace(/\n+/g, " "), emails: emailsIn($, c) });
    }
  }
  return pairs.length ? { kind: "dl", pairs, sel: selectorOf(el) } : null;
}

const ASIDE = /\b(aside|sidebar|side-bar|rightcol|right-col|widget-area)\b/i;
function isAside(el: El | null | undefined): boolean {
  for (let cur = el; cur && cur.type === "tag"; cur = cur.parent) {
    if (cur.name === "aside" || ASIDE.test(`${cur.attribs?.class ?? ""} ${cur.attribs?.id ?? ""}`)) return true;
  }
  return false;
}

/** Flatten the document (or `root`) into blocks in document order. */
export function toBlocks($: cheerio.CheerioAPI, root: N): Block[] {
  const all: Block[] = [];
  let at: El | null = null; // element the next pushed block came from
  const blocks = {
    push: (b: Block) => {
      if (isAside(at)) b.aside = true;
      all.push(b);
    },
  };
  let run: El[] = [];

  const flush = (parent: El) => {
    at = parent;
    if (!run.length) return;
    const text = textOf(run).replace(/\n+/g, " ").trim();
    run = [];
    if (text && !/^\[image: [^\]]*\]$/.test(text)) blocks.push({ kind: "para", text, sel: selectorOf(parent) });
  };

  const visit = (n: El): void => {
    if (n.type === "text") {
      run.push(n);
      return;
    }
    if (n.type !== "tag") return;
    const name = n.name ?? "";
    const h = HEADING.exec(name);
    if (h) {
      flush(n.parent ?? n);
      at = n;
      const text = textOf(children(n)).replace(/\n+/g, " ").trim();
      if (text) blocks.push({ kind: "heading", level: Number(h[1]), text, sel: selectorOf(n), pseudo: false });
      return;
    }
    if (name === "ul" || name === "ol") {
      flush(n.parent ?? n);
      at = n;
      const list: Block & { kind: "list" } = { kind: "list", items: [], sel: selectorOf(n) };
      listItems($, n, 0, list);
      if (list.items.length) blocks.push(list);
      return;
    }
    if (name === "table") {
      flush(n.parent ?? n);
      at = n;
      for (const t of tableBlocks($, n)) blocks.push(t);
      return;
    }
    if (name === "dl") {
      flush(n.parent ?? n);
      at = n;
      const d = dlBlock($, n);
      if (d) blocks.push(d);
      return;
    }
    if (name === "p" || name === "blockquote" || name === "address" || name === "figcaption") {
      flush(n.parent ?? n);
      at = n;
      // "<p>[stuff<br>]<strong>Name</strong><br>text...</p>": a run-in bold heading, then its text.
      // The bold run must start the paragraph or follow a <br> (not sit mid-sentence).
      const kids = children(n).filter((c) => !(c.type === "text" && !(c.data ?? "").trim()));
      const bold = (c: El) => c.type === "tag" && ["strong", "b"].includes(c.name ?? "");
      const isBr = (c: El | undefined) => !!c && c.type === "tag" && c.name === "br";
      const k = kids.findIndex((c, i) => bold(c) && (i === 0 || isBr(kids[i - 1])) && isBr(kids[i + 1]));
      if (k >= 0) {
        const head = textOf([kids[k]]).replace(/\s+/g, " ").replace(/[:.\s]+$/, "").trim();
        const rest = textOf(kids.slice(k + 2)).replace(/\n+/g, " ").trim();
        if (head && head.length <= PSEUDO_MAX && rest.length >= 30) {
          const before = textOf(kids.slice(0, k)).replace(/\n+/g, " ").trim();
          if (before) blocks.push({ kind: "para", text: before, sel: selectorOf(n) });
          blocks.push({ kind: "heading", level: 7, text: head, sel: selectorOf(n), pseudo: true });
          blocks.push({ kind: "para", text: rest, sel: selectorOf(n) });
          return;
        }
      }
      const ph = pseudoHeading($, n);
      if (ph) {
        blocks.push({ kind: "heading", level: 7, text: ph, sel: selectorOf(n), pseudo: true });
        return;
      }
      const text = textOf(children(n)).replace(/\n+/g, " ").trim();
      if (text && !/^\[image: [^\]]*\]$/.test(text)) blocks.push({ kind: "para", text, sel: selectorOf(n) });
      return;
    }
    if (INLINE_BLOCKERS.has(name) || name === "li" || name === "body" || name === "html") {
      flush(n.parent ?? n);
      for (const c of children(n)) visit(c);
      flush(n);
      return;
    }
    if (name === "br") {
      flush(n.parent ?? n);
      return;
    }
    // inline element (a, span, strong, em, img...)
    run.push(n);
  };

  visit(root as El);
  flush(root as El);
  return all;
}

// A paragraph that is nothing but one of these words is a heading in disguise
// (Mount Kisco renders "Members" as a plain <p>).
const STANDALONE_LABELS = new Set([
  "members", "committee members", "board members", "membership", "mission", "mission statement", "purpose", "goals",
  "objectives", "meetings", "meeting schedule", "overview", "about", "about us", "board of trustees",
]);

/** Group blocks into sections: each heading owns the blocks until the next heading. */
export function toSections(blocks: Block[]): Section[] {
  const sections: Section[] = [{ heading: null, blocks: [] }];
  for (const b of blocks) {
    if (b.kind === "para" && b.text.length <= 40 && STANDALONE_LABELS.has(labelKey(b.text))) {
      sections.push({ heading: { kind: "heading", level: 7, text: b.text, sel: b.sel, pseudo: true }, blocks: [] });
    } else if (b.kind === "heading") sections.push({ heading: b, blocks: [] });
    else sections[sections.length - 1].blocks.push(b);
  }
  return sections.filter((s) => s.heading || s.blocks.length);
}

/** Lowercase, drop punctuation and leading "our/the", for label matching. */
export function labelKey(s: string): string {
  return s
    .toLowerCase()
    .replace(/&amp;/g, "&")
    .replace(/[^a-z& ]+/g, " ")
    .replace(/\s+/g, " ")
    .replace(/^(our|the) /, "")
    .trim();
}

/** Plain text of a block, for evidence / debugging. */
export function blockText(b: Block): string {
  switch (b.kind) {
    case "heading":
    case "para":
      return b.text;
    case "list":
      return b.items.map((i) => i.text).join("\n");
    case "table":
      return b.rows.map((r) => r.cells.join(" | ")).join("\n");
    case "dl":
      return b.pairs.map((p) => `${p.term}: ${p.def}`).join("\n");
  }
}
