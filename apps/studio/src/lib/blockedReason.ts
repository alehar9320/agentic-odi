import type { CapabilityId } from "../bff/capabilities/registry";

/**
 * What a person can do about a block. A reason always names one real control,
 * never a documentation link: the point of explaining in place is that the
 * next step is right there.
 */
export type BlockedActionKind =
  | "start-sidecar"
  | "add-model"
  | "install-connector"
  | "connect-source"
  | "keep-working";

export interface BlockedReason {
  /** One sentence, second person, present tense. */
  sentence: string;
  action: { label: string; kind: BlockedActionKind };
}

/**
 * The one vocabulary for a blocked action. Keyed by every capability the
 * registry models, so a new capability cannot ship without wording — the
 * exhaustiveness test fails first.
 */
const REASONS: Record<CapabilityId, BlockedReason> = {
  "local-data": {
    sentence: "This browser cannot store your work, so nothing can be saved here.",
    action: { label: "Check storage", kind: "keep-working" },
  },
  "local-memory": {
    sentence: "This browser cannot keep a local copy, so memory is unavailable.",
    action: { label: "Check storage", kind: "keep-working" },
  },
  "deterministic-assistant": {
    sentence: "The built-in assistant is unavailable, so the agent cannot answer yet.",
    action: { label: "Check what works here", kind: "keep-working" },
  },
  "browser-model": {
    sentence: "This browser has no built-in model, so the agent needs one you configure.",
    action: { label: "Add a model", kind: "add-model" },
  },
  "endpoint-model": {
    sentence: "No model endpoint is reachable, so the agent cannot answer.",
    action: { label: "Add a model", kind: "add-model" },
  },
  "sidecar-llm": {
    sentence: "Local-service models are an optional add-on. Connect the local service to use them.",
    action: { label: "Start the local service", kind: "start-sidecar" },
  },
  "chat-resume": {
    sentence: "Resuming a dropped reply is an optional local-service feature. Connect the local service to resume replies.",
    action: { label: "Start the local service", kind: "start-sidecar" },
  },
  "sidecar-connectors": {
    sentence: "Connectors are an optional local-service add-on. Connect the local service to add external data sources.",
    action: { label: "Start the local service", kind: "start-sidecar" },
  },
  "sidecar-mcp": {
    sentence: "External MCP servers are an optional local-service add-on. Connect the local service to run your own tools.",
    action: { label: "Start the local service", kind: "start-sidecar" },
  },
  "sidecar-import": {
    sentence: "Importing from another machine is an optional local-service add-on. Connect the local service to import.",
    action: { label: "Start the local service", kind: "start-sidecar" },
  },
  remedies: {
    sentence: "Nothing computes suggested fixes yet, so the panel shows labelled examples.",
    action: { label: "See what works here", kind: "keep-working" },
  },
  "session-verbatims": {
    sentence: "Nothing reads customer quotes yet, so the panel shows labelled examples.",
    action: { label: "See what works here", kind: "keep-working" },
  },
};

/** Why an action is blocked, in one sentence, with one thing to do about it. */
export function blockedReason(capability: CapabilityId): BlockedReason {
  return REASONS[capability];
}

/**
 * The same sentence shape for a model endpoint this page's own
 * content-security policy refuses to call — the host's policy in a hosted
 * tab, the app's bundled policy in the desktop shell. The origin is named
 * because that is the only fact that tells a person which provider was
 * rejected; the action opens model settings, where a supported provider is
 * one click away.
 */
export const HOST_POLICY_PREFIX = "This page's security policy can only call approved model providers.";

export function hostPolicyBlockedReason(origin: string): BlockedReason {
  return {
    sentence: `${HOST_POLICY_PREFIX} ${origin} isn't one of them.`,
    action: { label: "Use a supported provider", kind: "add-model" },
  };
}

/** Every reason, so a test can prove no registry key is left without wording. */
export function blockedReasons(): ReadonlyArray<[CapabilityId, BlockedReason]> {
  return Object.entries(REASONS) as ReadonlyArray<[CapabilityId, BlockedReason]>;
}
