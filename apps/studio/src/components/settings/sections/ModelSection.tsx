import { useState } from "react";

import type { StudioConfig } from "../../../types";
import { EMPTY_CONFIG } from "../../../state/settings/SettingsContext";
import { isEndpointConfiguredForSettings } from "../../../lib/modelEndpoint";
import { asStudioError, healthLlm } from "../../../api/studioApi";
import { capabilityRegistry } from "../../../bff/capabilities/registry";
import { ModelPicker } from "../../chat/ModelPicker";
import { ModelKeyField } from "./ModelKeyField";
import { SavedField, SectionSaveLine } from "../SavedField";
import { useSectionSaves } from "../saves";
import { validateBaseUrl, validateModelName } from "../validation";

interface ModelSectionProps {
  settings: StudioConfig;
  saveSettings: (config: StudioConfig) => void;
  models: string[];
  modelsLoading: boolean;
  modelsMessage: string | null;
  refreshModels: () => Promise<void> | void;
  /** `"browser"` on a hosted page with no sidecar: the key stays in this tab. */
  transport?: "sidecar" | "browser";
}

/**
 * The model endpoint, saved one field at a time.
 *
 * Each field writes on blur, so a value typed here survives leaving the panel,
 * and an endpoint the studio cannot use is refused beside the field instead of
 * replacing a working one.
 *
 * With a sidecar this is the original panel: the same fields, the same key
 * control, the same save-on-blur behaviour. Without one, the same two fields
 * start empty (never the localhost placeholder), the key is tab-only, and a
 * Test connection button checks the endpoint before anything is saved (#1698).
 */
