# Page cache → R2: backfill from local, extract in the cloud

Goal: the local disk cache (`data/govdex/page-cache/`, `ingestion/spider/cache.ts`) is
pushed to R2 once, and cloud-hosted extraction (`ingestion/extract/run.ts`) reads
pages from R2 instead of re-fetching them from municipal sites.

## Current state (reviewed)

- **Write path works.** `savePage()` writes local gzip + index, then
  `putCachedPage()` (`packages/storage/src/pageCache.ts`) uploads to
  `page-cache/<sha256(url)[0:24]>.html`. Key scheme matches the local filename hash.
- **Read path is missing.** `getCachedPage()` exists in `@govdex/storage` but nothing
  calls it. `fetchRaw()` (`spider/fetcher.ts:147`) checks only `getFreshCachedPage()`
  (local disk). `extract/run.ts` goes through `politeFetch` → `fetchRaw`. So on a
  cloud box with no disk cache, extraction **re-crawls the live sites** — exactly what
  the cache exists to prevent — and the backfill alone changes nothing.
- **No listing.** Local has `index.json` (url → entry); R2 has no index and no list
  API. Reports/tools that use `listCachedPages()` (`extract/structural/report.ts`,
  `no-signal-report.ts`, `scope.ts`) can't run in the cloud.

## Problems in the backfill script

1. **False success.** `putCachedPage` swallows errors (warn + return). The script
   prints "Done — N uploaded" even if every upload failed. Needs a throwing variant
   or a boolean return.
2. **Not resumable / re-uploads everything.** Comment says "safe to re-run" (true) but
   it re-sends every byte each time. Add `HeadObject` skip when the object exists and
   its `fetchedat` metadata is >= the local entry's.
3. **Sequential.** One PUT at a time. Use a small pool (8–16 concurrent).
4. **One bad entry aborts the run.** `readCachedPage` throws if the index points at a
   missing file (e.g. after `removeCachedPage`). Wrap per-page; count and list failures.
5. **No dry-run / filter / summary.** Add `--dry-run`, `--limit N`, and a final
   uploaded / skipped / failed tally with nonzero exit on failures.
6. **Uncompressed upload.** Local is gzip; R2 gets raw HTML. Storage/egress cost is
   small now, but store gzipped (`ContentEncoding: gzip`, key stays `.html` or move to
   `.html.gz`) before the corpus grows. Decide once — changing later means re-backfill.
7. **Key hash duplicated** in `cache.ts` (`hashUrl`) and `pageCache.ts` (`keyForUrl`).
   Fine today; export one and import it so they can't drift.
8. **Deletes don't propagate.** `removeCachedPage` is local-only, so pruned
   (guarded-link) pages stay in R2 and the cloud would trust them. Add
   `deleteCachedPage()` and call it from `removeCachedPage`.

## Plan

### 1. Storage package (`packages/storage`)
- `putCachedPage` → returns `boolean`; add `{ throwOnError }` option for the backfill.
- `headCachedPage(url)` → `{ fetchedAt } | null` (HeadObject, metadata only).
- `deleteCachedPage(url)`.
- `listCachedPageKeys()` (paginated `ListObjectsV2`, prefix `page-cache/`) — for a
  future cloud-side listing. Only keyed by hash; to list by URL we need the manifest:
- Manifest: after backfill / on `savePage`, nothing extra yet. **Defer** the manifest;
  `HeadObject` metadata already carries `url` (encoded), so a list+head pass can
  rebuild an index on demand if a cloud report needs one.

### 2. Backfill script (`ingestion/tools/backfill-page-cache-to-r2.ts`)
- Flags: `--dry-run`, `--limit`, `--force` (skip the HEAD check), `--concurrency`.
- Per page: HEAD → skip if remote `fetchedat` >= local; else read, upload (throwing),
  record result. Per-page try/catch.
- Summary + exit code. Verify at the end by sampling ~20 keys via `getCachedPage`.
- Run from local only (needs `data/govdex/page-cache`, `R2_*` in `.env`).

### 3. Read-through in the fetcher (`spider/fetcher.ts` + `spider/cache.ts`)
- New async `getFreshCachedPageAsync(url)`: local first; on miss, `getCachedPage(url)`;
  if `fetchedAt` is within `MAX_CACHE_AGE_MS`, return it (and optionally write it back
  to local disk so repeated reads in one run are cheap).
- `fetchRaw` uses it in place of the sync call. Keep `getFreshCachedPage` for callers
  that need sync.
- R2 `contentType` comes back from the object; non-HTML is never cached, so no change.
- Add an env switch `PAGE_CACHE_ONLY=1` for cloud extraction: on cache miss, return
  null instead of hitting the network. Extraction in the cloud should never be the
  thing that crawls municipal sites (politeness, rate limits, no robots state).

### 4. Cloud config
- Enable the four `R2_*` secrets for the crawl-worker / extraction service
  (`cloudbuild.yaml` has them commented for the web service; the worker is deployed
  separately via `infra/crawl-worker.Dockerfile`). Web doesn't need them.
- Give the R2 token read-only access for the extraction job if it runs
  `PAGE_CACHE_ONLY`; read/write only for the crawl worker and local backfill.

### 5. Order of work
1. Storage helpers (put→boolean, head, delete). 
2. Backfill rewrite; run `--dry-run`, then real run; confirm count matches
   `index.json` size.
3. Fetcher read-through + `PAGE_CACHE_ONLY`.
4. Test: unset local cache dir, point at R2, run `extract/run.ts` on a few bodies;
   confirm zero network fetches and identical output to the local run.
5. Delete propagation; export shared key hash.

## Status
- **Done (steps 1, 2, 5):** storage helpers (`putCachedPage` → boolean, `putCachedPageGzipped`,
  `headCachedPage`, `deleteCachedPage`, shared `hashUrl`); backfill rewritten (HEAD-skip,
  concurrency, dry-run/limit/force, failure summary, read-back verify); `removeCachedPage`
  now async and deletes from R2.
- **Gzip decided:** gzipped by us before upload (R2 doesn't compress), `ContentEncoding: gzip`,
  same `.html` key so old raw objects are overwritten in place. `getCachedPage` detects gzip by
  magic bytes, so raw objects still read. Backfill uploads the local `.html.gz` bytes as-is.
- **Not done:** step 3 (fetcher read-through + `PAGE_CACHE_ONLY`), step 4 (cloud secrets),
  first real backfill run.

## Environment policy
- **Prod always writes to R2; dev is optional** (backfill covers gaps). Required when
  `NODE_ENV=production` or `R2_REQUIRED=1` (`R2_REQUIRED=0` opts out).
- Required ⇒ `assertR2Ready()` at crawl-worker start (won't boot without `R2_*`), and
  `putCachedPage*` throws on upload failure instead of warn-and-continue.
- `fetchRaw` now calls `savePage` outside its fetch `try`, so an R2 failure fails the job
  rather than being treated as "host unreachable" and backing the site off.
- Not done: other long-running entry points that write the cache (batch spider `run.ts`,
  extraction) don't call `assertR2Ready()` yet; they'd still fail per-write in prod.

## Open questions
- ~~Gzip in R2 now?~~ Yes, done.
- Should the cloud extraction ever be allowed to fetch on miss, or strictly
  cache-only? (Recommend strictly cache-only; misses get queued for the crawl worker.)
- Do the structural reports (`report.ts`, `no-signal-report.ts`) need to run in the
  cloud? If yes, the manifest/listing work in step 1 stops being deferrable.
