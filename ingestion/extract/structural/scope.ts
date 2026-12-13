// Which cached pages are in scope: only pages the database recognizes as advisory
// boards (bodies with category 'advisory' and a website). Everything else the spider
// cached (home pages, departments, news) is not analyzed.
import { getPool } from "@govdex/db";

export interface ScopedBody {
  id: string;
  name: string;
  website: string;
  jurisdiction: string;
}

/** Normalize for matching a cached URL to a body's website (scheme, www, trailing slash, case). */
export const urlKey = (u: string) =>
  u.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/#.*$/, "").replace(/\/+$/, "");

export async function advisoryBodies(): Promise<ScopedBody[]> {
  const { rows } = await getPool().query<ScopedBody>(
    `select b.id, b.name, b.website, j.name as jurisdiction
       from bodies b
       join body_categories c on c.id = b.category_id
       join jurisdictions j on j.id = b.jurisdiction_id
      where c.code = 'advisory' and b.website is not null and b.website <> ''
      order by j.name, b.name`,
  );
  return rows;
}

import { listCachedPages, readCachedPage } from "../../spider/cache";
import { reduceHtml } from "../reduce";
import { anySettled, runRules } from "../rules";
import { findForwardLink } from "./redirect";

export interface Resolved {
  html: string;
  url: string;
  /** set when the body's own page was a stub and we followed its link */
  followed?: { from: string; text: string };
  /** a stub whose forward link is not in the cache */
  stubUncached?: { url: string; text: string };
}

/**
 * Cache-only version of the run.ts "lazy redirect" rule, for the reports: if the page settles
 * nothing but links to a page naming the body, use that page when it is cached.
 */
export function resolveFromCache(html: string, url: string, bodyName: string, cache: Map<string, ReturnType<typeof listCachedPages>[number]>): Resolved {
  const fwd = findForwardLink(html, url, bodyName);
  if (!fwd) return { html, url };
  const kinds = [{ id: "mission", maxChars: 1500 }, { id: "goals", maxChars: 2500 }];
  const probe = runRules(html, reduceHtml(html).text, { name: bodyName, meeting_cadence: null }, { members: true, text: true, schedule: true }, kinds);
  if (anySettled(probe)) return { html, url };
  // CivicPlus resolves /455/<any-slug> by the numeric id, so a differing slug is the same page.
  const idKey = (u: string) => /^[^/]+\/\d+(\/|$)/.test(urlKey(u)) ? urlKey(u).split("/").slice(0, 2).join("/") : null;
  const fid = idKey(fwd.url);
  const hit = cache.get(urlKey(fwd.url)) ?? (fid ? [...cache.values()].find((c) => idKey(c.url) === fid) : undefined);
  if (!hit) return { html, url, stubUncached: { url: fwd.url, text: fwd.text } };
  return { html: readCachedPage(hit), url: hit.url, followed: { from: url, text: fwd.text } };
}

export const cacheByKey = () => new Map(listCachedPages().map((e) => [urlKey(e.url), e]));
