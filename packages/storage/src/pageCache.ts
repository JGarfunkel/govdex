import crypto from "crypto";
import zlib from "zlib";
import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
} from "@aws-sdk/client-s3";
import { assertR2Ready, getR2Bucket, getR2Client, isR2Configured, isR2Required } from "./client";

const PREFIX = "page-cache/";

// One object per unique URL, keyed by a hash of the URL so re-fetching the
// same URL overwrites in place. ingestion/spider/cache.ts uses this same
// function for its local filenames, so the two can't drift.
export function hashUrl(url: string): string {
  return crypto.createHash("sha256").update(url).digest("hex").slice(0, 24);
}

export function keyForUrl(url: string): string {
  return `${PREFIX}${hashUrl(url)}.html`;
}

export interface CachedPageMeta {
  jurisdictionId: string | null;
  sourceBodyId: string | null;
  fetchedAt: string;
  contentType: string | null;
}

export interface PutOptions {
  // Default: true where R2 is required (prod — see isR2Required), so a failed
  // upload is an error, not a silent gap in the archive. False elsewhere:
  // failures are logged and swallowed so a flaky R2 never breaks a local
  // crawl; the backfill covers the gap. Backfills pass true explicitly so
  // they can count and report failures.
  throwOnError?: boolean;
}

// Objects are stored gzipped (ContentEncoding: gzip). R2 does not compress
// for us, so callers either pass the HTML (we gzip it) or, to avoid a
// decompress/recompress round trip, bytes that are already gzipped — the
// local cache holds .html.gz files, so the backfill passes those straight
// through.
export async function putCachedPage(
  url: string,
  html: string,
  meta: CachedPageMeta,
  opts: PutOptions = {},
): Promise<boolean> {
  assertR2Ready();
  if (!isR2Configured()) return false;
  return putGzipped(url, zlib.gzipSync(html), meta, opts);
}

export async function putCachedPageGzipped(
  url: string,
  gzipped: Buffer,
  meta: CachedPageMeta,
  opts: PutOptions = {},
): Promise<boolean> {
  assertR2Ready();
  if (!isR2Configured()) return false;
  return putGzipped(url, gzipped, meta, opts);
}

async function putGzipped(url: string, body: Buffer, meta: CachedPageMeta, opts: PutOptions): Promise<boolean> {
  try {
    await getR2Client().send(
      new PutObjectCommand({
        Bucket: getR2Bucket(),
        Key: keyForUrl(url),
        Body: body,
        ContentType: meta.contentType ?? "text/html",
        ContentEncoding: "gzip",
        Metadata: {
          url: encodeURIComponent(url),
          jurisdictionid: meta.jurisdictionId ?? "",
          sourcebodyid: meta.sourceBodyId ?? "",
          fetchedat: meta.fetchedAt,
        },
      }),
    );
    return true;
  } catch (err) {
    if (opts.throwOnError ?? isR2Required()) throw err;
    console.warn(`  R2 upload failed for ${url}: ${err instanceof Error ? err.message : err}`);
    return false;
  }
}

function isGzip(buf: Uint8Array): boolean {
  return buf.length > 2 && buf[0] === 0x1f && buf[1] === 0x8b;
}

export async function getCachedPage(url: string): Promise<{ html: string; meta: CachedPageMeta } | null> {
  if (!isR2Configured()) return null;
  try {
    const res = await getR2Client().send(new GetObjectCommand({ Bucket: getR2Bucket(), Key: keyForUrl(url) }));
    const bytes = (await res.Body?.transformToByteArray()) ?? new Uint8Array();
    // Magic-byte check (not just ContentEncoding) so objects written before
    // gzip was added — raw HTML at the same keys — still read back.
    const buf = Buffer.from(bytes);
    const html = (isGzip(buf) ? zlib.gunzipSync(buf) : buf).toString("utf-8");
    const m = res.Metadata ?? {};
    return {
      html,
      meta: {
        jurisdictionId: m.jurisdictionid || null,
        sourceBodyId: m.sourcebodyid || null,
        fetchedAt: m.fetchedat ?? "",
        contentType: res.ContentType ?? null,
      },
    };
  } catch (err: any) {
    if (err?.name === "NoSuchKey") return null;
    console.warn(`  R2 read failed for ${url}: ${err instanceof Error ? err.message : err}`);
    return null;
  }
}

// Metadata-only lookup (no body transfer) — lets the backfill skip pages
// R2 already has at least as fresh as the local copy. Throws on anything
// other than "not found" so the caller doesn't mistake an outage for absence.
export async function headCachedPage(url: string): Promise<{ fetchedAt: string; gzipped: boolean } | null> {
  if (!isR2Configured()) return null;
  try {
    const res = await getR2Client().send(new HeadObjectCommand({ Bucket: getR2Bucket(), Key: keyForUrl(url) }));
    return { fetchedAt: res.Metadata?.fetchedat ?? "", gzipped: res.ContentEncoding === "gzip" };
  } catch (err: any) {
    if (err?.name === "NotFound" || err?.name === "NoSuchKey" || err?.$metadata?.httpStatusCode === 404) return null;
    throw err;
  }
}

export async function deleteCachedPage(url: string): Promise<boolean> {
  if (!isR2Configured()) return false;
  try {
    await getR2Client().send(new DeleteObjectCommand({ Bucket: getR2Bucket(), Key: keyForUrl(url) }));
    return true;
  } catch (err) {
    console.warn(`  R2 delete failed for ${url}: ${err instanceof Error ? err.message : err}`);
    return false;
  }
}
