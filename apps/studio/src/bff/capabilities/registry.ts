import { authHeaders } from "../../api/studioApi";
import { apiUrl } from "../../bridge/desktopBridge";
import { hostPolicyBlockedReason } from "../../lib/blockedReason";
import {
  hostPolicyBlock,
  originAllowed,
  originOf,
  type HostPolicyBlock,
  type SecurityPolicyViolationLike,
} from "../../lib/cspViolation";
import {
  endpointReachability,
  isEndpointConfiguredForSettings,
  isPrivateHost,
} from "../../lib/modelEndpoint";
import { storagePersisted } from "../storageFacts";
import type { StudioConfig } from "../../types";
import { browserModelProbe } from "./browserModel";
import { CAPABILITY_CATALOG, type CapabilityId, type CapabilityStatus } from "./catalog";

// The catalog owns the ids, labels, and descriptions; re-exporting the id type
// keeps existing imports working without churning every call site.
export type { CapabilityId, CapabilityStatus } from "./catalog";

export interface Capability {
  id: CapabilityId;
  label: string;
  description: string;
  status: CapabilityStatus;
  reason?: string;
}

export interface CapabilityProbe {
  id: CapabilityId;
  /**
   * `unproven` means the probe could not establish an answer either way; it is
   * reported as `unknown`, never as `available`. `status` overrides both when a
   * probe has a specific answer of its own (`downloadable`).
   */
  check(
    settings: StudioConfig,
  ): Promise<{ ok: boolean; status?: CapabilityStatus; reason?: string; unproven?: boolean }>;
}

/** Which store the BFF actually opened, told to the registry at construction. */
export type LocalEngine = "indexeddb" | "memory";

/** The memory-fallback sentence: shown on the capability rows and the receipts. */
export const LOCAL_SESSION_ONLY_REASON =
  "This session only — this browser cannot keep your work after the tab closes. Export before closing.";

/** The durable-but-unpromised sentence: kept, but only until the browser needs room. */
export const LOCAL_EVICTION_REASON =
  "This browser may clear this site's data under storage pressure.";

const localStatuses: Record<CapabilityId, Capability> = {
  "local-data": {
    id: "local-data",
    label: "Local canvas data",
    description: "Jobs, steps, and outcomes stored in your browser.",
    status: "available",
  },
  "local-memory": {
    id: "local-memory",
    label: "Local memory and conversations",
    description: "Observations, conversation history, and context stored locally.",
    status: "available",
  },
  "deterministic-assistant": {
    id: "deterministic-assistant",
    label: "Deterministic assistant",
    description: "Answers about your canvas and updates it without a model.",
    status: "available",
  },
  "browser-model": {
    id: "browser-model",
    label: "Browser built-in model",
    description: "Uses the browser's built-in large language model when present.",
    status: "unavailable",
  },
  "endpoint-model": {
    id: "endpoint-model",
    label: "Configured",
    description: "Calls the model endpoint you configured in Settings directly.",
    status: "unavailable",
  },
  "sidecar-llm": {
    id: "sidecar-llm",
    label: "Sidecar model proxy",
    description: "Streams model responses through the local Python sidecar.",
    status: "unavailable",
  },
  "sidecar-connectors": {
    id: "sidecar-connectors",
    label: "Sidecar connectors",
    description: "Adds third-party data sources through the sidecar.",
    status: "unavailable",
  },
  "sidecar-mcp": {
    id: "sidecar-mcp",
    label: "Sidecar MCP",
    description: "Runs MCP servers through the sidecar.",
    status: "unavailable",
  },
  "sidecar-import": {
    id: "sidecar-import",
    label: "Sidecar import",
    description: "Imports canvas data and memory from a reachable sidecar.",
    status: "unavailable",
  },
};

import { browserLlmRouter } from "../chat/localRouter";

/** Probe a same-origin sidecar route. In the browser this is the Worker
 * origin; in Tauri it is the local sidecar at 127.0.0.1:8100. When
 * `capabilityId` is given the route is expected to return a capabilities
 * manifest and the probe only succeeds if that capability is advertised
 * as available. This keeps the Worker's local-only manifest (which marks
 * sidecar capabilities unavailable) from being mistaken for a real sidecar. */
async function probeSidecar(path: string, capabilityId?: CapabilityId): Promise<boolean> {
  try {
    const response = await fetch(apiUrl(path), {
      headers: authHeaders(),
      signal: AbortSignal.timeout(2000),
    });
    if (!response.ok) {
      return false;
    }
    if (!capabilityId) {
      return true;
    }
    const body = (await response.json()) as { capabilities?: Array<{ id: string; available?: boolean }> };
    return body.capabilities?.some(
      (capability) => capability.id === capabilityId && capability.available === true,
    ) ?? false;
  } catch {
    return false;
  }
}

/**
 * The origins the same-origin capabilities manifest says `connect-src` allows,
 * or `null` when this page is not served by a Worker that states them. A
 * sidecar or a static host answers without the list, and an absent list proves
 * nothing about the policy, so it must never be read as "nothing is allowed".
 */
