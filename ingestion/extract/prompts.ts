import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "prompts");
const read = (f: string) => readFileSync(path.join(dir, f), "utf8").trim();

export type Facet = "members" | "text" | "schedule";

// Version string goes into extracted_by and the skip key. Bump when the file changes.
export const PROMPT_VERSION: Record<Facet, string> = {
  members: "body_members.v1",
  text: "body_text.v1",
  schedule: "body_schedule.v1",
};

export function buildSystemPrompt(facets: Facet[], opts: { unseated: boolean }): string {
  const parts = [read("body_common.v1.md")];
  if (facets.includes("members")) {
    parts.push(read("body_members.v1.md") + (opts.unseated ? "\n" + read("body_members_unseated.v1.md") : ""));
  }
  if (facets.includes("text")) parts.push(read("body_text.v1.md"));
  if (facets.includes("schedule")) parts.push(read("body_schedule.v1.md"));
  return parts.join("\n\n");
}
