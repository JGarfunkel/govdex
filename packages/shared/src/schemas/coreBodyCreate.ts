import { z } from "zod";

// Body for POST /jurisdictions/:id/core-bodies — a scribe seeds a
// jurisdiction's top-level chief executive (Mayor, Supervisor, County
// Executive…) or governing body (City Council, Town Board…) from its web page
// URL, without waiting for the spider to find a link. The URL is the input and
// the identity: an existing body with the same URL is adopted rather than
// duplicated. The title is optional and defaults by jurisdiction concept.
export const CORE_BODY_CATEGORIES = ["chief_executive", "official_elected"] as const;
export type CoreBodyCategory = (typeof CORE_BODY_CATEGORIES)[number];

export const coreBodyCreateSchema = z.object({
  categoryCode: z.enum(CORE_BODY_CATEGORIES),
  website: z.string().trim().url().refine((u) => /^https?:\/\//i.test(u), "must be an http(s) URL"),
  name: z.string().trim().min(1).optional(),
});

export type CoreBodyCreateInput = z.infer<typeof coreBodyCreateSchema>;

// Default title per jurisdiction concept — only a label for the new row.
export const CORE_BODY_DEFAULT_NAMES: Record<string, Record<CoreBodyCategory, string>> = {
  city: { chief_executive: "Mayor", official_elected: "City Council" },
  town: { chief_executive: "Supervisor", official_elected: "Town Board" },
  village: { chief_executive: "Mayor", official_elected: "Board of Trustees" },
  county: { chief_executive: "County Executive", official_elected: "County Legislature" },
};

// Scheme, "www.", query/fragment and trailing slashes don't make two URLs
// different offices.
export function normalizeBodyUrl(u: string): string {
  try {
    const url = new URL(u);
    return `${url.hostname.replace(/^www\./i, "")}${url.pathname.replace(/\/+$/, "")}`.toLowerCase();
  } catch {
    return u.trim().toLowerCase();
  }
}

// A body's name says when it is the jurisdiction's own top-level office rather
// than a board or department: "The Mayor's Office", "County Executive" → the
// chief executive; "City Council", "Board of Trustees" → the governing body.
// Shared so the spider's guess, the promote form's default and any server
// check agree. null = no opinion.
export function guessCoreBodyCategory(name: string): CoreBodyCategory | null {
  if (/\b(mayor|county executive|supervisor|governor|village president)\b/i.test(name)) return "chief_executive";
  if (
    /\b(city council|common council|town council|town board|county legislature|county board|board of (trustees|aldermen|legislators|supervisors|selectmen)|select board|board of selectmen)\b/i.test(
      name,
    )
  ) {
    return "official_elected";
  }
  return null;
}
