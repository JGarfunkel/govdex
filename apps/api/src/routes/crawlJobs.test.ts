import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";

// Unearth (POST /crawl-jobs) must be gated by the same DB permission rule as
// any scribe write — checklist item 3c. Auth, permissions and the pool are mocked.

const query = vi.fn();
const canEditField = vi.fn();

vi.mock("../db", () => ({ getPool: () => ({ query }) }));
vi.mock("../permissions", () => ({ canEditField: (...a: unknown[]) => canEditField(...a) }));
vi.mock("../auth", () => ({
  authMiddleware: (req: any, _res: unknown, next: () => void) => {
    req.govdexUser = { id: "user-1" };
    next();
  },
}));

import { crawlJobsRouter } from "./crawlJobs";

let server: ReturnType<ReturnType<typeof express>["listen"]>;
let base: string;

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use(crawlJobsRouter);
  await new Promise<void>((r) => (server = app.listen(0, r)));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise((r) => server.close(r)));
beforeEach(() => {
  query.mockReset();
  canEditField.mockReset();
});

const post = (body: unknown) =>
  fetch(`${base}/crawl-jobs`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

describe("POST /crawl-jobs (Unearth)", () => {
  it("400s without jurisdictionId, before any permission or DB work", async () => {
    const res = await post({});
    expect(res.status).toBe(400);
    expect(canEditField).not.toHaveBeenCalled();
    expect(query).not.toHaveBeenCalled();
  });

  it("403s a user without scope — and deletes/queues nothing", async () => {
    canEditField.mockResolvedValue(false);
    const res = await post({ jurisdictionId: "j1" });
    expect(res.status).toBe(403);
    expect(canEditField).toHaveBeenCalledWith("user-1", "crawl_jobs", null, "j1");
    expect(query).not.toHaveBeenCalled();
  });

  it("queues a crawl for a user with scope, seeded from the DB's website", async () => {
    canEditField.mockResolvedValue(true);
    query
      .mockResolvedValueOnce({ rows: [{ website: "https://town.example.gov" }] }) // website lookup
      .mockResolvedValueOnce({ rows: [] }) // delete stale candidates
      .mockResolvedValueOnce({ rows: [{ id: "job-1" }] }); // insert
    const res = await post({ jurisdictionId: "j1", website: "https://evil.example" });
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ id: "job-1" });
    const insertParams = query.mock.calls[2][1];
    expect(insertParams).toEqual(["j1", null, "https://town.example.gov", "user-1"]); // client URL ignored
  });

  it("checks permission against the body's jurisdiction when a bodyId is given", async () => {
    canEditField.mockResolvedValue(false);
    await post({ jurisdictionId: "j1", bodyId: "b1" });
    expect(canEditField).toHaveBeenCalledWith("user-1", "crawl_jobs", null, "j1");
  });
});
