// CMS profiles: config guidance for the structural extractors (profiles.json).
import type * as cheerio from "cheerio";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export type MemberLayout = "jsonld" | "cards" | "table" | "list" | "dl" | "paras";

export interface Profile {
  id: string;
  notes?: string;
  detect: { selectors?: string[]; generator?: string; html?: string[] };
  /** If any of these exist on the page, only blocks inside them are considered. */
  contentRoots?: string[];
  /** Extra heading labels by facet/kind: members, schedule, mission, goals. */
  headings?: Partial<Record<"members" | "schedule" | "mission" | "goals", string[]>>;
  /** Restrict/order member layouts for this CMS (default: all, in built-in order). */
  memberLayouts?: MemberLayout[];
}

const file = path.join(path.dirname(fileURLToPath(import.meta.url)), "profiles.json");
let cache: Profile[] | null = null;

export function loadProfiles(): Profile[] {
  if (!cache) cache = (JSON.parse(readFileSync(file, "utf8")) as { profiles: Profile[] }).profiles;
  return cache;
}

export function detectProfile($: cheerio.CheerioAPI, html: string, profiles = loadProfiles()): Profile | null {
  for (const p of profiles) {
    const d = p.detect;
    if (d.selectors?.some((s) => $(s).length > 0)) return p;
    if (d.generator) {
      const g = $('meta[name="generator"]').attr("content") ?? "";
      if (new RegExp(d.generator, "i").test(g)) return p;
    }
    if (d.html?.some((s) => html.includes(s))) return p;
  }
  return null;
}
