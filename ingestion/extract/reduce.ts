// HTML -> reduced text for extraction. Pure (no I/O). Keeps light structure the
// model needs (headings, list items, table rows, mailto: addresses, image alt
// text) and drops nav/footer/script/style. Deliberately keeps sidebars: meeting
// schedules often live there.
import crypto from "node:crypto";
import * as cheerio from "cheerio";

export const MAX_REDUCED_CHARS = 60_000;
// Below this, the page is almost certainly JS-rendered (or an error shell).
export const MIN_USEFUL_CHARS = 400;

export interface Reduced {
  text: string;
  hash: string;
  truncated: boolean;
  needsBrowser: boolean;
}

export const DROP = "script,style,noscript,template,svg,iframe,canvas,nav,footer,form,[role=navigation],[aria-hidden=true]";
const BLOCK = new Set([
  "p", "div", "section", "article", "aside", "main", "header", "ul", "ol", "li", "table", "tr", "br",
  "h1", "h2", "h3", "h4", "h5", "h6", "blockquote", "dl", "dt", "dd", "figure", "figcaption", "address", "hr",
]);

export interface N {
  type: string;
  name?: string;
  data?: string;
  attribs?: Record<string, string>;
  children?: N[];
}

export function walk(n: N, out: string[]): void {
  if (n.type === "text") {
    out.push((n.data ?? "").replace(/\s+/g, " "));
    return;
  }
  if (n.type !== "tag") return;
  const name = n.name ?? "";
  if (name === "img") {
    const alt = (n.attribs?.alt ?? "").trim();
    if (alt) out.push(` [image: ${alt}] `);
    return;
  }
  const heading = /^h([1-6])$/.exec(name);
  if (BLOCK.has(name)) out.push("\n");
  if (heading) out.push("#".repeat(Number(heading[1])) + " ");
  else if (name === "li") out.push("- ");
  for (const c of n.children ?? []) walk(c, out);
  if (name === "td" || name === "th") out.push(" | ");
  if (name === "a") {
    const href = (n.attribs?.href ?? "").trim();
    if (/^mailto:/i.test(href)) out.push(` <${href.replace(/^mailto:/i, "").split("?")[0]}> `);
  }
  if (BLOCK.has(name)) out.push("\n");
}

/** The same walker the reducer uses, for a run of nodes, whitespace-normalized.
 * Structural extractors build their text with this so it stays a verbatim span of
 * the reduced text the validators check against. */
export function textOf(nodes: N[]): string {
  const out: string[] = [];
  for (const n of nodes) walk(n, out);
  return out.join("").replace(/[ \t\u00a0]+/g, " ").replace(/ *\n */g, "\n").replace(/\n{2,}/g, "\n").trim();
}

/** Parse and drop the same elements the reducer drops. JSON-LD is read first
 * because scripts are removed. */
export function loadDom(html: string): { $: cheerio.CheerioAPI; jsonld: unknown[] } {
  const $ = cheerio.load(html);
  const jsonld: unknown[] = [];
  $('script[type="application/ld+json"]').each((_, el) => {
    try {
      jsonld.push(JSON.parse($(el).contents().text()));
    } catch {
      /* malformed JSON-LD is common; ignore */
    }
  });
  $(DROP).remove();
  return { $, jsonld };
}

export function reduceHtml(html: string): Reduced {
  const { $ } = loadDom(html);
  const title = $("title").first().text().trim();
  const out: string[] = [];
  if (title) out.push(`TITLE: ${title}\n`);
  const root = ($("body").get(0) ?? $.root().get(0)) as unknown as N;
  walk(root, out);

  let text = out
    .join("")
    .replace(/[ \t\u00a0]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .replace(/( \|)+ ?(?=\n|$)/g, "")
    .trim();

  const truncated = text.length > MAX_REDUCED_CHARS;
  if (truncated) text = text.slice(0, MAX_REDUCED_CHARS);
  return {
    text,
    hash: crypto.createHash("sha256").update(text).digest("hex"),
    truncated,
    needsBrowser: text.length < MIN_USEFUL_CHARS,
  };
}
