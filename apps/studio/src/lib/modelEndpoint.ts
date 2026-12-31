/**
 * Whether a model endpoint is configured, decided in one place.
 *
 * Two callers need the same answer — the chat orchestrator picking a provider and
 * the capability registry reporting what is available — and a disagreement between
 * them shows a person a "no model" warning for an endpoint that is in fact answering.
 *
 * A key is required everywhere except a private network. A loopback or RFC1918 host
 * is on the person's own machine or LAN, where a keyless server (Ollama, LM Studio) is
 * the normal shape; a public host with no key is a misconfiguration, not an endpoint.
 */

export interface ModelEndpointConfig {
  base_url: string;
  api_key: string;
  model: string;
}

/**
 * The shipped placeholder that means "this endpoint needs no key" — the shape a
 * self-hosted model (Ollama, LM Studio) has, and the default settings ship
 * (see `EMPTY_CONFIG` in `state/settings/SettingsContext.tsx`). Settings persist
 * the address and the model name but deliberately never the key, so a fresh page
 * arrives carrying this value. It is not a credential: a caller that treats it
 * as one says a public endpoint is configured when nothing the person entered
 * is there (#1285).
 */
export const PLACEHOLDER_API_KEY = "local";

function normalizeHost(hostname: string): string {
  return hostname.replace(/^\[|\]$/g, "").toLowerCase();
}

function parseIpv4(host: string): number[] | null {
  const octets = host.split(".").map((part) => Number(part));
  if (octets.length !== 4 || octets.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return null;
  }
  return octets;
}

/**
 * Whether `hostname` names this machine (`localhost`, `*.localhost`, `::1`, or
 * `127.0.0.0/8`). Loopback HTTP never leaves the device, so a browser-held key
 * may travel to it without TLS (#1285).
 */
export function isLoopbackHost(hostname: string): boolean {
  const host = normalizeHost(hostname);
  if (host === "localhost" || host.endsWith(".localhost") || host === "::1") {
    return true;
  }
  const octets = parseIpv4(host);
  return octets !== null && octets[0] === 127;
}

/**
 * Whether `baseUrl` uses `https:` or targets a loopback `http:` host. Non-loopback
 * `http://` (or any non-HTTP(S)) endpoint would transmit a secret in cleartext.
 */
export function isHttpsOrLoopbackUrl(baseUrl: string): boolean {
  let url: URL;
  try {
    url = new URL(baseUrl);
  } catch {
    return false;
  }
  const protocol = url.protocol.toLowerCase();
  if (protocol === "https:") {
    return true;
  }
  if (protocol === "http:") {
    return isLoopbackHost(url.hostname);
  }
  return false;
}

/**
 * The sidecar's own proxy, in the shapes a person may actually write it: localhost or
 * 127.0.0.1 or ::1, any case, with or without a trailing slash. It names a loopback
 * address, but it is the sidecar rather than a model server the browser may call
 * directly, so it never counts as a configured endpoint.
 */
export function isSidecarProxy(baseUrl: string): boolean {
  let url: URL;
  try {
    url = new URL(baseUrl);
  } catch {
    return false;
  }
  const host = normalizeHost(url.hostname);
  const loopback = host === "localhost" || host === "::1" || host.startsWith("127.");
  const path = url.pathname.replace(/\/+$/, "").toLowerCase();
  return loopback && url.port === "8001" && path === "/v1";
}

export function isPrivateHost(hostname: string): boolean {
  const host = normalizeHost(hostname);

  if (isLoopbackHost(host) || host === "0.0.0.0") {
    return true;
  }

  const octets = parseIpv4(host);
  if (!octets) {
    return false;
  }
  const [a, b] = octets;
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

/** True when a request could be sent to this endpoint right now. */
export function isEndpointConfigured(config: ModelEndpointConfig): boolean {
  const baseUrl = config.base_url.trim();
  if (!baseUrl || !config.model.trim()) {
    return false;
  }
  if (isSidecarProxy(baseUrl)) {
    return false;
  }
  if (config.api_key.trim()) {
    return true;
  }

  let hostname: string;
  try {
    hostname = new URL(baseUrl).hostname;
  } catch {
    return false;
  }
  return isPrivateHost(hostname);
}

/** The same question asked of stored settings, which name the field differently. */
export function isEndpointConfiguredForSettings(settings: {
  base_url: string;
  api_key: string;
  model_name: string;
}): boolean {
  return isEndpointConfigured({
    base_url: settings.base_url,
    api_key: settings.api_key,
    model: settings.model_name,
  });
}

/** Where this page itself is hosted: on the person's device or on a hosted origin. */
export type EndpointFacts = {
  originClass: "device" | "hosted";
};

/** Whether this page can reach the endpoint right now.
 *
 * A device page reaches endpoints on its own machine or LAN. A hosted page cannot
 * reach a private (localhost / RFC1918) endpoint, so a local model is device-only
 * when opened from a hosted page. The sidecar proxy and public hosts are reachable
 * from either. */
export type EndpointReachability = "reachable" | "device-only";

export function endpointReachability(
  config: ModelEndpointConfig,
  facts: EndpointFacts,
): EndpointReachability {
  const baseUrl = config.base_url.trim();
  if (!baseUrl || !config.model.trim()) {
    return "device-only";
  }
  if (isSidecarProxy(baseUrl)) {
    return "reachable";
  }
  let hostname: string;
  try {
    hostname = new URL(baseUrl).hostname;
  } catch {
    return "device-only";
  }
  if (isPrivateHost(hostname)) {
    return facts.originClass === "device" ? "reachable" : "device-only";
  }
  return "reachable";
}
