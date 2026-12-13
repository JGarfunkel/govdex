// DB access for the extraction pipeline. Proposal tables are machine-written
// staging only: nothing here writes officials/seats/roles/body_texts/
// body_memberships (acceptance does that, inside withUser).
import { getPool } from "@govdex/db";
import { normalize, type Member, type BodyText, type Schedule } from "./validate";
import type { MemberRoute } from "./routing";

export interface BodyRow {
  id: string;
  name: string;
  jurisdiction_id: string;
  jurisdiction_name: string;
  category_code: string;
  website: string | null;
  meeting_cadence: string | null;
  parent_body_id: string | null;
}

const BODY_SELECT = `
  select b.id, b.name, b.jurisdiction_id, j.name as jurisdiction_name,
         c.code as category_code, b.website, b.meeting_cadence, b.parent_body_id
    from bodies b
    join jurisdictions j on j.id = b.jurisdiction_id
    join body_categories c on c.id = b.category_id`;

export async function loadBody(id: string): Promise<BodyRow | null> {
  const { rows } = await getPool().query<BodyRow>(`${BODY_SELECT} where b.id = $1`, [id]);
  return rows[0] ?? null;
}

export async function loadJurisdictionBodies(jurisdictionId: string): Promise<BodyRow[]> {
  const { rows } = await getPool().query<BodyRow>(
    `${BODY_SELECT} where b.jurisdiction_id = $1 and b.website is not null order by b.name`,
    [jurisdictionId],
  );
  return rows;
}

export async function loadTextKinds(): Promise<Array<{ id: string; label: string; maxChars: number }>> {
  const { rows } = await getPool().query<{ id: string; label: string; max_chars: number }>(
    "select id, label, max_chars from body_text_kinds order by id",
  );
  return rows.map((r) => ({ id: r.id, label: r.label, maxChars: r.max_chars }));
}

export interface SourceRow {
  id: string;
  facets: string[];
}

export async function upsertSource(
  bodyId: string,
  url: string,
  hash: string,
  text: string,
  needsBrowser: boolean,
): Promise<SourceRow> {
  const { rows } = await getPool().query<SourceRow>(
    `insert into extraction_sources (body_id, url, content_hash, content_text, needs_browser)
     values ($1,$2,$3,$4,$5)
     on conflict (body_id, url, content_hash) do update set fetched_at = now()
     returning id, facets`,
    [bodyId, url, hash, text, needsBrowser],
  );
  return rows[0];
}

/** Existing source for this exact content, if any (read-only; used by --dry-run). */
export async function findSource(bodyId: string, url: string, hash: string): Promise<SourceRow | null> {
  const { rows } = await getPool().query<SourceRow>(
    "select id, facets from extraction_sources where body_id=$1 and url=$2 and content_hash=$3",
    [bodyId, url, hash],
  );
  return rows[0] ?? null;
}

interface Current {
  official_id: string;
  full_name: string;
  seat_id: string | null;
  seat_title: string | null;
}

/** Current holders of the body (seats) or members (unseated), for diff hints. */
export async function currentMembers(bodyId: string, route: MemberRoute): Promise<Current[]> {
  const sql =
    route === "seat"
      ? `select o.id as official_id, o.full_name, s.id as seat_id, s.title as seat_title
           from seats s join roles r on r.seat_id = s.id and r.end_date is null
           join officials o on o.id = r.official_id
          where s.body_id = $1`
      : `select o.id as official_id, o.full_name, null::uuid as seat_id, m.title as seat_title
           from body_memberships m join officials o on o.id = m.official_id
          where m.body_id = $1 and m.end_date is null`;
  const { rows } = await getPool().query<Current>(sql, [bodyId]);
  return rows;
}

export interface MemberHint {
  diff_hint: "new" | "unchanged";
  matched_official_id: string | null;
  matched_seat_id: string | null;
}

