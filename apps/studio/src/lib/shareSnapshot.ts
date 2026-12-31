/**
 * A read-only landscape carried in the URL fragment.
 *
 * The sidecar mints tokens; a browser with no sidecar has nowhere to mint one.
 * A snapshot is the smallest honest substitute: the payload is deflated and
 * base64url-encoded into `#s=…`, a part of the URL browsers never send to any
 * server. It is a copy, not a capability — it cannot be revoked and it does not
 * update when the sender edits — and the page says so.
 *
 * The payload is the same `SharedArtifactPayload` the token route returns, so
 * the reader's page renders either one unchanged.
 */

import { PRODUCT_NAME } from "./brand";
import { downloadFile } from "./download";
import { formatOpportunityScore, isUnderserved } from "./odi";
import { formatShareExpiry } from "./share";
import type { SharedArtifactPayload } from "../types";

/** The prefix that lets a decoder tell a snapshot from garbage. */
export const SNAPSHOT_VERSION = "v1.";

/** A fragment longer than this is a file, not a link. */
export const MAX_FRAGMENT = 8000;

export type SnapshotResult =
  | { tooLarge: false; fragment: string }
  | { tooLarge: true; length: number };

export interface SnapshotOptions {
  /** Evidence text is the sender's own words; it is left out unless asked for. */
  includeEvidence?: boolean;
}

/**
 * The payload a snapshot may carry.
 *
 * Outcomes and scores travel; evidence travels only when the sender opts in,
 * because a quote names a customer and a link cannot be taken back.
 */
export function snapshotPayload(
  payload: SharedArtifactPayload,
  options: SnapshotOptions = {},
): SharedArtifactPayload {
  const snapshot: SharedArtifactPayload = {
    kind: payload.kind,
    expires_at: payload.expires_at,
    generated_at: payload.generated_at,
    source: payload.source,
  };
  if (payload.jobs) {
    snapshot.jobs = payload.jobs;
  }
  if (payload.outcomes) {
    snapshot.outcomes = options.includeEvidence
      ? payload.outcomes
      : payload.outcomes.map((outcome) => {
          if (outcome.evidence === undefined) {
            return outcome;
          }
          const copy = { ...outcome };
          delete copy.evidence;
          return copy;
        });
  }
  if (payload.vision) {
    snapshot.vision = payload.vision;
  }
  if (options.includeEvidence && payload.evidence) {
    snapshot.evidence = payload.evidence;
  }
  return snapshot;
}

function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** Decoded bytes, or `null` for anything that is not base64url. */
function fromBase64Url(text: string): Uint8Array | null {
  if (!/^[A-Za-z0-9_-]+$/.test(text)) {
    return null;
  }
  const padded = text.replace(/-/g, "+").replace(/_/g, "/");
  const withPadding = padded + "=".repeat((4 - (padded.length % 4)) % 4);
  try {
    const binary = atob(withPadding);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  } catch {
    return null;
  }
}

async function readAll(stream: ReadableStream<Uint8Array>): Promise<Uint8Array> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) {
      break;
    }
    chunks.push(value);
    total += value.length;
  }
  const joined = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    joined.set(chunk, offset);
    offset += chunk.length;
  }
  return joined;
}

async function pump(
  transform: CompressionStream | DecompressionStream,
  bytes: Uint8Array,
): Promise<Uint8Array> {
  const writer = transform.writable.getWriter();
  // A corrupt input rejects both sides; the reader's rejection is the one that
  // carries the reason, so the writer's is handled and dropped here.
  const written = writer.write(new Uint8Array(bytes)).then(() => writer.close());
  written.catch(() => {});
  return readAll(transform.readable);
}

function deflate(bytes: Uint8Array): Promise<Uint8Array> {
  return pump(new CompressionStream("deflate-raw"), bytes);
}

function inflate(bytes: Uint8Array): Promise<Uint8Array> {
  return pump(new DecompressionStream("deflate-raw"), bytes);
}

