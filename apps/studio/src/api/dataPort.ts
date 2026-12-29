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

export function isDataPortResolved(
  facts: RuntimeFacts,
  capabilities: readonly Capability[],
): boolean {
  if (facts.host === "desktop") {
    return true;
  }
  const sidecar = capabilities.filter((capability) => capability.id.startsWith("sidecar-"));
  if (sidecar.length === 0) {
    return false;
  }
  if (sidecar.some((capability) => capability.status === "available")) {
    return true;
  }
  return !sidecar.some((capability) => capability.status === "unknown");
}

let activePort: DataPort = "sidecar";
let portLatched = false;
const writeDestinations = new WeakMap<object, DataPort>();

/** The port chosen by the last capability probe. Defaults to the sidecar. */
export function currentDataPort(): DataPort {
  return activePort;
}

/**
 * Record the port explicitly (and reset the runtime latch for tests).
 */
export function setDataPort(port: DataPort): void {
  activePort = port;
  portLatched = false;
}

/**
 * Latch the data port once per runtime from the first resolved capability
 * probe. Subsequent capability refreshes keep the latched port so local writes
 * (which have no outbox rows) cannot be hidden mid-session and sidecar fallback
 * writes keep syncing.
 */
export function latchDataPort(
  facts: RuntimeFacts,
  capabilities: readonly Capability[],
): DataPort {
  if (portLatched) {
    return activePort;
  }
  if (!isDataPortResolved(facts, capabilities)) {
    return activePort;
  }
  activePort = selectDataPort(facts, capabilities);
  portLatched = true;
  return activePort;
}

/** Record which store actually completed a write result. */
export function recordWriteDestination<T>(record: T, port: DataPort): T {
  if (record !== null && typeof record === "object") {
    writeDestinations.set(record, port);
  }
  return record;
}

/** The store a completed write landed in, if recorded by `queuedWrite`. */
export function writeDestination(record: unknown): DataPort | undefined {
  if (record !== null && typeof record === "object") {
    return writeDestinations.get(record);
  }
  return undefined;
}

/**
 * Whether a write queued on this device has somewhere to sync to. The sidecar
 * is the only target in this slice; #1293 replaces this with a real check.
 */
export function hasSyncTarget(): boolean {
  return activePort === "sidecar";
}