async function fetchAllowedOrigins(): Promise<string[] | null> {
  try {
    const response = await fetch(apiUrl("/api/capabilities"), {
      headers: authHeaders(),
      signal: AbortSignal.timeout(2000),
    });
    if (!response.ok) {
      return null;
    }
    const body = (await response.json()) as { llm_origins?: unknown };
    if (!Array.isArray(body.llm_origins)) {
      return null;
    }
    return body.llm_origins.filter((source): source is string => typeof source === "string");
  } catch {
    return null;
  }
}

async function probeMcp(mcpUrl: string): Promise<boolean> {
  try {
    const response = await fetch(apiUrl("/api/health/mcp"), {
      method: "POST",
      headers: { "Content-Type": "application/json", ...authHeaders() },
      body: JSON.stringify({ mcp_url: mcpUrl }),
      signal: AbortSignal.timeout(2000),
    });
    if (!response.ok) {
      return false;
    }
    const body = (await response.json()) as { reachable?: boolean };
    return body.reachable === true;
  } catch {
    return false;
  }
}

/** The same loopback rule `modelEndpoint.ts` uses before it calls a host private. */
function isLoopbackHost(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, "").toLowerCase();
  return host === "localhost" || host.endsWith(".localhost") || host === "::1" || host.startsWith("127.");
}

export class CapabilityRegistry {
  /** The endpoint the last probe saw, so a violation can be matched against it
   * without every listener reading settings again. */
  private configuredEndpoint: string | null = null;
  /** An endpoint origin this page's own policy refused, once observed. */
  private blockedOrigin: string | null = null;
  /** The engine behind the local rows, once the BFF names it; null until then. */
  private localEngine: LocalEngine | null = null;
  private readonly hostPolicyListeners = new Set<(origin: string | null) => void>();

  private readonly probes: CapabilityProbe[] = [
    {
      id: "browser-model",
      check: async () => {
        const result = await browserModelProbe().availability();
        return {
          ok: result.status === "available",
          status: result.status,
          ...(result.reason ? { reason: result.reason } : {}),
        };
      },
    },
    {
      id: "endpoint-model",
      // Present in Settings is not the same as answering. Reachability is only
      // proven when the page and the endpoint sit on the same side: a hosted
      // page can reach a public endpoint, a device page a loopback one. Anything
      // else is configured, not checked (#515).
      check: async (settings) => {
        if (!isEndpointConfiguredForSettings(settings)) {
          return { ok: false };
        }
        const originClass = isPrivateHost(window.location.hostname) ? "device" : "hosted";
        const reachability = endpointReachability(
          {
            base_url: settings.base_url,
            api_key: settings.api_key,
            model: settings.model_name,
          },
          { originClass },
        );
        if (reachability === "device-only") {
          return {
            ok: false,
            reason:
              "This endpoint is on your machine. A hosted page cannot reach it; use the desktop app or open the Studio on this device.",
          };
        }
        let hostname: string;
        try {
          hostname = new URL(settings.base_url.trim()).hostname;
        } catch {
          hostname = "";
        }
        const proven =
          hostname === ""
            ? true
            : originClass === "hosted"
              ? !isPrivateHost(hostname)
              : isLoopbackHost(hostname);
        return proven ? { ok: true } : { ok: true, unproven: true };
      },
    },
    {
      id: "sidecar-llm",
      check: async () => ({ ok: await probeSidecar("/api/capabilities", "sidecar-llm") }),
    },
    {
      id: "sidecar-connectors",
      check: async () => ({ ok: await probeSidecar("/api/connectors") }),
    },
    {
      id: "sidecar-mcp",
      check: async (settings) => ({ ok: await probeMcp(settings.mcp_url) }),
    },
    {
      id: "sidecar-import",
      check: async () => ({ ok: await probeSidecar("/api/capabilities", "sidecar-import") }),
    },
  ];

