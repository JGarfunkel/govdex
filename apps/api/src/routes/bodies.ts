import { Router } from "express";
import type { Pool } from "pg";
import { coreBodyCreateSchema, CORE_BODY_DEFAULT_NAMES, normalizeBodyUrl } from "@govdex/shared";
import { getPool } from "../db";
import { authMiddleware } from "../auth";
import { withUser } from "../withUser";
import { canEditField } from "../permissions";

export const bodiesRouter = Router();

// POST /jurisdictions/:id/core-bodies — add the jurisdiction's chief executive
// (Mayor…) or governing body (City Council…) from its website URL. Permission is the DB's
// own can_edit_field for creating a bodies row in this jurisdiction.
bodiesRouter.post("/jurisdictions/:id/core-bodies", authMiddleware, async (req, res) => {
  const parsed = coreBodyCreateSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ message: "Invalid request body", issues: parsed.error.issues });
    return;
  }
  const input = parsed.data;
  const user = req.govdexUser!;
  const jurisdictionId = String(req.params.id);

  try {
    const result = await withUser(user.id, async (client) => {
      const { rows: jur } = await client.query("select 1 from jurisdictions where id = $1", [jurisdictionId]);
      if (!jur[0]) throw Object.assign(new Error("Jurisdiction not found"), { status: 404 });
      const allowed = await canEditField(user.id, "bodies", null, jurisdictionId);
      if (!allowed) throw Object.assign(new Error("Not permitted to create a body here"), { status: 403 });
      const { rows: cat } = await client.query("select id from body_categories where code = $1", [input.categoryCode]);
      if (!cat[0]) throw Object.assign(new Error(`Unknown body category ${input.categoryCode}`), { status: 400 });
      // The URL is the identity: a top-level body already on this URL (e.g. a
      // "Mayor's Office" promoted earlier as an advisory board) is adopted into
      // the slot instead of duplicated.
      const wanted = normalizeBodyUrl(input.website);
      const { rows: topLevel } = await client.query(
        "select id, website from bodies where jurisdiction_id = $1 and parent_body_id is null and website is not null",
        [jurisdictionId],
      );
      const match = topLevel.find((b) => normalizeBodyUrl(b.website) === wanted);
      let bodyId: string;
      let adopted = false;
      if (match) {
        await client.query("update bodies set category_id = $2, is_governmental = true where id = $1", [match.id, cat[0].id]);
        bodyId = match.id;
        adopted = true;
      } else {
        const { rows: conceptRows } = await client.query(
          "select tc.code from jurisdictions j join type_concepts tc on tc.id = j.concept_id where j.id = $1",
          [jurisdictionId],
        );
        const name = input.name ?? CORE_BODY_DEFAULT_NAMES[conceptRows[0]?.code]?.[input.categoryCode];
        if (!name) throw Object.assign(new Error("No default title for this kind of jurisdiction — provide a name"), { status: 400 });
        const { rows: dupe } = await client.query(
          "select 1 from bodies where jurisdiction_id = $1 and parent_body_id is null and lower(trim(name)) = lower(trim($2))",
          [jurisdictionId, name],
        );
        if (dupe[0]) throw Object.assign(new Error(`"${name}" already exists here with a different website`), { status: 409 });
        const { rows } = await client.query(
          `insert into bodies (jurisdiction_id, category_id, name, is_governmental, website)
           values ($1, $2, $3, true, $4) returning id`,
          [jurisdictionId, cat[0].id, name, input.website],
        );
        bodyId = rows[0].id;
      }
      await client.query("update jurisdictions set updated_at = now() where id = $1", [jurisdictionId]);
      return { bodyId, adopted };
    });
    res.status(201).json(result);
  } catch (err: any) {
    res.status(err.status ?? 500).json({ message: err.message ?? "Failed to create body" });
  }
});

