import { Router } from "express";
import { getPool } from "../db";
import { authMiddleware } from "../auth";
import { withUser } from "../withUser";
import { canEditField } from "../permissions";

export const memberProposalsRouter = Router();

// GET /bodies/:id/member-proposals — people the extractor found listed on this
// body's page, awaiting a scribe's decision (ingestion/extract; never public
// until promoted).
memberProposalsRouter.get("/bodies/:id/member-proposals", authMiddleware, async (req, res) => {
  const { rows } = await getPool().query(
    `select p.id, p.route, p.full_name, p.title, p.term_text, p.appointed_by_text, p.email,
            p.evidence_text, p.confidence, p.warnings, p.diff_hint,
            p.matched_official_id, p.matched_seat_id, s.url as source_url
       from member_proposals p
       join extraction_sources s on s.id = p.source_id
      where p.body_id = $1 and p.status_id = 'proposed'
      order by p.diff_hint asc, p.full_name`,
    [req.params.id],
  );
  res.json({ proposals: rows });
});

// POST /member-proposals/:id/promote — a scribe accepts a proposed member.
//  route 'membership' (advisory/appointed boards): adds a body_memberships row.
//  route 'seat' (elected/executive bodies): adds a role in the seat the scribe
//    picks (body must already have the seat; the DB's capacity trigger still applies).
// The person is the advisory matched official when there is one, otherwise a
// new officials row — names aren't identifiers, so the scribe is the dedupe step.
memberProposalsRouter.post("/member-proposals/:id/promote", authMiddleware, async (req, res) => {
  const user = req.govdexUser!;
  const seatId = typeof req.body?.seatId === "string" ? req.body.seatId : null;
  try {
    const result = await withUser(user.id, async (client) => {
      const { rows } = await client.query(
        `select p.*, s.url as source_url, b.jurisdiction_id
           from member_proposals p
           join extraction_sources s on s.id = p.source_id
           join bodies b on b.id = p.body_id
          where p.id = $1 for update of p`,
        [req.params.id],
      );
      const p = rows[0];
      if (!p) throw Object.assign(new Error("Proposal not found"), { status: 404 });
      if (p.status_id !== "proposed") throw Object.assign(new Error(`Proposal is already ${p.status_id}`), { status: 409 });
      if (p.diff_hint === "unchanged") {
        throw Object.assign(new Error("Already on file for this body — dismiss it instead"), { status: 409 });
      }
      const table = p.route === "seat" ? "roles" : "body_memberships";
      if (!(await canEditField(user.id, table, null, p.jurisdiction_id))) {
        throw Object.assign(new Error("Not permitted to add members to this body"), { status: 403 });
      }
      if (!(await canEditField(user.id, "officials", null, p.jurisdiction_id)) && !p.matched_official_id) {
        throw Object.assign(new Error("Not permitted to add people here"), { status: 403 });
      }

      let officialId: string | null = p.matched_official_id;
      if (!officialId) {
        const { rows: o } = await client.query(`insert into officials (full_name, source_url) values ($1, $2) returning id`, [
          p.full_name,
          p.source_url,
        ]);
        officialId = o[0].id as string;
      }

      if (p.route === "seat") {
        if (!seatId) throw Object.assign(new Error("Pick the seat this person holds"), { status: 400 });
        const { rows: seatRows } = await client.query(`select id from seats where id = $1 and body_id = $2`, [seatId, p.body_id]);
        if (!seatRows[0]) throw Object.assign(new Error("That seat isn't on this body"), { status: 400 });
        await client.query(`insert into roles (seat_id, official_id, source_url) values ($1, $2, $3)`, [seatId, officialId, p.source_url]);
      } else {
        await client.query(
          `insert into body_memberships (body_id, official_id, title, appointed_by_text, term_text, source_url)
           values ($1, $2, $3, $4, $5, $6)`,
          [p.body_id, officialId, p.title, p.appointed_by_text, p.term_text, p.source_url],
        );
      }
      await client.query(`update member_proposals set status_id = 'verified', reviewed_by = $1, reviewed_at = now() where id = $2`, [
        user.id,
        p.id,
      ]);
      return { proposalId: p.id, status: "verified" };
    });
    res.json(result);
  } catch (err: any) {
    res.status(err.status ?? 500).json({ message: err.message ?? "Failed to promote member" });
  }
});

// POST /member-proposals/:id/reject — dismiss (wrong, or already on file).
memberProposalsRouter.post("/member-proposals/:id/reject", authMiddleware, async (req, res) => {
  const user = req.govdexUser!;
  try {
    const result = await withUser(user.id, async (client) => {
      const { rows } = await client.query(
        `select p.id, p.status_id, b.jurisdiction_id
           from member_proposals p join bodies b on b.id = p.body_id
          where p.id = $1 for update of p`,
        [req.params.id],
      );
      const p = rows[0];
      if (!p) throw Object.assign(new Error("Proposal not found"), { status: 404 });
      if (p.status_id !== "proposed") throw Object.assign(new Error(`Proposal is already ${p.status_id}`), { status: 409 });
      if (!(await canEditField(user.id, "member_proposals", null, p.jurisdiction_id))) {
        throw Object.assign(new Error("Not permitted to review proposals here"), { status: 403 });
      }
      await client.query(`update member_proposals set status_id = 'rejected', reviewed_by = $1, reviewed_at = now() where id = $2`, [
        user.id,
        p.id,
      ]);
      return { proposalId: p.id, status: "rejected" };
    });
    res.json(result);
  } catch (err: any) {
    res.status(err.status ?? 500).json({ message: err.message ?? "Failed to reject member" });
  }
});