  async statuses(settings: StudioConfig): Promise<Capability[]> {
    this.configuredEndpoint = settings.base_url || null;
    // A recorded block names one endpoint. Changing the endpoint makes the
    // sentence untrue, so it clears before anything is probed.
    if (this.blockedOrigin !== null && this.blockedOrigin !== originOf(this.configuredEndpoint)) {
      this.setBlockedOrigin(null);
    }
    const results = await Promise.all(
      this.probes.map(async (probe) => {
        let status: CapabilityStatus;
        let reason: string | undefined;
        try {
          const result = await probe.check(settings);
          status =
            result.status ??
            (result.ok ? (result.unproven ? "unknown" : "available") : "unavailable");
          reason = result.reason;
        } catch (error) {
          status = "unavailable";
          reason = error instanceof Error ? error.message : "Probe failed.";
        }
        return { id: probe.id, status, ...(reason ? { reason } : {}) };
      }),
    );
    const byId = new Map<CapabilityId, { status: CapabilityStatus; reason?: string }>(
      results.map((result) => [result.id, result]),
    );

    // Every row takes its label, description, and group from the catalog, so a
    // change to the catalog moves the Worker and the SPA together. The status
    // source is the id: the four `sidecar-*` rows come from their probes, the
    // two model probes answer for themselves, and the local rows are always
    // available — corrected by withLocalFacts for the store that actually
    // opened (memory fallback / eviction risk), as on main. No id list is
    // kept beside the catalog.
    const known = await Promise.all(
      CAPABILITY_CATALOG.map(async (definition): Promise<Capability> => {
        const probed = byId.get(definition.id);
        if (probed) {
          return {
            ...definition,
            status: probed.status,
            ...(probed.reason ? { reason: probed.reason } : {}),
          };
        }
        if (definition.group === "local") {
          return this.withLocalFacts({ ...definition, status: "available" });
        }
        return {
          ...definition,
          status: "unavailable",
          reason: "No probe reports this capability yet.",
        };
      }),
    );
    const blockedOrigin = this.blockedOrigin ?? (await this.preflightOrigin(settings));
    if (blockedOrigin === null) {
      return known;
    }
    // A host policy blocks one capability. The rest of the list is untouched:
    // a refused provider must never read as a refused sidecar (#516).
    return known.map((capability) =>
      capability.id === "endpoint-model"
        ? {
            ...capability,
            status: "unavailable",
            reason: hostPolicyBlockedReason(blockedOrigin).sentence,
          }
        : capability,
    );
  }

  /**
   * Record which store the BFF opened (#519). The BFF owns both the store and
   * this registry singleton, so it names the engine at construction; until it
   * does, the local rows keep their static answers rather than guessing.
   */
  setLocalEngine(engine: LocalEngine | null): void {
    this.localEngine = engine;
  }

  /**
   * One local row, corrected for the store that actually opened. The static
   * manifest claims "available" sight unseen; a memory fallback (private
   * browsing, a refused IndexedDB) keeps nothing after the tab closes, so it
   * reads "unknown" with that said plainly. "unknown" blocks nothing —
   * `capabilityGate` stops only at "unavailable" — so writes keep working
   * while the receipt repeats where they live. A durable store the browser
   * has not promised to keep stays available, with the eviction risk named.
   */
  private async withLocalFacts(base: Capability): Promise<Capability> {
    if (this.localEngine === "memory") {
      return { ...base, status: "unknown", reason: LOCAL_SESSION_ONLY_REASON };
    }
    if (this.localEngine === "indexeddb" && (await storagePersisted()) === false) {
      return { ...base, reason: LOCAL_EVICTION_REASON };
    }
    return base;
  }

  /** The origin this page's policy refused, while it is still the configured
   * endpoint. `null` once the endpoint changes or nothing was refused. */
  hostPolicyOrigin(): string | null {
    return this.blockedOrigin;
  }

  /** Watch for a recorded or cleared host-policy block. Returns its unsubscribe. */
  onHostPolicyChange(listener: (origin: string | null) => void): () => void {
    this.hostPolicyListeners.add(listener);
    return () => {
      this.hostPolicyListeners.delete(listener);
    };
  }

  /**
   * Record a `securitypolicyviolation` this page observed.
   *
   * Only a block on the configured endpoint's own origin is kept: a policy that
   * refused some other host says nothing about the model, and recording it would
   * turn an unrelated refusal into a wrong explanation of the model.
   */
  observeHostPolicyViolation(
    event: SecurityPolicyViolationLike | null | undefined,
    configuredEndpoint: string | null | undefined = this.configuredEndpoint,
  ): HostPolicyBlock | null {
    const block = hostPolicyBlock(event, configuredEndpoint);
    if (block === null) {
      return null;
    }
    this.setBlockedOrigin(block.origin);
    return block;
  }

  private setBlockedOrigin(origin: string | null): void {
    if (this.blockedOrigin === origin) {
      return;
    }
    this.blockedOrigin = origin;
    for (const listener of this.hostPolicyListeners) {
      listener(origin);
    }
  }

  /**
   * The pre-flight half of #1295: a hosted page asks the Worker which origins its
   * `connect-src` allows and says so before the first call fails. A device page
   * has no host policy to satisfy, and a manifest without the list proves
   * nothing, so both answer `null`.
   */
  private async preflightOrigin(settings: StudioConfig): Promise<string | null> {
    const configuredOrigin = originOf(this.configuredEndpoint);
    if (configuredOrigin === null || !isEndpointConfiguredForSettings(settings)) {
      return null;
    }
    if (isPrivateHost(window.location.hostname)) {
      return null;
    }
    const sources = await fetchAllowedOrigins();
    if (sources === null) {
      return null;
    }
    return originAllowed(configuredOrigin, sources) ? null : configuredOrigin;
  }
}

export const capabilityRegistry = new CapabilityRegistry();
