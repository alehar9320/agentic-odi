import { CLAIMS_PART, SURFACE_PART } from "../../assistant/convert";

export type ComposerRuntimeState =
  | "idle"
  | "thinking"
  | "streaming"
  | "approval"
  | "dictating";

export type ComposerVisualState = ComposerRuntimeState | "offline";

export interface ComposerStateInput {
  isRunning: boolean;
  isDictating: boolean;
  hasPendingApproval: boolean;
  hasAssistantOutput: boolean;
  isOffline: boolean;
}

export interface ComposerSelectorState {
  thread: {
    isRunning: boolean;
    messages: readonly {
      id?: string;
      role: string;
      content: readonly unknown[];
    }[];
  };
  composer: {
    dictation: unknown;
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/**
 * Resolve the composer's semantic visual state in strict precedence order:
 * dictating > approval > streaming > thinking > offline > idle.
 */
export function deriveComposerState(input: ComposerStateInput): ComposerVisualState {
  if (input.isDictating) return "dictating";
  if (input.hasPendingApproval) return "approval";
  if (input.isRunning && input.hasAssistantOutput) return "streaming";
  if (input.isRunning) return "thinking";
  if (input.isOffline) return "offline";
  return "idle";
}

/**
 * Pure `useAuiState` selector returning a primitive string union so `Object.is`
 * prevents per-token re-renders while streaming.
 */
export function selectComposerRuntimeState(
  state: ComposerSelectorState,
  activeTurnId?: string | null,
): ComposerRuntimeState {
  const isDictating = state.composer.dictation != null;
  const messages = state.thread.messages;
  const active =
    (activeTurnId ? messages.find((message) => message.id === activeTurnId) : undefined) ??
    (messages.length > 0 ? messages[messages.length - 1] : undefined);

  let hasPendingApproval = false;
  let hasAssistantOutput = false;

  if (active?.role === "assistant") {
    for (const rawPart of active.content) {
      if (!isRecord(rawPart)) continue;
      if (
        rawPart.type === "tool-call" &&
        isRecord(rawPart.approval) &&
        rawPart.approval.approved === undefined &&
        rawPart.result === undefined
      ) {
        hasPendingApproval = true;
      }
      if (
        (rawPart.type === "text" &&
          typeof rawPart.text === "string" &&
          rawPart.text.trim().length > 0) ||
        (rawPart.type === "data" &&
          (rawPart.name === CLAIMS_PART || rawPart.name === SURFACE_PART))
      ) {
        hasAssistantOutput = true;
      }
    }
  }

  return deriveComposerState({
    isRunning: state.thread.isRunning,
    isDictating,
    hasPendingApproval,
    hasAssistantOutput,
    isOffline: false,
  }) as ComposerRuntimeState;
}

export function resolveComposerVisualState(
  runtimeState: ComposerRuntimeState,
  isOffline: boolean,
): ComposerVisualState {
  return runtimeState === "idle" && isOffline ? "offline" : runtimeState;
}
