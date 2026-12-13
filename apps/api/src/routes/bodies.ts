import { Router } from "express";
import type { Pool } from "pg";
import { getPool } from "../db";

export const bodiesRouter = Router();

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
      where a.body_id = $1 or (a.body_id is null and a.jurisdiction_id = $2)`,
    [body.id, body.jurisdiction_id],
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
