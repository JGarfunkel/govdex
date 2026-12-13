import type { ToolDef } from "../lib/llm/client";
import { MEETING_TYPES } from "./validate";
import type { Facet } from "./prompts";

const str = (description?: string) => ({ type: "string", ...(description ? { description } : {}) });
const conf = { type: "number", minimum: 0, maximum: 1 };

export function buildTool(
  facets: Facet[],
  opts: { unseated: boolean; textKinds: Array<{ id: string; label: string; maxChars: number }> },
): ToolDef {
  const properties: Record<string, unknown> = {};
  const required: string[] = [];

  if (facets.includes("members")) {
    const item: Record<string, unknown> = {
      name_raw: str("exactly as printed"),
      full_name: str("without honorifics"),
      title: str("as printed"),
      term_text: str("verbatim, unparsed"),
      email: str("only if shown next to the name"),
      evidence_text: str("verbatim, 300 chars max"),
      confidence: conf,
    };
    if (opts.unseated) item.appointed_by_text = str("verbatim appointing authority text");
    properties.page_is_roster = { type: "boolean" };
    properties.members = {
      type: "array",
      items: { type: "object", properties: item, required: ["name_raw", "full_name", "evidence_text", "confidence"] },
    };
    required.push("page_is_roster", "members");
  }

  if (facets.includes("text")) {
    const kinds = opts.textKinds.map((k) => `${k.id} (${k.label}, max ${k.maxChars} chars)`).join("; ");
    properties.texts = {
      type: "array",
      description: `Allowed kinds: ${kinds}`,
      items: {
        type: "object",
        properties: {
          kind: { type: "string", enum: opts.textKinds.map((k) => k.id) },
          text: str("verbatim passage"),
          label_on_page: str("heading or label the passage appears under"),
          scope: { type: "string", enum: ["this_body", "parent_or_jurisdiction", "unclear"] },
          confidence: conf,
        },
        required: ["kind", "text", "scope", "confidence"],
      },
    };
    required.push("texts");
  }

  if (facets.includes("schedule")) {
    properties.schedule = {
      type: "array",
      items: {
        type: "object",
        properties: {
          meeting_type: { type: "string", enum: [...MEETING_TYPES] },
          schedule_text: str("verbatim sentence or phrase"),
          location_text: str("verbatim"),
          exceptions_text: str("verbatim"),
          as_of_text: str("verbatim year/effective text near the schedule"),
          evidence_text: str("verbatim, 300 chars max"),
          confidence: conf,
        },
        required: ["meeting_type", "schedule_text", "evidence_text", "confidence"],
      },
    };
    required.push("schedule");
  }

  properties.notes = str("optional short note about the page");
  return {
    name: "record_body_info",
    description: "Record the requested facts about the body, taken only from the page text.",
    input_schema: { type: "object", properties, required },
  };
}