// DELETE /bodies/:id — undo a mistaken body (e.g. a "Mayor's Office" promoted
// as an advisory board). Deletes the body (its seats/members/texts/channels
// cascade) and returns any candidate that was promoted into it to the triage
// queue (status 'new'), so the link is severed rather than left dangling as
// "promoted". Permission is the DB's own delete rule for bodies in this
// jurisdiction; the field-policy trigger is the backstop.
bodiesRouter.delete("/bodies/:id", authMiddleware, async (req, res) => {
  const user = req.govdexUser!;
  try {
    const result = await withUser(user.id, async (client) => {
      const { rows } = await client.query("select id, jurisdiction_id, website from bodies where id = $1 for update", [req.params.id]);
      const body = rows[0];
      if (!body) throw Object.assign(new Error("Body not found"), { status: 404 });
      const allowed = await canEditField(user.id, "bodies", null, body.jurisdiction_id);
      if (!allowed) throw Object.assign(new Error("Not permitted to remove this body"), { status: 403 });

      let restored = 0;
      if (body.website) {
        const wanted = normalizeBodyUrl(body.website);
        const { rows: promoted } = await client.query(
          "select id, target_url from candidate_links where jurisdiction_id = $1 and status = 'promoted' and link_type = 'board'",
          [body.jurisdiction_id],
        );
        const ids = promoted.filter((c) => normalizeBodyUrl(c.target_url) === wanted).map((c) => c.id);
        if (ids.length) {
          await client.query(
            "update candidate_links set status = 'new', reviewed_by = null, reviewed_at = null where id = any($1::uuid[])",
            [ids],
          );
          restored = ids.length;
        }
      }
      await client.query("delete from bodies where id = $1", [body.id]);
      await client.query("update jurisdictions set updated_at = now() where id = $1", [body.jurisdiction_id]);
      return { deleted: body.id, candidatesRestored: restored };
    });
    res.json(result);
  } catch (err: any) {
    res.status(err.status ?? 500).json({ message: err.message ?? "Failed to remove body" });
  }
});

bodiesRouter.get("/bodies/:id", async (req, res) => {
  const pool = getPool();
  const { rows } = await pool.query(
    `select b.*, bc.code as category, j.name as jurisdiction_name
       from bodies b
       join body_categories bc on bc.id = b.category_id
       join jurisdictions j on j.id = b.jurisdiction_id
      where b.id = $1`,
    [req.params.id],
  );
  const body = rows[0];
  if (!body) {
    res.status(404).json({ message: "Body not found" });
    return;
  }

  const { rows: seats } = await pool.query(
    `select s.*,
            r.id as current_role_id, r.official_id as current_official_id,
            o.full_name as current_official_name
       from seats s
       left join roles r on r.seat_id = s.id and r.end_date is null
       left join officials o on o.id = r.official_id
      where s.body_id = $1
      order by s.title`,
    [body.id],
  );
  const { rows: channels } = await pool.query(
    "select * from channels where body_id = $1 order by kind",
    [body.id],
  );
  const { rows: adoptions } = await pool.query(
    `select a.id, a.instance_url, a.first_observed, p.name as product_name, pf.code as function
       from adoptions a
       join products p on p.id = a.product_id
       left join product_functions pf on pf.id = p.function_id
      where a.body_id = $1`,
    [body.id],
  );

  const { rows: texts } = await pool.query(
    `select bt.id, bt.kind_id, k.label as kind_label, bt.text, bt.source_url, bt.verification
       from body_texts bt
       join body_text_kinds k on k.id = bt.kind_id
      where bt.body_id = $1 and bt.superseded_at is null
      order by k.label`,
    [body.id],
  );

  const { rows: members } = await pool.query(
    `select m.id, o.full_name, m.title, m.appointed_by_text, m.term_text
       from body_memberships m join officials o on o.id = m.official_id
      where m.body_id = $1 and m.end_date is null
      order by o.full_name`,
    [body.id],
  );

  res.json({
    ...body,
    jurisdiction_path: await jurisdictionPagePath(pool, body.jurisdiction_id),
    seats,
    channels,
    adoptions,
    texts,
    members,
  });
});

// URL path of a jurisdiction's own page (`ny/westchester/yonkers`), or null if
// any ancestor lacks a slug (caller falls back to the UUID permalink).
// Mirrors the routing in geoPayload.ts: state, then the top-level ancestor
// below the state (the county), then the jurisdiction itself — villages are
// peers of their town under the county, not nested under it.
async function jurisdictionPagePath(pool: Pool, jurisdictionId: string): Promise<string | null> {
  const { rows } = await pool.query<{ slug: string | null; concept: string }>(
    `with recursive chain(id, depth) as (
       select $1::uuid, 0
       union all
       select r.to_id, c.depth + 1
         from chain c
         join jurisdiction_relations r on r.from_id = c.id and r.relation = 'within'
        where c.depth < 4
     )
     select j.attributes->>'slug' as slug, tc.code as concept
       from (select distinct on (id) id, depth from chain order by id, depth) c
       join jurisdictions j on j.id = c.id
       join type_concepts tc on tc.id = j.concept_id
      order by c.depth desc`,
    [jurisdictionId],
  );
  if (rows.length === 0 || rows[0].concept !== "state") return null;
  const slugs = rows.map((r) => r.slug);
  if (slugs.some((s) => !s)) return null;
  const parts = slugs.length >= 3 ? [slugs[0], slugs[1], slugs[slugs.length - 1]] : slugs;
  return parts.join("/");
}
