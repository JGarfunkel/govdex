-- Progress reporting for crawl_jobs: which step a running job is in, and a
-- one-line result of the analysis (extraction) step, for the body page's
-- Unearth progress display.
alter table crawl_jobs add column phase        text;  -- 'crawling' | 'analyzing' while running; null otherwise
alter table crawl_jobs add column analysis_note text; -- e.g. '3 members, 1 text, 2 schedule'; or why analysis was skipped
