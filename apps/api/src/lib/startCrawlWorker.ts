// Starts the crawl-worker Cloud Run Job (cloudbuild-worker.yaml) right after a
// crawl_jobs row is queued, instead of waiting for the next Cloud Scheduler
// tick. The job drains the whole queue and exits, so extra starts are harmless
// (claiming uses `for update skip locked`).
//
// Set CRAWL_JOB_RESOURCE to the job's full resource name, e.g.
//   projects/<project>/locations/us-east1/jobs/govdex-crawl-worker
// Unset (local dev, where the worker runs in-process or in docker compose):
// does nothing. The web service's runtime service account needs
// roles/run.invoker on the job (roles/run.developer also works) — it does not
// have it by default.
//
// Best-effort: a failure is logged, never thrown. The queued row is already
// committed, and the scheduler tick is the backstop.

const THROTTLE_MS = 30_000;
let lastStart = 0;

export async function startCrawlWorker(): Promise<void> {
  const job = process.env.CRAWL_JOB_RESOURCE;
  if (!job) return;
  // A burst of edits queues several rows; one execution drains them all.
  if (Date.now() - lastStart < THROTTLE_MS) return;
  lastStart = Date.now();
  try {
    // Cloud Run's metadata server hands out an access token for the service's
    // runtime service account — no client library needed.
    const tokenRes = await fetch(
      "http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token",
      { headers: { "Metadata-Flavor": "Google" }, signal: AbortSignal.timeout(3000) },
    );
    if (!tokenRes.ok) throw new Error(`metadata token -> ${tokenRes.status}`);
    const { access_token } = (await tokenRes.json()) as { access_token: string };

    const res = await fetch(`https://run.googleapis.com/v2/${job}:run`, {
      method: "POST",
      headers: { Authorization: `Bearer ${access_token}`, "Content-Type": "application/json" },
      body: "{}",
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new Error(`${res.status} ${(await res.text()).slice(0, 300)}`);
  } catch (e) {
    lastStart = 0; // let the next queued job retry immediately
    console.error("[crawl-worker] failed to start job:", e instanceof Error ? e.message : e);
  }
}
