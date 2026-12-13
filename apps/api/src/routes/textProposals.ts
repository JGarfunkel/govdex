import { Router } from "express";
import { getPool } from "../db";
import { authMiddleware } from "../auth";
import { withUser } from "../withUser";
import { canEditField } from "../permissions";

export const textProposalsRouter = Router();

// GET /bodies/:id/text-proposals — body text (mission, …) the extractor found
// on this body's page, still awaiting a scribe's decision. Machine-written
// (ingestion/extract); nothing here is public until promoted into body_texts.
textProposalsRouter.get("/bodies/:id/text-proposals", authMiddleware, async (req, res) => {
  const { rows } = await getPool().query(
    `select p.id, p.body_id, p.target_body_id, tb.name as target_body_name,
            p.kind_id, k.label as kind_label, p.text, p.label_on_page, p.scope,
            p.confidence, p.warnings, s.url as source_url, p.created_at
       from body_text_proposals p
       join body_text_kinds k on k.id = p.kind_id
       join bodies tb on tb.id = p.target_body_id
       join extraction_sources s on s.id = p.source_id
      where p.body_id = $1 and p.status_id = 'proposed'
      order by k.label, p.created_at desc`,
    [req.params.id],
  );
  res.json({ proposals: rows });
});

// POST /text-proposals/:id/promote — a scribe accepts the proposed text as the
// target body's current body_texts row for that kind. The previous current row
// is superseded (kept, never deleted). Permission: the DB's own rule on
// body_texts for the target body's jurisdiction.
textProposalsRouter.post("/text-proposals/:id/promote", authMiddleware, async (req, res) => {
  const user = req.govdexUser!;
  try {
    const result = await withUser(user.id, async (client) => {
      const { rows } = await client.query(
        `select p.*, s.url as source_url, tb.jurisdiction_id as target_jurisdiction_id
           from body_text_proposals p
           join extraction_sources s on s.id = p.source_id
           join bodies tb on tb.id = p.target_body_id
          where p.id = $1 for update of p`,
        [req.params.id],
      );
      const p = rows[0];
      if (!p) throw Object.assign(new Error("Proposal not found"), { status: 404 });
      if (p.status_id !== "proposed") throw Object.assign(new Error(`Proposal is already ${p.status_id}`), { status: 409 });
      if (!(await canEditField(user.id, "body_texts", null, p.target_jurisdiction_id))) {
        throw Object.assign(new Error("Not permitted to set this body's text"), { status: 403 });
      }
      await client.query(
        `update body_texts set superseded_at = now() where body_id = $1 and kind_id = $2 and superseded_at is null`,
        [p.target_body_id, p.kind_id],
      );
      await client.query(`insert into body_texts (body_id, kind_id, text, source_url) values ($1, $2, $3, $4)`, [
        p.target_body_id,
        p.kind_id,
        p.text,
        p.source_url,
      ]);
      await client.query(`update body_text_proposals set status_id = 'verified', reviewed_by = $1, reviewed_at = now() where id = $2`, [
        user.id,
        p.id,
      ]);
      return { proposalId: p.id, status: "verified" };
    });
    res.json(result);
  } catch (err: any) {
    res.status(err.status ?? 500).json({ message: err.message ?? "Failed to promote text" });
  }
});

// POST /text-proposals/:id/reject — dismiss a proposal that's wrong or unwanted.
textProposalsRouter.post("/text-proposals/:id/reject", authMiddleware, async (req, res) => {
  const user = req.govdexUser!;
  try {
    const result = await withUser(user.id, async (client) => {
      const { rows } = await client.query(
        `select p.id, p.status_id, tb.jurisdiction_id
           from body_text_proposals p join bodies tb on tb.id = p.target_body_id
          where p.id = $1 for update of p`,
        [req.params.id],
      );
      const p = rows[0];
      if (!p) throw Object.assign(new Error("Proposal not found"), { status: 404 });
      if (p.status_id !== "proposed") throw Object.assign(new Error(`Proposal is already ${p.status_id}`), { status: 409 });
      if (!(await canEditField(user.id, "body_text_proposals", null, p.jurisdiction_id))) {
        throw Object.assign(new Error("Not permitted to review proposals here"), { status: 403 });
      }
      await client.query(`update body_text_proposals set status_id = 'rejected', reviewed_by = $1, reviewed_at = now() where id = $2`, [
        user.id,
        p.id,
      ]);
      return { proposalId: p.id, status: "rejected" };
    });
    res.json(result);
  } catch (err: any) {
    res.status(err.status ?? 500).json({ message: err.message ?? "Failed to reject text" });
  }
});
