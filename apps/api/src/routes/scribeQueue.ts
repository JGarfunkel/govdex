import { Router } from "express";
import { getPool } from "../db";
import { authMiddleware } from "../auth";

export const scribeQueueRouter = Router();

// GET /user/queue — the acting user's profile, their editable jurisdictions
// (scribe_editable_jurisdictions) and the bodies within them needing
// attention (unverified, or a channel whose status is still 'unknown').
scribeQueueRouter.get("/user/queue", authMiddleware, async (req, res) => {
  const user = req.govdexUser!;
  const pool = getPool();

  const { rows: jurisdictions } = await pool.query(
    `select e.jurisdiction_id, e.grant_reason, j.name, tc.code as concept
       from scribe_editable_jurisdictions($1) e
       join jurisdictions j on j.id = e.jurisdiction_id
       join type_concepts tc on tc.id = j.concept_id
      order by j.name`,
    [user.id],
  );

  // Only the explicit grants (scribe_assignments), not the expanded scope.
  const { rows: assignments } = await pool.query(
    `select a.jurisdiction_id, a.scope, j.name, tc.code as concept
       from scribe_assignments a
       join jurisdictions j on j.id = a.jurisdiction_id
       join type_concepts tc on tc.id = j.concept_id
      where a.user_id = $1
      order by j.name`,
    [user.id],
  );

  const jurisdictionIds = jurisdictions.map((j) => j.jurisdiction_id);
  let needsAttention: any[] = [];
  if (jurisdictionIds.length > 0) {
    const { rows } = await pool.query(
      `select b.id as body_id, b.name as body_name, b.jurisdiction_id, j.name as jurisdiction_name,
              b.verification = 'unverified' as body_unverified,
              exists (select 1 from channels c where c.body_id = b.id and c.status = 'unknown') as has_unknown_channel
         from bodies b
         join jurisdictions j on j.id = b.jurisdiction_id
        where b.jurisdiction_id = any($1)
          and (b.verification = 'unverified'
               or exists (select 1 from channels c where c.body_id = b.id and c.status = 'unknown'))
        order by j.name, b.name`,
      [jurisdictionIds],
    );
    needsAttention = rows;
  }

  res.json({
    profile: {
      email: user.email,
      display_name: user.display_name,
      global_role: user.global_role,
      is_admin: user.global_role === "admin",
    },
    jurisdictions,
    assignments,
    needsAttention,
  });
});
