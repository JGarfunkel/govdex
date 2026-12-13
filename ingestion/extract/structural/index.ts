// Structural (rules) extraction entry point. Parses a page once and runs the facet
// extractors. Pure: no network, no DB. Plan §20.
import { loadDom, type N } from "../reduce";
import { toBlocks, toSections, type Block } from "./dom";
import { detectProfile, type Profile } from "./profiles";
import type { Page } from "./types";

export const RULES_VERSION = "rules.v1";

export function buildPage(html: string, profileOverride?: Profile | null): Page {
  const { $, jsonld } = loadDom(html);
  const profile = profileOverride === undefined ? detectProfile($, html) : profileOverride;
  let blocks: Block[] = [];
  // One query so roots come back in document order; a root nested inside another is not read twice.
  const all = profile?.contentRoots?.length ? $(profile.contentRoots.join(", ")).toArray() : [];
  const roots = all.filter((r) => !all.some((o) => o !== r && $(r).parents().toArray().includes(o)));
  if (roots.length) {
    for (const r of roots) blocks.push(...toBlocks($, r as unknown as N));
  } else {
    blocks = toBlocks($, ($("body").get(0) ?? $.root().get(0)) as unknown as N);
  }
  return {
    $,
    jsonld,
    title: $("title").first().text().replace(/\s+/g, " ").trim(),
    h1: $("h1").first().text().replace(/\s+/g, " ").trim(),
    blocks,
    sections: toSections(blocks),
    profile,
  };
}

export { extractText } from "./text";
export { extractMembers } from "./members";
export { extractSchedule } from "./schedule";
export type { Page, FacetStatus, Outcome } from "./types";
