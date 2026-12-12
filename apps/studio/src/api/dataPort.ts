import type { RuntimeFacts } from "../bridge/runtime";
import type { Capability } from "../bff/capabilities/registry";

/**
 * Where a read or write should go: the sidecar when one is reachable, or the
 * local browser store when the page is hosted with no sidecar behind it.
 */
export type DataPort = "local" | "sidecar";

/**
 * Pick the data path once per runtime from the probe results.
 *
 * Desktop always talks to its sidecar. In a browser, a sidecar is in use when
 * any `sidecar-*` capability is available, and today's behaviour is kept while
 * the probe has not answered (`unknown`). Only a fully answered list that says
 * every sidecar capability is unavailable selects the local store.
 */
export function selectDataPort(
  facts: RuntimeFacts,
  capabilities: readonly Capability[],
): DataPort {
  if (facts.host === "desktop") {
    return "sidecar";
  }
  const sidecar = capabilities.filter((capability) => capability.id.startsWith("sidecar-"));
  if (sidecar.length === 0) {
    return "sidecar";
  }
  if (sidecar.some((capability) => capability.status === "available")) {
    return "sidecar";
  }
  if (sidecar.some((capability) => capability.status === "unknown")) {
    return "sidecar";
  }
  return "local";
}

let activePort: DataPort = "sidecar";

/** The port chosen by the last capability probe. Defaults to the sidecar. */
export function currentDataPort(): DataPort {
  return activePort;
}

/** Record the port the capability subscriber resolved. */
export function setDataPort(port: DataPort): void {
  activePort = port;
}

/**
 * Whether a write queued on this device has somewhere to sync to. The sidecar
 * is the only target in this slice; #1293 replaces this with a real check.
 */
export function hasSyncTarget(): boolean {
  return activePort === "sidecar";
}
