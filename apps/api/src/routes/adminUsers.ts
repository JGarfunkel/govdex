import { Router } from "express";
import { getPool } from "../db";
import { authMiddleware, requireAdmin } from "../auth";
import { withUser } from "../withUser";

export const adminUsersRouter = Router();

const pid = (req: { params: { id?: string | string[] } }) => String(req.params.id);

// GET /me — the signed-in user's profile (drives admin-only UI in the web app).
adminUsersRouter.get("/me", authMiddleware, (req, res) => {
  const u = req.govdexUser!;
  res.json({
    id: u.id,
    email: u.email,
    display_name: u.display_name,
    global_role: u.global_role,
    is_admin: u.global_role === "admin",
  });
});

const ROLES = ["admin", "editor", "scribe", "official", "viewer"];
const SCOPES = ["lead", "contributor"];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// One row per user with their direct jurisdiction assignments as JSON.
// Real names first: display_name, falling back to email only when unset.
const USERS_SQL = `
  select u.id, u.email, u.display_name, u.global_role,
         coalesce(
           (select json_agg(json_build_object(
                     'assignment_id', sa.id,
                     'jurisdiction_id', j.id,
                     'jurisdiction_name', j.name,
                     'concept', tc.code,
                     'scope', sa.scope) order by j.name)
              from scribe_assignments sa
              join jurisdictions j on j.id = sa.jurisdiction_id
              join type_concepts tc on tc.id = j.concept_id
             where sa.user_id = u.id),
           '[]'::json) as assignments
    from users u`;
const USERS_ORDER = " order by lower(coalesce(nullif(u.display_name, ''), u.email))";

// GET /admin/users?q= — all users (or a name/email filter, for the editor picker).
adminUsersRouter.get("/admin/users", authMiddleware, requireAdmin, async (req, res) => {
  const q = typeof req.query.q === "string" ? req.query.q.trim() : "";
  const { rows } = await getPool().query(
    `${USERS_SQL} where ($1 = '' or u.display_name ilike '%' || $1 || '%' or u.email ilike '%' || $1 || '%')${USERS_ORDER}`,
    [q],
  );
  res.json({ users: rows });
});

adminUsersRouter.get("/admin/users/:id", authMiddleware, requireAdmin, async (req, res) => {
  if (!UUID.test(pid(req))) {
    res.status(404).json({ message: "No such user" });
    return;
  }
  const { rows } = await getPool().query(`${USERS_SQL} where u.id = $1`, [pid(req)]);
  if (!rows[0]) {
    res.status(404).json({ message: "No such user" });
    return;
  }
  res.json(rows[0]);
});

// PATCH /admin/users/:id { display_name?, global_role? }
adminUsersRouter.patch("/admin/users/:id", authMiddleware, requireAdmin, async (req, res) => {
  const admin = req.govdexUser!;
  const { display_name, global_role } = req.body ?? {};
  if (!UUID.test(pid(req))) {
    res.status(404).json({ message: "No such user" });
    return;
  }
  if (global_role !== undefined) {
    if (!ROLES.includes(global_role)) {
      res.status(400).json({ message: "Invalid role" });
      return;
    }
    if (pid(req) === admin.id && global_role !== "admin") {
      res.status(400).json({ message: "You can't remove your own admin role" });
      return;
    }
  }
  if (display_name !== undefined && typeof display_name !== "string") {
    res.status(400).json({ message: "display_name must be a string" });
    return;
  }
  const updated = await withUser(admin.id, async (c) => {
    const r = await c.query(
      `update users set
         display_name = case when $2::boolean then nullif(trim($3), '') else display_name end,
         global_role = coalesce($4::global_role, global_role)
       where id = $1 returning id`,
      [pid(req), display_name !== undefined, display_name ?? null, global_role ?? null],
    );
    return r.rowCount;
  });
  if (!updated) {
    res.status(404).json({ message: "No such user" });
    return;
  }
  const { rows } = await getPool().query(`${USERS_SQL} where u.id = $1`, [pid(req)]);
  res.json(rows[0]);
});