export function ModelSection({
  settings,
  saveSettings,
  models,
  modelsLoading,
  modelsMessage,
  refreshModels,
  transport = "sidecar",
}: ModelSectionProps) {
  const { report, summary } = useSectionSaves();
  const [keyDraft, setKeyDraft] = useState("");
  const [testMessage, setTestMessage] = useState<string | null>(null);
  const [testing, setTesting] = useState(false);
  const [baseDraft, setBaseDraft] = useState(() =>
    settings.base_url === EMPTY_CONFIG.base_url ? "" : settings.base_url,
  );
  const [modelDraft, setModelDraft] = useState(() =>
    settings.model_name === EMPTY_CONFIG.model_name ? "" : settings.model_name,
  );

  // The active model and its provider keys live in the section, so the composer
  // can stay lean on compact screens (#1819).
  const activeModelRow = (
    <div className="field__row">
      <span className="field__hint">Active model</span>
      <ModelPicker />
    </div>
  );

  const commit = (key: keyof StudioConfig) => (value: string) =>
    saveSettings({ ...settings, [key]: value });

  // Browser mode commits trimmed values and never reads a key from settings:
  // the key is tab state only (#1698).
  const commitBase = (value: string) => {
    const next = value.trim();
    setBaseDraft(next);
    saveSettings({ ...settings, base_url: next, model_name: modelDraft.trim() });
  };

  const commitModel = (value: string) => {
    const next = value.trim();
    setModelDraft(next);
    saveSettings({ ...settings, base_url: baseDraft.trim(), model_name: next });
  };

  async function testBrowserConnection(): Promise<void> {
    if (testing) {
      return;
    }
    const baseUrl = baseDraft.trim();
    const model = modelDraft.trim();
    const baseError = validateBaseUrl(baseUrl);
    const modelError = validateModelName(model);
    if (baseError || modelError) {
      setTestMessage(baseError ?? modelError);
      return;
    }

    let refusal: string | null;
    try {
      refusal = await capabilityRegistry.modelOriginRefusal(baseUrl);
    } catch (error) {
      setTestMessage(`Couldn't check the endpoint: ${asStudioError(error).message}`);
      return;
    }
    if (refusal) {
      setTestMessage(refusal);
      return;
    }

    setTesting(true);
    setTestMessage(null);
    try {
      saveSettings({
        ...settings,
        base_url: baseUrl,
        model_name: model,
        api_key: keyDraft.trim(),
      });
      const result = await healthLlm({
        base_url: baseUrl,
        api_key: keyDraft.trim(),
        model,
      });
      setTestMessage(
        result.healthy ? "The model answered." : `No answer - ${result.message}`,
      );
    } catch (error) {
      setTestMessage(`No answer - ${asStudioError(error).message}`);
    } finally {
      setTesting(false);
    }
  }

  if (transport === "browser") {
    const configured = isEndpointConfiguredForSettings({
      base_url: baseDraft,
      api_key: keyDraft,
      model_name: modelDraft,
    });
    return (
      <div className="settings__section">
        <h3 className="settings__title" id="settings-model-heading">
          Model
        </h3>
        {activeModelRow}
        {configured ? null : (
          <p className="field__hint" role="status">
            No model connected - you&apos;re using the built-in assistant on this device.
          </p>
        )}
        <SavedField
          id="base-url"
          label="Base URL"
          value={baseDraft}
          spellCheck={false}
          validate={validateBaseUrl}
          onCommit={commitBase}
          onStatusChange={(status) => report("base_url", status)}
        />
        <ModelKeyField transport="browser" value={keyDraft} onChange={setKeyDraft} />
        <SavedField
          id="model-name"
          label={
            <>
              Model <span className="field__hint">pick from your endpoint, or type one</span>
            </>
          }
          value={modelDraft}
          spellCheck={false}
          list={models.length ? "studio-model-options" : undefined}
          validate={validateModelName}
          onCommit={commitModel}
          onStatusChange={(status) => report("model_name", status)}
          after={
            <>
              {models.length ? (
                <datalist id="studio-model-options">
                  {models.map((model) => (
                    <option key={model} value={model} />
                  ))}
                </datalist>
              ) : null}
            </>
          }
        />
        <div className="settings__model-state">
          <button
            type="button"
            className="quiet-action"
            disabled={testing}
            onClick={() => void testBrowserConnection()}
          >
            {testing ? "Testing..." : "Test connection"}
          </button>
          {testMessage ? (
            <p className="field__hint" role="status">
              {testMessage}
            </p>
          ) : null}
          <button
            type="button"
            className="quiet-action"
            disabled={modelsLoading}
            onClick={() => void refreshModels()}
          >
            {modelsLoading ? "Looking for models…" : "Find models"}
          </button>
          {models.length ? (
            <span className="muted">
              {models.length} model{models.length === 1 ? "" : "s"} available
            </span>
          ) : modelsMessage ? (
            <span className="muted">Type the model name — {modelsMessage}</span>
          ) : null}
        </div>
        <SectionSaveLine status={summary} />
      </div>
    );
  }

  return (
    <div className="settings__section">
      <h3 className="settings__title" id="settings-model-heading">
        Model
      </h3>
      {activeModelRow}
      <SavedField
        id="base-url"
        label="Base URL"
        value={settings.base_url}
        spellCheck={false}
        validate={validateBaseUrl}
        onCommit={commit("base_url")}
        onStatusChange={(status) => report("base_url", status)}
      />
      <ModelKeyField />
      <SavedField
        id="model-name"
        label={
          <>
            Model <span className="field__hint">pick from your endpoint, or type one</span>
          </>
        }
        value={settings.model_name}
        spellCheck={false}
        list={models.length ? "studio-model-options" : undefined}
        validate={validateModelName}
        onCommit={commit("model_name")}
        onStatusChange={(status) => report("model_name", status)}
        after={
          <>
            {models.length ? (
              <datalist id="studio-model-options">
                {models.map((model) => (
                  <option key={model} value={model} />
                ))}
              </datalist>
            ) : null}
            <div className="settings__model-state">
              <button
                type="button"
                className="quiet-action"
                disabled={modelsLoading}
                onClick={() => void refreshModels()}
              >
                {modelsLoading ? "Looking for models…" : "Find models"}
              </button>
              {models.length ? (
                <span className="muted">
                  {models.length} model{models.length === 1 ? "" : "s"} available
                </span>
              ) : modelsMessage ? (
                // The endpoint would not list what it serves; typing still works.
                <span className="muted">Type the model name — {modelsMessage}</span>
              ) : null}
            </div>
          </>
        }
      />
      <SectionSaveLine status={summary} />
    </div>
  );
}