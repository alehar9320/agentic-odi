import type { CapabilityId } from "../bff/capabilities/registry";

/**
 * The fields of a `SecurityPolicyViolationEvent` this module reads. Kept
 * structural so a test can pass a plain object instead of constructing an
 * event the runtime may not provide.
 */
export interface SecurityPolicyViolationLike {
  effectiveDirective?: string;
  violatedDirective?: string;
  blockedURI?: string;
}

export interface HostPolicyBlock {
  capability: CapabilityId;
  reason: "blocked-by-host-policy";
  origin: string;
}

/** The origin of a URL, or `null` when it is not one (`"inline"`, `"eval"`, a blob). */
export function originOf(url: string | null | undefined): string | null {
  if (!url) {
    return null;
  }
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
}

function directive(event: SecurityPolicyViolationLike): string {
  const raw = event.effectiveDirective || event.violatedDirective || "";
  // `violatedDirective` can carry the whole policy, e.g. `connect-src 'self'; img-src *`,
  // so take the first directive and its name only.
  return raw.split(";")[0].trim().toLowerCase().split(/\s+/)[0] ?? "";
}

/**
 * Whether a curated `connect-src` list allows an origin.
 *
 * A source expression may carry a wildcard port (`http://localhost:*`), which a
 * CSP matches for any port on that host, so a comparison against the origin
 * string alone would report a supported local endpoint as refused.
 */
export function originAllowed(
  origin: string | null | undefined,
  sources: ReadonlyArray<string>,
): boolean {
  const resolved = originOf(origin);
  if (resolved === null) {
    return false;
  }
  const parsed = new URL(resolved);
  const host = `${parsed.protocol}//${parsed.hostname}`;
  return sources.some((source) => {
    const candidate = source.trim();
    if (!candidate) {
      return false;
    }
    if (candidate === resolved) {
      return true;
    }
    return candidate.endsWith(":*") && candidate.slice(0, -2) === host;
  });
}

/**
 * Maps a content-security-policy violation to the capability it blocks, or
 * `null` when the violation says nothing about the configured model endpoint.
 *
 * Only a `connect-src` block on the configured endpoint's own origin is
 * reported: that is the hosted page refusing to reach the provider the person
 * chose, and the one case where naming the cause helps.
 */
export function hostPolicyBlock(
  event: SecurityPolicyViolationLike | null | undefined,
  configuredEndpoint: string | null | undefined,
): HostPolicyBlock | null {
  if (!event || directive(event) !== "connect-src") {
    return null;
  }
  const configured = originOf(configuredEndpoint);
  const blocked = originOf(event.blockedURI);
  if (configured === null || blocked === null || configured !== blocked) {
    return null;
  }
  return { capability: "endpoint-model", reason: "blocked-by-host-policy", origin: blocked };
}
