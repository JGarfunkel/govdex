// crawl-jobs worker — polls crawl_jobs for status='queued' rows (queued by
// apps/api's propose route whenever a scribe sets/changes a jurisdiction's
// or body's website through the EditableGlyph UI) and runs the same
// seed+cascade crawl run.ts uses for batch passes, so a website edit gets
// its related-info discovery (channels, boards, emails, calendars, SaaS
// vendors) without waiting for the next scheduled `npm run govdex:spider`.
//
// Two modes. Default: long-running poller (local docker compose, a VM). With
// `--once` or CRAWL_WORKER_ONCE=1: drain the queue and exit — for a scheduled
// Cloud Run Job (cloudbuild-worker.yaml), so nothing runs or polls while idle.
// Claims one job at a time with `for update skip locked`, safe to run more
// than one instance of.
//
// Usage: npx tsx ingestion/spider/worker.ts [--once]
//
// runCrawlWorker() below is also imported directly by server/govdex.ts when
// CRAWL_IN_SERVER_THREAD=true, so local dev can get website-edit-triggered
// crawls without rebuilding/restarting the separate crawl-worker container.
import "dotenv/config";
import { pathToFileURL } from "url";
import { getPool } from "@govdex/db";
import { assertR2Ready } from "@govdex/storage";
import { crawlSeed } from "./crawlSeed";
import { pruneDeadCandidates } from "./pruneDeadCandidates";
import { extractBodyById } from "../extract/run";
import { requestRevalidate } from "../../apps/api/src/lib/revalidate";

const POLL_MS = Number(process.env.CRAWL_WORKER_POLL_MS ?? 10_000);
// A website-edit-triggered crawl follows the "Boards & Committees" hub one
// hop deep by default — same as `--recurse` on the CLI — since this is a
// single seed, not a 1600-site batch pass, so the extra politeness cost is
// worth it for a scribe waiting on the result.
const RECURSE_DEPTH = 1;

interface QueuedJob {
  id: string;
  jurisdiction_id: string | null;
  body_id: string | null;
  seed_url: string;
}

async function claimNextJob(pool: ReturnType<typeof getPool>): Promise<QueuedJob | null> {
  const { rows } = await pool.query<QueuedJob>(
    `update crawl_jobs set status = 'running', started_at = now()
       where id = (
         select id from crawl_jobs
          where status = 'queued'
          order by queued_at
          for update skip locked
          limit 1
       )
       returning id, jurisdiction_id, body_id, seed_url`,
  );
  return rows[0] ?? null;
}

async function runJob(pool: ReturnType<typeof getPool>, job: QueuedJob): Promise<void> {
  console.log(`[crawl-jobs] running ${job.id} (${job.seed_url})`);
  let jurisdictionName: string | null = null;
  if (job.jurisdiction_id) {
    const { rows } = await pool.query<{ name: string }>(`select name from jurisdictions where id = $1`, [job.jurisdiction_id]);
    jurisdictionName = rows[0]?.name ?? null;
  }
  try {
    await pool.query(`update crawl_jobs set phase = 'crawling' where id = $1`, [job.id]);
    const written = await crawlSeed(pool, job.jurisdiction_id, jurisdictionName, job.body_id, job.seed_url, RECURSE_DEPTH, job.id);
    await pool.query(`update crawl_jobs set candidates_found = $2 where id = $1`, [job.id, written]);
    console.log(`[crawl-jobs] crawled ${job.id} — ${written} candidate(s)`);

    // Scoped to just this job's own finds (not the jurisdiction's whole 'new'
    // backlog) — a scribe waiting on a website-edit-triggered crawl only
    // cares about what this crawl found, not re-checking everything else.
    if (written > 0) {
      const pruned = await pruneDeadCandidates(pool, { crawlJobId: job.id });
      if (pruned.dead > 0) console.log(`[crawl-jobs] ${job.id} — ${pruned.dead} of those rejected as dead pages`);
    }

    // Analysis step for body unearths: extract members/text/schedule as
    // scribe-review proposals. Best-effort — a failure here must not mark the
    // (already successful) crawl as errored; it is reported in analysis_note.
    let note: string | null = null;
    if (job.body_id) {
      if (!process.env.ANTHROPIC_API_KEY) {
        note = "analysis skipped: ANTHROPIC_API_KEY not set";
      } else {
        await pool.query(`update crawl_jobs set phase = 'analyzing' where id = $1`, [job.id]);
        try {
          note = await extractBodyById(job.body_id);
        } catch (err) {
          note = `analysis failed: ${err instanceof Error ? err.message : String(err)}`.slice(0, 500);
          console.error(`[crawl-jobs] ${job.id} ${note}`);
        }
      }
    }
    // Expire Next's cached pages BEFORE flipping to 'done': the UI polls for
    // 'done' and then refreshes, so the cache must already be stale by then.
    await requestRevalidate();
    await pool.query(`update crawl_jobs set status = 'done', phase = null, analysis_note = $2, finished_at = now() where id = $1`, [
      job.id,
      note,
    ]);
    console.log(`[crawl-jobs] done ${job.id}`);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await pool.query(`update crawl_jobs set status = 'error', phase = null, finished_at = now(), error = $2 where id = $1`, [
      job.id,
      message.slice(0, 2000),
    ]);
    console.error(`[crawl-jobs] ${job.id} failed: ${message}`);
    await requestRevalidate(); // a failed crawl may still have written candidates
  }
}

// Without `once`, runs until killed — process-lifecycle (restart policy, or
// the host process exiting) is the caller's job. With `once`, returns as soon
// as the queue is empty.
export async function runCrawlWorker(
  log: (msg: string) => void = console.log,
  opts: { once?: boolean } = {},
): Promise<void> {
  assertR2Ready(); // prod: refuse to boot without R2; dev: no-op
  const pool = getPool();
  log(opts.once ? "crawl-jobs worker started (draining queue, then exiting)" : `crawl-jobs worker started (polling every ${POLL_MS}ms)`);
  for (;;) {
    const job = await claimNextJob(pool);
    if (job) {
      await runJob(pool, job);
    } else if (opts.once) {
      log("crawl-jobs queue empty — exiting");
      return;
    } else {
      await new Promise((resolve) => setTimeout(resolve, POLL_MS));
    }
  }
}

const isMain = process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url;
if (isMain) {
  const once = process.argv.includes("--once") || process.env.CRAWL_WORKER_ONCE === "1";
  runCrawlWorker(console.log, { once })
    .then(() => {
      // Only reached in --once mode; the open pg pool would otherwise keep the
      // process alive until its idle timeout.
      process.exit(0);
    })
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
