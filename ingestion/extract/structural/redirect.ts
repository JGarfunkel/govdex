// "Lazy redirect" pages: a body's website is sometimes a directory/stub page whose only
// content is a link to the body's real page ("Link: <Body Name> Page"). Find that link so
// the real page can be analyzed instead. One hop only; pure (no network).
import { loadDom } from "../reduce";
import { normalize } from "../validate";

export interface ForwardLink {
  url: string;
  text: string;
}

const STOP = new Set(["the", "of", "and", "&", "page", "website", "site", "town", "village", "city", "county"]);
const tokens = (s: string) => normalize(s).replace(/[^a-z0-9 ]+/g, " ").split(/\s+/).filter((t) => t && !STOP.has(t));
const host = (u: string) => new URL(u).hostname.replace(/^www\./, "");
const key = (u: string) => u.toLowerCase().replace(/^https?:\/\/(www\.)?/, "").replace(/[#].*$/, "").replace(/\/+$/, "");
const GENERIC = new Set(["committee", "board", "commission", "council", "task", "force", "advisory", "group", "review", "authority", "bureau"]);
const FILE = /\.(pdf|docx?|xlsx?|pptx?|zip|jpe?g|png|gif)(\?|$)/i;
// Links to documents, calendars and the like are resources about the body, not its page.
const NOT_A_PAGE = /documentcenter|calendar|agendacenter|archive\.aspx|\bpdf\b/i;
const lastSeg = (u: string) => new URL(u).pathname.replace(/\/+$/, "").split("/").pop()!.toLowerCase();

/**
 * The same-site link on `html` whose text names `bodyName` (e.g. "Lipchitz Studio Building
 * Use Study Committee Page"), if there is exactly one best candidate that is not this page.
 */
export function findForwardLink(html: string, pageUrl: string, bodyName: string): ForwardLink | null {
  const { $ } = loadDom(html);
  // The body's name in our database can differ from how its own page names itself (an
  // abbreviation: "Comp Plan Update & LWRP Committee" vs "CPU LWRP Committee"), so the page's
  // own headings and title count as names too.
  const titleBits = $("title").first().text().split(/[|\u2022\u2013\u2014]| - /).map((x) => x.trim());
  const own = tokens(bodyName);
  const distinctive = new Set(own.filter((t) => !GENERIC.has(t)));
  const derived = [...$("h1,h2").toArray().map((h) => $(h).text().replace(/\s+/g, " ").trim()), ...titleBits]
    .map(tokens)
    // a heading only counts as the body's name if it shares a distinctive word with it
    // ("Contact Us" or "Boards and Commissions" must not)
    .filter((t) => t.some((w) => distinctive.has(w)));
  const names = [own, ...derived].filter((t) => t.length >= 2); // a one-word name matches too much
  if (!names.length) return null;
  let best: (ForwardLink & { score: number }) | null = null;
  $("a[href]").each((_, a) => {
    const href = ($(a).attr("href") ?? "").trim();
    if (!href || /^(#|mailto:|tel:|javascript:)/i.test(href)) return;
    let abs: string;
    try {
      abs = new URL(href, pageUrl).toString();
      if (!/^https?:/i.test(abs) || host(abs) !== host(pageUrl) || key(abs) === key(pageUrl) || FILE.test(abs) || NOT_A_PAGE.test(abs)) return;
      if (lastSeg(abs) === lastSeg(pageUrl)) return; // a (mis-resolved) link back to this same page
    } catch {
      return;
    }
    const text = $(a).text().replace(/\s+/g, " ").trim();
    const have = new Set(tokens(text));
    if (!have.size) return;
    if (NOT_A_PAGE.test(text)) return;
    // exactly one of the names (plus "Page"/"Website"), nothing more, nothing less
    const exact = names.some((w) => w.every((t) => have.has(t)) && [...have].every((t) => w.includes(t)));
    // Looser: link text ending in "Page"/"Website" that shares a distinctive word with the body's
    // name and adds at most one more ("CPU LWRP Committee Page" for "Comp Plan Update & LWRP
    // Committee"). Ranked below an exact match.
    const loose =
      !exact &&
      /\b(page|website)\s*$/i.test(text) &&
      [...have].some((t) => distinctive.has(t)) &&
      [...have].filter((t) => !own.includes(t)).length <= 1;
    if (!exact && !loose) return;
    const extra = exact ? 0 : 5;
    const score = 10 - extra + (/\b(page|website|site|visit|more)\b/i.test(text) ? 1 : 0);
    if (!best || score > best.score) best = { url: abs, text, score };
  });
  const b = best as (ForwardLink & { score: number }) | null;
  return b ? { url: b.url, text: b.text } : null;
}