/** Encode a payload into a fragment, or report that it does not fit a link. */
export async function encodeSnapshot(
  payload: SharedArtifactPayload,
  options: SnapshotOptions = {},
): Promise<SnapshotResult> {
  const json = JSON.stringify(snapshotPayload(payload, options));
  const compressed = await deflate(new TextEncoder().encode(json));
  const fragment = SNAPSHOT_VERSION + toBase64Url(compressed);
  if (fragment.length > MAX_FRAGMENT) {
    return { tooLarge: true, length: fragment.length };
  }
  return { tooLarge: false, fragment };
}

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isSnapshotPayload(value: unknown): value is SharedArtifactPayload {
  if (!isObjectRecord(value)) {
    return false;
  }
  const candidate = value as Partial<SharedArtifactPayload>;
  const validSource =
    candidate.source === "local" ||
    candidate.source === "mcp" ||
    candidate.source === "seed" ||
    candidate.source === "browser";
  return (
    (candidate.kind === "landscape" || candidate.kind === "vision") &&
    typeof candidate.expires_at === "string" &&
    typeof candidate.generated_at === "string" &&
    validSource &&
    (candidate.jobs === undefined ||
      (Array.isArray(candidate.jobs) && candidate.jobs.every(isObjectRecord))) &&
    (candidate.outcomes === undefined ||
      (Array.isArray(candidate.outcomes) && candidate.outcomes.every(isObjectRecord))) &&
    (candidate.evidence === undefined ||
      (Array.isArray(candidate.evidence) && candidate.evidence.every(isObjectRecord))) &&
    (candidate.vision === undefined || typeof candidate.vision === "string")
  );
}

/**
 * Decode a fragment. Anything malformed — a wrong prefix, broken base64,
 * missing bytes, or a payload that is not a share — is `null`, never a throw:
 * a link someone mistyped is not a crash.
 */