/** Advisory only (names are not identifiers): exact normalized-name match on this body. */
export function hintFor(m: Member, current: Current[]): MemberHint {
  const hit = current.find((c) => normalize(c.full_name) === normalize(m.full_name));
  if (!hit) return { diff_hint: "new", matched_official_id: null, matched_seat_id: null };
  const seatMatch = hit.seat_title && m.title && normalize(hit.seat_title) === normalize(m.title);
  return {
    diff_hint: "unchanged",
    matched_official_id: hit.official_id,
    matched_seat_id: seatMatch ? hit.seat_id : null,
  };
}

/** Current holders no longer listed. Informational only; only a scribe ends a role. */
export function departedNames(listed: Member[], current: Current[]): string[] {
  const names = new Set(listed.map((m) => normalize(m.full_name)));
  return current.filter((c) => !names.has(normalize(c.full_name))).map((c) => c.full_name);
}

export async function markFacetsRun(sourceId: string, tokens: string[]): Promise<void> {
  await getPool().query(
    `update extraction_sources
        set facets = (select array(select distinct unnest(facets || $2::text[])))
      where id = $1`,
    [sourceId, tokens],
  );
}

// Every proposal carries its own extracted_by ('rules:<ver>[:<profile>]' or
// 'model:<id>:<prompt-version>') and, for rules output, the DOM selector it came from.
interface Provenance {
  extractedBy: string;
  selector: string | null;
}

export async function replaceProposals(
  sourceId: string,
  bodyId: string,
  p: {
    members?: Array<{ m: Member; route: MemberRoute; hint: MemberHint; warnings: string[] } & Provenance>;
    texts?: Array<{ t: BodyText; targetBodyId: string; warnings: string[] } & Provenance>;
    schedule?: Array<{ s: Schedule; warnings: string[] } & Provenance>;
  },
): Promise<void> {
  const client = await getPool().connect();
  try {
    await client.query("begin");
    if (p.members) {
      await client.query("delete from member_proposals where source_id=$1 and status_id='proposed'", [sourceId]);
      for (const { m, route, hint, warnings, extractedBy, selector } of p.members) {
        await client.query(
          `insert into member_proposals
             (body_id, source_id, route, full_name, name_raw, title, term_text, appointed_by_text, email,
              evidence_text, confidence, warnings, diff_hint, matched_official_id, matched_seat_id, extracted_by,
              evidence_selector)
           values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)`,
          [bodyId, sourceId, route, m.full_name, m.name_raw, m.title, m.term_text, m.appointed_by_text, m.email,
            m.evidence_text, m.confidence, warnings, hint.diff_hint, hint.matched_official_id, hint.matched_seat_id,
            extractedBy, selector],
        );
      }
    }
    if (p.texts) {
      await client.query("delete from body_text_proposals where source_id=$1 and status_id='proposed'", [sourceId]);
      for (const { t, targetBodyId, warnings, extractedBy, selector } of p.texts) {
        await client.query(
          `insert into body_text_proposals
             (body_id, target_body_id, source_id, kind_id, text, label_on_page, scope, confidence, warnings, extracted_by,
              evidence_selector)
           values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
          [bodyId, targetBodyId, sourceId, t.kind, t.text, t.label_on_page, t.scope, t.confidence, warnings,
            extractedBy, selector],
        );
      }
    }
    if (p.schedule) {
      await client.query("delete from meeting_schedule_proposals where source_id=$1 and status_id='proposed'", [sourceId]);
      for (const { s, warnings, extractedBy, selector } of p.schedule) {
        await client.query(
          `insert into meeting_schedule_proposals
             (body_id, source_id, meeting_type, schedule_text, location_text, exceptions_text, as_of_text,
              possibly_stale, evidence_text, confidence, warnings, diff_hint, extracted_by, evidence_selector)
           values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
          [bodyId, sourceId, s.meeting_type, s.schedule_text, s.location_text, s.exceptions_text, s.as_of_text,
            s.possibly_stale, s.evidence_text, s.confidence, warnings, s.diff_hint, extractedBy, selector],
        );
      }
    }
    await client.query("commit");
  } catch (e) {
    await client.query("rollback");
    throw e;
  } finally {
    client.release();
  }
}
