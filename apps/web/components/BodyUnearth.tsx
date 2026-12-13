"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRefreshAfterEdit } from "./useRefreshAfterEdit";
import { useAuth } from "./AuthProvider";
import { useCanEdit } from "./JurisdictionEditContext";
import { govdexFetchJson } from "../lib/api";

// Fired on window when a job finishes so sibling client components that fetch
// their own scribe-only data (finds, proposed text) can reload.
export const UNEARTH_DONE_EVENT = "govdex:unearth-done";

interface CrawlJob {
  id: string;
  status: "queued" | "running" | "done" | "error";
  phase: "crawling" | "analyzing" | null;
  candidates_found: number;
  analysis_note: string | null;
  error: string | null;
  finished_at: string | null;
}

const ACTIVE_POLL_MS = 3000;
const IDLE_POLL_MS = 20000; // also notices a job queued elsewhere (another tab, the jurisdiction page)

function describe(job: CrawlJob): string {
  switch (job.status) {
    case "queued":
      return "Queued — waiting for the crawler…";
    case "running":
      return job.phase === "analyzing" ? "Crawled. Analyzing the page for members, text and schedule…" : "Crawling the website…";
    case "error":
      return `Last unearth failed: ${job.error ?? "unknown error"}`;
    case "done": {
      const found = `${job.candidates_found} related link${job.candidates_found === 1 ? "" : "s"} found`;
      return `Last unearth: ${found}${job.analysis_note ? `; ${job.analysis_note}` : ""}.`;
    }
  }
}

// "Unearth" for a body page: queues a crawl_jobs row for the body's website
// (POST /crawl-jobs). The worker crawls it for related channels/pages and,
// when ANTHROPIC_API_KEY is set, extracts members/text/schedule as proposals
// for scribe review. Polls GET /crawl-jobs?body=… to show progress. Shown only
// to users who can edit this jurisdiction.
export function BodyUnearth({ jurisdictionId, bodyId, website }: { jurisdictionId: string; bodyId: string; website: string | null }) {
  const refreshAfterEdit = useRefreshAfterEdit();
  const { idToken } = useAuth();
  const canEdit = useCanEdit();
  const [submitting, setSubmitting] = useState(false);
  const [job, setJob] = useState<CrawlJob | null>(null);
  const [error, setError] = useState<string | null>(null);
  const wasActive = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cancelled = useRef(false);

  const poll = useCallback(async () => {
    try {
      const { jobs } = await govdexFetchJson<{ jobs: CrawlJob[] }>(`/crawl-jobs?body=${bodyId}`, { idToken: idToken ?? undefined });
      if (cancelled.current) return;
      const latest = jobs[0] ?? null;
      setJob(latest);
      const active = Boolean(latest && (latest.status === "queued" || latest.status === "running"));
      if (wasActive.current && !active) {
        void refreshAfterEdit(); // finished: pull in whatever it changed
        window.dispatchEvent(new Event(UNEARTH_DONE_EVENT));
      }
      wasActive.current = active;
    } catch {
      // progress is best-effort
    } finally {
      if (!cancelled.current) timer.current = setTimeout(poll, wasActive.current ? ACTIVE_POLL_MS : IDLE_POLL_MS);
    }
  }, [bodyId, idToken, refreshAfterEdit]);

  useEffect(() => {
    if (!canEdit || !website) return;
    cancelled.current = false;
    poll();
    return () => {
      cancelled.current = true;
      if (timer.current) clearTimeout(timer.current);
    };
  }, [canEdit, website, poll]);

  if (!canEdit || !website) return null;

  const active = job?.status === "queued" || job?.status === "running";

  async function unearth() {
    setSubmitting(true);
    setError(null);
    try {
      await govdexFetchJson("/crawl-jobs", {
        method: "POST",
        idToken: idToken ?? undefined,
        body: JSON.stringify({ jurisdictionId, bodyId }),
      });
      // Switch to fast polling immediately.
      if (timer.current) clearTimeout(timer.current);
      wasActive.current = true;
      setJob({ id: "", status: "queued", phase: null, candidates_found: 0, analysis_note: null, error: null, finished_at: null });
      poll();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to queue crawl");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <>
      <button
        type="button"
        className="unearth-button"
        disabled={submitting || active}
        onClick={unearth}
        title="Re-crawl this body's website and analyze it for members, schedule and related info"
      >
        {submitting || active ? "Unearthing…" : "Unearth"}
      </button>
      {(error || job) && (
        <span className="entity-meta" role="status" aria-live="polite"> {error ?? describe(job!)}</span>
      )}
    </>
  );
}