export async function decodeSnapshot(value: string): Promise<SharedArtifactPayload | null> {
  if (!value.startsWith(SNAPSHOT_VERSION)) {
    return null;
  }
  const bytes = fromBase64Url(value.slice(SNAPSHOT_VERSION.length));
  if (!bytes) {
    return null;
  }
  try {
    const json = new TextDecoder().decode(await inflate(bytes));
    const parsed: unknown = JSON.parse(json);
    return isSnapshotPayload(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * A self-contained, read-only HTML document for snapshots that outgrow a URL
 * fragment. No external scripts, no network requests, and every string escaped.
 */
export function snapshotHtmlDocument(payload: SharedArtifactPayload): string {
  const title = payload.kind === "vision" ? "Vision" : "Opportunity landscape";
  const expiry = formatShareExpiry(payload.expires_at);
  const outcomes = payload.outcomes ?? [];
  const evidence = payload.evidence ?? [];

  const sampleBanner =
    payload.source === "seed"
      ? `<p class="sample" role="status"><strong>Sample data.</strong> Nothing here comes from the sender's own research.</p>`
      : "";

  const outcomesHtml = outcomes.length
    ? `<ul class="outcomes">${outcomes
        .map((outcome) => {
          const hotClass = isUnderserved(outcome.opportunity_score) ? " outcome--hot" : "";
          const id = escapeHtml(outcome.id ?? "");
          const score = escapeHtml(formatOpportunityScore(outcome.opportunity_score));
          const statement = escapeHtml(outcome.statement ?? "Untitled outcome");
          const importance = escapeHtml(
            outcome.importance === null || outcome.importance === undefined
              ? "—"
              : String(outcome.importance),
          );
          const satisfaction = escapeHtml(
            outcome.satisfaction === null || outcome.satisfaction === undefined
              ? "—"
              : String(outcome.satisfaction),
          );
          return `<li class="outcome${hotClass}">
            <div class="outcome__head">
              <span class="outcome__id">${id}</span>
              <span class="badge">Opportunity ${score}</span>
            </div>
            <p class="outcome__statement">${statement}</p>
            <p class="outcome__meta">Importance <b>${importance}</b> · Satisfaction <b>${satisfaction}</b></p>
          </li>`;
        })
        .join("")}</ul>`
    : `<p class="empty">No opportunities were shared.</p>`;

  const evidenceHtml = evidence.length
    ? `<ul class="evidence">${evidence
        .map((item) => {
          const name = escapeHtml(item.name ?? item.source_name ?? "Evidence");
          const content = item.content
            ? `<p class="evidence__content">${escapeHtml(item.content)}</p>`
            : "";
          return `<li class="evidence__item">
            <p class="evidence__name">${name}</p>
            ${content}
          </li>`;
        })
        .join("")}</ul>`
    : `<p class="empty">No evidence was shared.</p>`;

  const bodyHtml =
    payload.kind === "vision"
      ? `<section class="section">
          ${
            payload.vision
              ? `<blockquote class="vision">${escapeHtml(payload.vision)}</blockquote>`
              : `<p class="empty">This vision holds no words.</p>`
          }
        </section>`
      : `<section class="section">
          <h2>Opportunities</h2>
          ${outcomesHtml}
        </section>
        <section class="section">
          <h2>Evidence</h2>
          ${evidenceHtml}
        </section>`;

  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>${escapeHtml(title)} | ${escapeHtml(PRODUCT_NAME)}</title>
    <style>
      :root { color-scheme: dark light; }
      * { box-sizing: border-box; }
      body { margin: 0; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; background: Canvas; color: CanvasText; }
      main { max-width: 720px; margin: 0 auto; padding: 48px 24px 64px; display: flex; flex-direction: column; gap: 24px; }
      .status { margin: 0; opacity: 0.78; font-size: 0.92rem; }
      .head { display: flex; flex-direction: column; gap: 6px; padding-bottom: 18px; border-bottom: 1px solid color-mix(in srgb, currentColor 16%, transparent); }
      .eyebrow { margin: 0; opacity: 0.68; font-size: 0.72rem; font-weight: 600; letter-spacing: 0.08em; text-transform: uppercase; }
      h1 { margin: 0; font-size: 1.8rem; font-weight: 650; }
      .expiry { margin: 0; opacity: 0.78; font-size: 0.82rem; }
      .sample { margin: 0; padding: 12px 14px; border: 1px solid color-mix(in srgb, currentColor 28%, transparent); border-radius: 10px; font-size: 0.82rem; }
      .section { display: flex; flex-direction: column; gap: 12px; }
      h2 { margin: 0; font-size: 0.95rem; font-weight: 620; }
      .empty { margin: 0; opacity: 0.68; font-size: 0.84rem; }
      .outcomes, .evidence { display: flex; flex-direction: column; gap: 10px; margin: 0; padding: 0; list-style: none; }
      .outcome, .evidence__item { padding: 12px 14px; border: 1px solid color-mix(in srgb, currentColor 16%, transparent); border-radius: 12px; }
      .outcome--hot { border-color: color-mix(in srgb, LinkText 45%, transparent); }
      .outcome__head { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
      .outcome__id { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 0.72rem; font-weight: 600; color: LinkText; }
      .badge { font-size: 0.74rem; font-weight: 600; color: LinkText; }
      .outcome__statement { margin: 8px 0; font-size: 0.92rem; line-height: 1.5; }
      .outcome__meta { margin: 0; opacity: 0.74; font-size: 0.76rem; }
      .evidence__name { margin: 0; opacity: 0.78; font-size: 0.76rem; font-weight: 600; }
      .evidence__content { margin: 6px 0 0; padding-left: 10px; border-left: 2px solid color-mix(in srgb, currentColor 24%, transparent); font-size: 0.86rem; line-height: 1.55; }
      .vision { margin: 0; font-size: 1.05rem; line-height: 1.6; }
      @media print { body { background: Canvas; color: CanvasText; } }
    </style>
  </head>
  <body>
    <main class="shared-page">
      <p class="status" role="note">This is a copy of the landscape. It won't update when the sender edits.</p>
      <header class="head">
        <p class="eyebrow">${escapeHtml(PRODUCT_NAME)}</p>
        <h1>${escapeHtml(title)}</h1>
        <p class="expiry">Shared read-only${expiry ? ` · ${escapeHtml(expiry)}` : ""}</p>
      </header>
      ${sampleBanner}
      ${bodyHtml}
    </main>
  </body>
</html>
`;
}

export function snapshotFilename(payload: SharedArtifactPayload): string {
  const datePart = /^\d{4}-\d{2}-\d{2}/.test(payload.generated_at)
    ? payload.generated_at.slice(0, 10)
    : new Date().toISOString().slice(0, 10);
  return `agentic-odi-landscape-${datePart}.html`;
}

export function downloadSnapshotHtml(payload: SharedArtifactPayload): void {
  downloadFile(
    snapshotHtmlDocument(payload),
    snapshotFilename(payload),
    "text/html;charset=utf-8",
  );
}