// POST /admin/users/:id/assignments { jurisdiction_id, scope? }
adminUsersRouter.post("/admin/users/:id/assignments", authMiddleware, requireAdmin, async (req, res) => {
  const { jurisdiction_id, scope = "contributor" } = req.body ?? {};
  if (!UUID.test(pid(req)) || typeof jurisdiction_id !== "string" || !UUID.test(jurisdiction_id)) {
    res.status(400).json({ message: "user and jurisdiction_id are required" });
    return;
  }
  if (!SCOPES.includes(scope)) {
    res.status(400).json({ message: "Invalid scope" });
    return;
  }
  const pool = getPool();
  const [u, j] = await Promise.all([
    pool.query("select 1 from users where id = $1", [pid(req)]),
    pool.query("select 1 from jurisdictions where id = $1", [jurisdiction_id]),
  ]);
  if (!u.rowCount || !j.rowCount) {
    res.status(404).json({ message: "No such user or jurisdiction" });
    return;
  }
  await withUser(req.govdexUser!.id, (c) =>
    c.query(
      `insert into scribe_assignments (user_id, jurisdiction_id, scope) values ($1, $2, $3)
       on conflict (user_id, jurisdiction_id) do update set scope = excluded.scope`,
      [pid(req), jurisdiction_id, scope],
    ),
  );
  res.status(201).json({ ok: true });
});

adminUsersRouter.delete("/admin/assignments/:id", authMiddleware, requireAdmin, async (req, res) => {
  if (!UUID.test(pid(req))) {
    res.status(404).json({ message: "No such assignment" });
    return;
  }
  const n = await withUser(req.govdexUser!.id, async (c) => {
    const r = await c.query("delete from scribe_assignments where id = $1", [pid(req)]);
    return r.rowCount;
  });
  if (!n) {
    res.status(404).json({ message: "No such assignment" });
    return;
  }
  res.json({ ok: true });
});

// Direct assignees, plus people who can edit here only because they're assigned
// to a jurisdiction this one is (transitively) 'within'. Mirrors
// scribe_editable_jurisdictions' downward rule.
async function editorsOf(jurisdictionId: string) {
  const { rows } = await getPool().query(
    `with recursive up(jid) as (
       select $1::uuid
       union
       select r.to_id from jurisdiction_relations r join up on r.from_id = up.jid where r.relation = 'within'
     )
     select sa.id as assignment_id, u.id as user_id, u.email, u.display_name, u.global_role, sa.scope,
            j.id as via_jurisdiction_id, j.name as via_jurisdiction_name,
            (sa.jurisdiction_id = $1::uuid) as direct
       from scribe_assignments sa
       join users u on u.id = sa.user_id
       join jurisdictions j on j.id = sa.jurisdiction_id
      where sa.jurisdiction_id in (select jid from up)
      order by direct desc, lower(coalesce(nullif(u.display_name, ''), u.email))`,
    [jurisdictionId],
  );
  return rows;
}

// GET /admin/jurisdictions/:id/editors — full rows (ids, emails) for management.
adminUsersRouter.get("/admin/jurisdictions/:id/editors", authMiddleware, requireAdmin, async (req, res) => {
  if (!UUID.test(pid(req))) {
    res.status(404).json({ message: "No such jurisdiction" });
    return;
  }
  res.json({ editors: await editorsOf(pid(req)) });
});

// GET /jurisdictions/:id/editors — public. Names only: no emails or user ids.
adminUsersRouter.get("/jurisdictions/:id/editors", async (req, res) => {
  if (!UUID.test(pid(req))) {
    res.status(404).json({ message: "No such jurisdiction" });
    return;
  }
  const rows = await editorsOf(pid(req));
  res.json({
    editors: rows.map((r) => ({
      display_name: r.display_name?.trim() || null,
      direct: r.direct,
      via_jurisdiction_name: r.via_jurisdiction_name,
    })),
  });
});
