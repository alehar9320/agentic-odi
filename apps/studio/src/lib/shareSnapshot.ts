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
    snapshot.outcomes = payload.outcomes;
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
  const written = writer.write(bytes).then(() => writer.close());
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

function isSnapshotPayload(value: unknown): value is SharedArtifactPayload {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const candidate = value as Partial<SharedArtifactPayload>;
  return (
    (candidate.kind === "landscape" || candidate.kind === "vision") &&
    typeof candidate.expires_at === "string" &&
    typeof candidate.generated_at === "string" &&
    (candidate.source === "local" || candidate.source === "mcp" || candidate.source === "seed")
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
