import { type RefObject, useState } from "react";
import { ArrowDownIcon, ArrowUpIcon, KeyRoundIcon, Trash2Icon } from "lucide-react";

import { Dialog } from "@/components/ui/dialog";

import {
  asStudioError,
  deleteProviderKey,
  saveProviderKey,
  updateModelPreferences,
} from "../../api/studioApi";
import type { CatalogProviderItem, ModelCatalog } from "../../types";

interface ProviderKeysDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  catalog: ModelCatalog | null;
  onCatalogChange: (next: ModelCatalog) => void;
  returnFocusTo?: RefObject<HTMLElement | null>;
}

/**
 * Lightweight modal for adding/removing per-provider API keys, adjusting Auto
 * priority order, and configuring a bare-bones Custom OpenAI-compatible endpoint.
 *
 * API keys are write-only: they are handed to the sidecar's 0600 secret store
 * and cleared from React state immediately after save.
 */
export function ProviderKeysDialog({
  open,
  onOpenChange,
  catalog,
  onCatalogChange,
  returnFocusTo,
}: ProviderKeysDialogProps) {
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [busyId, setBusyId] = useState<string | null>(null);
  const [priorityBusy, setPriorityBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const customProvider = catalog?.providers?.find((p) => p.id === "custom");
  const customSeed = `${customProvider?.base_url ?? ""}\0${customProvider?.models?.[0]?.id ?? ""}`;
  const [prevOpen, setPrevOpen] = useState(open);
  const [prevCustomSeed, setPrevCustomSeed] = useState(customSeed);
  const [customDirty, setCustomDirty] = useState(false);

  const [customBaseUrl, setCustomBaseUrl] = useState(customProvider?.base_url ?? "");
  const [customModel, setCustomModel] = useState(customProvider?.models?.[0]?.id ?? "");
  const [customKey, setCustomKey] = useState("");
  const [savingCustom, setSavingCustom] = useState(false);

  if (open !== prevOpen) {
    setPrevOpen(open);
    setPrevCustomSeed(customSeed);
    if (open) {
      setCustomBaseUrl(customProvider?.base_url ?? "");
      setCustomModel(customProvider?.models?.[0]?.id ?? "");
      setCustomKey("");
      setCustomDirty(false);
      setError(null);
    }
  } else if (customSeed !== prevCustomSeed) {
    setPrevCustomSeed(customSeed);
    if (open && !customDirty) {
      setCustomBaseUrl(customProvider?.base_url ?? "");
      setCustomModel(customProvider?.models?.[0]?.id ?? "");
    }
  }

  const builtinProviders: CatalogProviderItem[] = (catalog?.providers ?? []).filter(
    (p) => !p.is_local && !p.is_custom,
  );
  const priorityOrder = catalog?.priority_order ?? [];
  const hasCustomKey = Boolean(customProvider?.key_configured || customProvider?.set_at);

  async function handleSaveKey(providerId: string) {
    const value = (drafts[providerId] ?? "").trim();
    if (!value) {
      setError("Enter an API key first.");
      return;
    }
    setBusyId(providerId);
    setError(null);
    try {
      await saveProviderKey(providerId, value);
      setDrafts((prev) => ({ ...prev, [providerId]: "" }));
      const refreshed = await updateModelPreferences({});
      onCatalogChange(refreshed);
    } catch (caught) {
      setError(asStudioError(caught).message);
    } finally {
      setBusyId(null);
    }
  }

  async function handleDeleteKey(providerId: string) {
    setBusyId(providerId);
    setError(null);
    try {
      await deleteProviderKey(providerId);
      const refreshed = await updateModelPreferences({});
      onCatalogChange(refreshed);
    } catch (caught) {
      setError(asStudioError(caught).message);
    } finally {
      setBusyId(null);
    }
  }

  async function movePriority(providerId: string, direction: -1 | 1) {
    if (priorityBusy) {
      return;
    }
    const current = [...priorityOrder];
    const index = current.indexOf(providerId);
    if (index === -1) {
      return;
    }
    const target = index + direction;
    if (target < 0 || target >= current.length) {
      return;
    }
    const [item] = current.splice(index, 1);
    if (!item) {
      return;
    }
    current.splice(target, 0, item);
    setPriorityBusy(true);
    setError(null);
    try {
      const refreshed = await updateModelPreferences({ provider_priority: current });
      onCatalogChange(refreshed);
    } catch (caught) {
      setError(asStudioError(caught).message);
    } finally {
      setPriorityBusy(false);
    }
  }

  async function handleSaveCustom() {
    const base_url = customBaseUrl.trim();
    const model = customModel.trim();
    if (!base_url || !model) {
      setError("Custom provider requires both a Base URL and a Model name.");
      return;
    }
    setSavingCustom(true);
    setError(null);
    try {
      const trimmedKey = customKey.trim();
      const refreshed = await updateModelPreferences({
        custom_provider: { base_url, model, label: "Custom" },
        ...(trimmedKey ? { custom_api_key: trimmedKey } : {}),
      });
      setCustomKey("");
      setCustomDirty(false);
      onCatalogChange(refreshed);
    } catch (caught) {
      setError(asStudioError(caught).message);
    } finally {
      setSavingCustom(false);
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="Providers & API keys"
      returnFocusTo={returnFocusTo}
      footer={
        <button
          type="button"
          className="button button--ghost"
          onClick={() => onOpenChange(false)}
        >
          Done
        </button>
      }
    >
      <div className="provider-keys-dialog">
        <p className="muted">
          Add an API key for any provider below. Auto picks your highest-priority configured
          provider, or falls back to a local model when none is set. Keys are stored write-only on
          this machine.
        </p>

        {error ? (
          <p className="field__save" role="alert">
            {error}
          </p>
        ) : null}

        <ul className="provider-keys-list" aria-label="Supported providers">
          {builtinProviders.map((provider) => {
            const busy = busyId === provider.id;
            const priorityIndex = priorityOrder.indexOf(provider.id);
            return (
              <li key={provider.id} className="provider-keys-item">
                <div className="provider-keys-item__head">
                  <div>
                    <strong>{provider.label}</strong>{" "}
                    <span className="muted">
                      {provider.configured ? "Connected" : "Not configured"}
                    </span>
                  </div>
                  <div className="provider-keys-item__priority">
                    <button
                      type="button"
                      className="quiet-action"
                      aria-label={`Move ${provider.label} up in Auto priority`}
                      disabled={priorityBusy || priorityIndex <= 0}
                      onClick={() => void movePriority(provider.id, -1)}
                    >
                      <ArrowUpIcon size={14} aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      className="quiet-action"
                      aria-label={`Move ${provider.label} down in Auto priority`}
                      disabled={
                        priorityBusy ||
                        priorityIndex === -1 ||
                        priorityIndex >= priorityOrder.length - 1
                      }
                      onClick={() => void movePriority(provider.id, 1)}
                    >
                      <ArrowDownIcon size={14} aria-hidden="true" />
                    </button>
                  </div>
                </div>

                <div className="field__row">
                  <label className="sr-only" htmlFor={`provider-key-${provider.id}`}>
                    {provider.label} API key
                  </label>
                  <input
                    id={`provider-key-${provider.id}`}
                    className="input"
                    type="password"
                    autoComplete="off"
                    spellCheck={false}
                    placeholder={provider.configured ? "Replace stored key…" : "Paste API key…"}
                    value={drafts[provider.id] ?? ""}
                    onChange={(event) =>
                      setDrafts((prev) => ({ ...prev, [provider.id]: event.target.value }))
                    }
                  />
                  <button
                    type="button"
                    className="quiet-action"
                    disabled={busy}
                    onClick={() => void handleSaveKey(provider.id)}
                  >
                    <KeyRoundIcon size={14} aria-hidden="true" />{" "}
                    {busy ? "Saving…" : "Save"}
                  </button>
                  {provider.configured ? (
                    <button
                      type="button"
                      className="quiet-action"
                      aria-label={`Remove ${provider.label} API key`}
                      disabled={busy}
                      onClick={() => void handleDeleteKey(provider.id)}
                    >
                      <Trash2Icon size={14} aria-hidden="true" />
                    </button>
                  ) : null}
                </div>
              </li>
            );
          })}
        </ul>

        <section className="provider-keys-custom" aria-labelledby="custom-provider-heading">
          <h3 id="custom-provider-heading">Custom OpenAI-compatible endpoint</h3>
          <div className="field">
            <label htmlFor="custom-base-url">Base URL</label>
            <input
              id="custom-base-url"
              className="input"
              type="url"
              spellCheck={false}
              placeholder="https://api.example.com/v1"
              value={customBaseUrl}
              onChange={(event) => {
                setCustomDirty(true);
                setCustomBaseUrl(event.target.value);
              }}
            />
          </div>
          <div className="field">
            <label htmlFor="custom-model-name">Model name</label>
            <input
              id="custom-model-name"
              className="input"
              type="text"
              spellCheck={false}
              placeholder="my-model"
              value={customModel}
              onChange={(event) => {
                setCustomDirty(true);
                setCustomModel(event.target.value);
              }}
            />
          </div>
          <div className="field">
            <label htmlFor="custom-api-key">API key (optional)</label>
            <input
              id="custom-api-key"
              className="input"
              type="password"
              autoComplete="off"
              spellCheck={false}
              placeholder={hasCustomKey ? "Replace stored key…" : "Optional key…"}
              value={customKey}
              onChange={(event) => setCustomKey(event.target.value)}
            />
          </div>
          <div className="field__row">
            <button
              type="button"
              className="quiet-action"
              disabled={savingCustom || busyId === "custom"}
              onClick={() => void handleSaveCustom()}
            >
              {savingCustom ? "Saving…" : "Save custom provider"}
            </button>
            {hasCustomKey ? (
              <button
                type="button"
                className="quiet-action"
                aria-label="Remove Custom API key"
                disabled={savingCustom || busyId === "custom"}
                onClick={() => void handleDeleteKey("custom")}
              >
                <Trash2Icon size={14} aria-hidden="true" />{" "}
                {busyId === "custom" ? "Removing…" : "Remove Custom API key"}
              </button>
            ) : null}
          </div>
        </section>
      </div>
    </Dialog>
  );
}
