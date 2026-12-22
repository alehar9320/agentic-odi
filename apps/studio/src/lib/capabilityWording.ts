import type { Capability } from "../bff/capabilities/registry";

/**
 * One word per capability state, in exactly one place, so the bar, the popover,
 * and any future surface cannot drift into a second vocabulary.
 *
 * `unknown` is its own state: a probe that has not run yet must not read as
 * working, and it must not read as broken either. A probe that ran and failed
 * is also unknown — the honest answer is "we checked and do not know", not
 * "works here".
 */
export type CapabilityWord =
  | "Works here"
  | "Needs the local service"
  | "Needs a model"
  | "Unknown — not checked yet";

export interface CapabilityRow {
  id: string;
  label: string;
  description: string;
  word: CapabilityWord;
  reason?: string;
}

const LOCAL_IDS: Capability["id"][] = ["local-data", "local-memory", "deterministic-assistant"];
const SIDECAR_IDS: Capability["id"][] = [
  "sidecar-connectors",
  "sidecar-mcp",
  "sidecar-import",
];
const MODEL_IDS: Capability["id"][] = ["endpoint-model", "browser-model", "sidecar-llm"];

function wordFor(capability: Capability): CapabilityWord {
  if (capability.status !== "available") {
    return "Unknown — not checked yet";
  }
  if (LOCAL_IDS.includes(capability.id)) {
    return "Works here";
  }
  if (SIDECAR_IDS.includes(capability.id)) {
    return "Needs the local service";
  }
  if (MODEL_IDS.includes(capability.id)) {
    return "Needs a model";
  }
  // The registry's CapabilityId union is the nine ids above; anything that
  // reaches this branch is a capability the vocabulary does not yet describe,
  // and saying "Works here" would be a lie. It reads as unknown until someone
  // writes a word for it.
  return "Unknown — not checked yet";
}

/** Map a capability to the words the person should read. */
export function describeCapabilities(capabilities: Capability[]): CapabilityRow[] {
  return capabilities.map((capability) => ({
    id: capability.id,
    label: capability.label,
    description: capability.description,
    word: wordFor(capability),
    ...(capability.reason ? { reason: capability.reason } : {}),
  }));
}
