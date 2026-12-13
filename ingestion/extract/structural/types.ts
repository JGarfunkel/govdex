import type * as cheerio from "cheerio";
import type { Block, Section } from "./dom";
import type { Profile } from "./profiles";

export interface Page {
  $: cheerio.CheerioAPI;
  jsonld: unknown[];
  title: string;
  h1: string;
  blocks: Block[];
  sections: Section[];
  profile: Profile | null;
}

/**
 * settled   - rules produced candidates we trust enough not to ask the model
 * unsettled - there was a signal (a label, a roster structure, a meeting phrase) but
 *             the rules could not turn it into trusted candidates: ask the model
 * empty     - no signal at all. Never read as "checked, none" (scribe action only)
 */
export type FacetStatus = "settled" | "unsettled" | "empty";

export interface Outcome<T> {
  status: FacetStatus;
  items: T[];
  notes: string[];
}
