import toolSpecs from "./toolSpecs.generated.json";

/**
 * The consent gate the browser assistant enforces.
 *
 * `toolSpecs.generated.json` is written by `scripts/export_tool_specs.py` from
 * `agentic_odi_core.contract.TOOL_SPECS` and `agentic_odi_core.consent`, so the
 * browser pauses on exactly the tools the sidecar pauses on. Nothing here is
 * hand-maintained: a tool whose effect changes in the contract changes here on
 * the next export.
 */

export interface GeneratedToolSpec {
  name: string;
  effect: string;
  needs_consent: boolean;
}

/**
 * Browser tool names that differ from the contract's. Every other name matches
 * the contract exactly.
 */
const CONTRACT_NAME: Readonly<Record<string, string>> = {
  create_job: "add_job",
};

/**
 * Local tools the contract does not declare. `get_canvas` only reads; the
 * sidecar deliberately leaves `remember` and `render_ui` ungated because
 * neither changes canvas data.
 */
const UNGATED_LOCAL_TOOLS: ReadonlySet<string> = new Set([
  "get_canvas",
  "remember",
  "render_ui",
]);

const DECLARED: ReadonlyMap<string, GeneratedToolSpec> = new Map(
  (toolSpecs as GeneratedToolSpec[]).map((spec) => [spec.name, spec]),
);

/** The contract's name for a browser tool. */
export function contractToolName(toolName: string): string {
  return CONTRACT_NAME[toolName] ?? toolName;
}

/**
 * Whether a tool call must wait for a person's approval. A tool the contract
 * does not declare is treated as acting: an undeclared tool is the one case
 * where guessing "read-only" would be unsafe.
 */
export function needsConsent(toolName: string): boolean {
  if (UNGATED_LOCAL_TOOLS.has(toolName)) {
    return false;
  }
  return DECLARED.get(contractToolName(toolName))?.needs_consent ?? true;
}
