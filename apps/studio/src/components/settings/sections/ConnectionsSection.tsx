import {
  DEVICE_ONLY_REASON,
  LOCAL_EVICTION_REASON,
  LOCAL_SESSION_ONLY_REASON,
  capabilityGroup,
  groupCapabilities,
  type Capability,
} from "../../../bff/capabilities/registry";
import { HOST_POLICY_PREFIX, blockedReason } from "../../../lib/blockedReason";
import type { ConnectorListItem, ConnectorPreset, StudioConfig, StudioError } from "../../../types";
import { FailurePanel } from "../../FailurePanel";
import { StatusDot } from "../../status/StatusDot";
import { SavedField, SectionSaveLine } from "../SavedField";
import { useSectionSaves } from "../saves";
import { validateMcpUrl } from "../validation";

const PRESET_AREAS: ConnectorPreset["area"][] = [
  "voice-of-customer",
  "quantitative-data",
  "market-intelligence",
  "strategy-alignment",
  "knowledge-output",
];

const AREA_LABELS: Record<ConnectorPreset["area"], string> = {
  "voice-of-customer": "Voice of customer & qualitative research",
  "quantitative-data": "Quantitative data & opportunity scoring",
  "market-intelligence": "Market & competitive intelligence",
  "strategy-alignment": "Product strategy & backlog alignment",
  "knowledge-output": "Strategy & knowledge management output",
};

type Reach = boolean | null;

/**
 * The sentence beside a capability row (#517): the one blocked-reason
 * vocabulary, unless the probe already composed a more specific cause.
 * The session-only store (#519), the eviction risk on an otherwise durable
 * store, the host-policy refusal naming its origin (#1295), the device-only
 * endpoint, and the downloadable browser-model setup reason (#801) each carry
 * a fact the generic per-capability sentence does not, so those pass through
 * verbatim. Any other probe detail is raw and stays hidden behind the generic
 * sentence.
 */
function specificReason(capability: Capability): string | null {
  const reason = capability.reason;
  if (
    (capability.status === "downloadable" && reason !== undefined) ||
    reason === LOCAL_SESSION_ONLY_REASON ||
    reason === LOCAL_EVICTION_REASON ||
    reason?.startsWith(HOST_POLICY_PREFIX) ||
    reason?.startsWith(DEVICE_ONLY_REASON)
  ) {
    return reason;
  }
  return null;
}

interface ConnectionsSectionProps {
  settings: StudioConfig;
  saveSettings: (config: StudioConfig) => void;
  /** Model reachability for the status row; null means "not checked". */
  modelHealthy: Reach;
  /** Sidecar reachability; null means "unknown". */
  sidecarKnown: Reach;
  /** Local FastMCP reachability. */
  mcpKnown: boolean;
  capabilities: Capability[];
  connectors: ConnectorListItem[];
  connectorsError: StudioError | null;
  connectorsLoading: boolean;
  presets: ConnectorPreset[];
  presetError: StudioError | null;
  presetsLoading: boolean;
  refreshConnectors: () => Promise<void>;
  refreshPresets: () => Promise<void>;
  addConnector: (payload: { preset: string }) => Promise<void>;
  deleteConnector: (name: string) => Promise<void>;
  openCustomize: () => void;
}

/**
 * The studio bridge, the service status rows, and the connector catalog.
 *
 * The bridge URL is the only editable value here; the status rows below it are
 * read from the services themselves. A URL that is not an address is refused
 * beside the field, so the working bridge keeps answering.
 *
 * This section reads its own three sources — the bridge field, the installed
 * connector list, and the preset catalog — and reports each one's failure in
 * place. A connector fetch that fails shows an error here and leaves the Model
 * section, composed beside it, untouched.
 */
