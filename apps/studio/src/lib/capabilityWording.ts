import { capabilityGroup, type Capability } from "../bff/capabilities/registry";

/**
 * One word per capability state, in exactly one place, so the bar, the popover,
 * and any future surface cannot drift into a second vocabulary.
 *
 * `unknown` is its own state: a probe that has not run yet must not read as
 * working, and it must not read as broken either. A probe that ran and failed
 * is also unknown — the honest answer is "we checked and do not know", not
 * "works here". The groups come from the registry's exhaustive
 * `capabilityGroup` table (#517), so a new capability cannot be added without
 * a group and a word.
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

function wordFor(capability: Capability): CapabilityWord {
  if (capability.status !== "available") {
    return "Unknown — not checked yet";
  }
  const group = capabilityGroup(capability.id);
  if (group === "device") {
    return "Works here";
  }
  if (group === "sidecar") {
    return "Needs the local service";
  }
  return "Needs a model";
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