export function ConnectionsSection({
  settings,
  saveSettings,
  modelHealthy,
  sidecarKnown,
  mcpKnown,
  capabilities,
  connectors,
  connectorsError,
  connectorsLoading,
  presets,
  presetError,
  presetsLoading,
  refreshConnectors,
  refreshPresets,
  addConnector,
  deleteConnector,
  openCustomize,
}: ConnectionsSectionProps) {
  const { report, summary } = useSectionSaves();

  const presetGroups = PRESET_AREAS.map((area) => ({
    area,
    label: AREA_LABELS[area],
    presets: presets.filter((preset) => preset.area === area),
  })).filter((group) => group.presets.length > 0);

  return (
    <div className="settings__section">
      <h3 className="settings__title" id="settings-connections-heading">
        Studio bridge
      </h3>
      <SavedField
        id="mcp-url"
        label="MCP server URL"
        value={settings.mcp_url}
        spellCheck={false}
        validate={validateMcpUrl}
        onCommit={(value) => saveSettings({ ...settings, mcp_url: value })}
        onStatusChange={(status) => report("mcp_url", status)}
      />
      <SectionSaveLine status={summary} />

      <ul className="connection-list">
        <li>
          <StatusDot
            tone={modelHealthy === false ? "warn" : modelHealthy === null ? "unknown" : "ok"}
          />
          <span>Model</span>
          <span className="connection-list__value">
            {modelHealthy === false ? "offline" : modelHealthy === null ? "not checked" : "reachable"}
          </span>
        </li>
        <li>
          <StatusDot
            tone={sidecarKnown === true ? "ok" : "unknown"}
          />
          <span>Sidecar</span>
          <span className="connection-list__value">
            {sidecarKnown === false
              ? "optional — not connected"
              : sidecarKnown === null
                ? "unknown"
                : "reachable"}
          </span>
        </li>
        <li>
          <StatusDot tone={mcpKnown ? "ok" : "unknown"} />
          <span>Local FastMCP server</span>
          <span className="connection-list__value">{mcpKnown ? "connected" : "optional — offline"}</span>
        </li>
      </ul>
      <p className="muted">
        Only the model and MCP server above are live. No data source is connected yet — add one from
        the presets below.
      </p>

      <h3 className="settings__title">Capabilities</h3>
      {groupCapabilities(capabilities).map((group) => (
        <div key={group.id}>
          <h4 className="settings__title">{group.label}</h4>
          <ul className="connection-list">
            {group.items.map((capability) => {
              const isSidecarOptional = capabilityGroup(capability.id) === "sidecar";
              const tone =
                capability.status === "available"
                  ? "ok"
                  : isSidecarOptional
                    ? "unknown"
                    : "warn";
              const statusLabel =
                capability.status === "available"
                  ? "available"
                  : capability.status === "downloadable"
                    ? "needs setup"
                    : capability.status === "unknown"
                      ? "configured, not checked"
                      : isSidecarOptional
                        ? "optional (local service)"
                        : "unavailable";
              const rowSpecificReason = specificReason(capability);
              const explanation =
                rowSpecificReason ??
                (capability.status === "unavailable"
                  ? blockedReason(capability.id).sentence
                  : null);
              return (
                <li key={capability.id}>
                  <StatusDot tone={tone} />
                  <span>{capability.label}</span>
                  <span className="connection-list__value">
                    {statusLabel}
                    {explanation !== null ? (
                      <span className="connection-list__blocked"> — {explanation}</span>
                    ) : null}
                  </span>
                </li>
              );
            })}
          </ul>
        </div>
      ))}

      {sidecarKnown === false ? (
        <p className="muted">
          Connectors require the local sidecar. Data and conversation still work without it;
          connect a sidecar to add MCP or REST data sources.
        </p>
      ) : (
        <>
          <h3 className="settings__title">Connectors</h3>
          <button type="button" className="button settings__manage" onClick={() => openCustomize()}>
            Manage connectors
          </button>
          {connectorsLoading ? (
            <p className="muted">Reading the connector list…</p>
          ) : connectorsError ? (
            <FailurePanel
              error={connectorsError}
              retryText="reload"
              onRetry={() => void refreshConnectors()}
            />
          ) : connectors.length === 0 ? (
            <p className="muted">No connectors registered. Pick a preset to add one.</p>
          ) : (
            <ul className="connection-list">
              {connectors.map((connector) => (
                <li key={connector.name}>
                  <span className="connection-list__value">
                    {connector.name} · {connector.kind}
                    {connector.enabled ? "" : " (disabled)"}
                  </span>
                  <button
                    type="button"
                    className="button button--ghost"
                    aria-label={`Remove ${connector.name}`}
                    onClick={() => void deleteConnector(connector.name)}
                  >
                    Remove
                  </button>
                </li>
              ))}
            </ul>
          )}
          <h4 className="settings__title">Add a data source</h4>
          {presetsLoading ? (
            <p className="muted">Reading the preset catalog…</p>
          ) : presetError ? (
            <FailurePanel
              error={presetError}
              retryText="reload"
              onRetry={() => void refreshPresets()}
            />
          ) : presetGroups.length === 0 ? (
            <p className="muted">No presets available.</p>
          ) : (
            <div className="settings__presets">
              {presetGroups.map((group) => (
                <section
                  key={group.area}
                  className="settings__preset-group"
                  aria-label={group.label}
                >
                  <h5 className="settings__preset-title">{group.label}</h5>
                  <ul className="connection-list">
                    {group.presets.map((preset) => (
                      <li key={preset.id}>
                        <span className="connection-list__value">
                          {preset.label} <code className="settings__preset-id">{preset.id}</code>
                          {" · "}
                          {preset.auth === "oauth" ? "OAuth" : "No auth"}
                        </span>
                        <button
                          type="button"
                          className="button button--ghost"
                          aria-label={`Connect ${preset.label}`}
                          onClick={() => void addConnector({ preset: preset.id })}
                        >
                          Connect
                        </button>
                      </li>
                    ))}
                  </ul>
                </section>
              ))}
            </div>
          )}
        </>
      )}
    </div>
  );
}
