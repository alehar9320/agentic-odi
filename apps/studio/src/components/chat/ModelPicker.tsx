/**
 * The accessible, minimalistic model selector aligned with assistant-ui's
 * ModelSelector pattern.
 *
 * Defaults to Auto so everyday users never think about local vs. cloud setup.
 * Uses `radix-ui` Popover for portal positioning, outside-click dismissal,
 * Escape close, and focus return, and opens `ProviderKeysDialog` directly for
 * adding API keys without leaving the composer.
 */

import { Popover } from "radix-ui";
import { useEffect, useMemo, useRef, useState } from "react";
import { CheckIcon, ChevronDownIcon, KeyRoundIcon, SparklesIcon } from "lucide-react";

import { fetchModelCatalog, updateModelPreferences } from "../../api/studioApi";
import { useStudio } from "../../state/StudioContext";
import type { ModelCatalog } from "../../types";
import { ProviderKeysDialog } from "./ProviderKeysDialog";

interface FlatOption {
  id: string;
  label: string;
  description?: string;
}

export function ModelSelector() {
  const { settings, saveSettings } = useStudio();
  const [open, setOpen] = useState(false);
  const [keysOpen, setKeysOpen] = useState(false);
  const [catalog, setCatalog] = useState<ModelCatalog | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [activeIndex, setActiveIndex] = useState(0);
  const [showRoutingDetails, setShowRoutingDetails] = useState(false);
  const [announcement, setAnnouncement] = useState("");

  const triggerRef = useRef<HTMLButtonElement>(null);
  // Set when a close should hand focus back to the trigger; the effect below
  // acts on it once the menu has left the DOM.
  const restoreFocus = useRef(false);
  const optionRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const catalogEpoch = useRef(0);
  const mutationInFlight = useRef(false);
  const hasLoadedCatalog = useRef(false);

  const currentSelection = catalog?.selection ?? settings.model_selection ?? "auto";
  const isAuto = currentSelection === "auto";

  // Load catalog on initial mount and whenever the popover opens (never on
  // close, and never letting an overlapping read overwrite a saved mutation).
  useEffect(() => {
    if (!open && hasLoadedCatalog.current) {
      return;
    }
    if (mutationInFlight.current) {
      return;
    }
    hasLoadedCatalog.current = true;
    const epoch = ++catalogEpoch.current;
    let cancelled = false;
    void fetchModelCatalog()
      .then((data) => {
        if (!cancelled && !mutationInFlight.current && catalogEpoch.current === epoch) {
          setCatalog(data);
          setError(null);
          setLoading(false);
        }
      })
      .catch((caught: unknown) => {
        if (!cancelled && catalogEpoch.current === epoch) {
          setError(caught instanceof Error ? caught.message : "Could not load model catalog.");
          setLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [open]);

  const configuredCloudProviders = useMemo(
    () =>
      (catalog?.providers ?? []).filter(
        (p) => !p.is_local && p.configured && (p.models?.length ?? 0) > 0,
      ),
    [catalog],
  );
  const localProvider = useMemo(
    () => catalog?.providers?.find((p) => p.is_local) ?? null,
    [catalog],
  );

  const flatOptions = useMemo<FlatOption[]>(() => {
    const list: FlatOption[] = [
      {
        id: "auto",
        label: "Auto",
        description: catalog?.active
          ? `${catalog.active.model} · ${catalog.active.is_local ? "Local fallback" : catalog.active.provider_label}`
          : "Best available model",
      },
    ];
    for (const provider of configuredCloudProviders) {
      for (const model of provider.models ?? []) {
        list.push({
          id: model.full_id,
          label: model.name,
          description: model.description,
        });
      }
    }
    if (showRoutingDetails && localProvider) {
      for (const model of localProvider.models ?? []) {
        list.push({
          id: model.full_id,
          label: model.name,
          description: model.description,
        });
      }
    }
    return list;
  }, [catalog, configuredCloudProviders, localProvider, showRoutingDetails]);

  useEffect(() => {
    if (!open || flatOptions.length === 0) {
      return;
    }
    optionRefs.current[activeIndex]?.focus();
  }, [open, activeIndex, flatOptions.length]);

  // Focus goes back to the trigger once the menu is gone. Restoring it from the
  // key handler races the unmount of the row that holds focus: when the row is
  // removed the browser drops focus to the body, so the restore is lost.
  useEffect(() => {
    if (open || !restoreFocus.current) {
      return;
    }
    restoreFocus.current = false;
    triggerRef.current?.focus();
  }, [open]);

  function closeAndRestoreFocus() {
    restoreFocus.current = true;
    setOpen(false);
  }

  async function choose(selectionId: string, label: string) {
    closeAndRestoreFocus();
    if (selectionId !== currentSelection) {
      const writeEpoch = ++catalogEpoch.current;
      mutationInFlight.current = true;
      saveSettings({ ...settings, model_selection: selectionId });
      setAnnouncement(`Model set to ${label}`);
      try {
        const updated = await updateModelPreferences({ selection: selectionId });
        if (catalogEpoch.current === writeEpoch) {
          setCatalog(updated);
          setError(null);
        }
      } catch (caught) {
        if (catalogEpoch.current === writeEpoch) {
          setError(caught instanceof Error ? caught.message : "Could not save model selection.");
        }
      } finally {
        if (catalogEpoch.current === writeEpoch) {
          mutationInFlight.current = false;
        }
      }
    }
  }

  function onListKeyDown(event: React.KeyboardEvent<HTMLDivElement>) {
    if (event.key === "Escape") {
      event.preventDefault();
      closeAndRestoreFocus();
      return;
    }
    // Leave non-option controls (Routing details, Manage API keys) with their
    // native Enter/Space/Tab behavior.
    if (!(event.target instanceof HTMLElement) || !event.target.closest('[role="option"]')) {
      return;
    }
    if (flatOptions.length === 0) {
      return;
    }
    switch (event.key) {
      case "ArrowDown":
        event.preventDefault();
        setActiveIndex((i) => (i + 1) % flatOptions.length);
        return;
      case "ArrowUp":
        event.preventDefault();
        setActiveIndex((i) => (i - 1 + flatOptions.length) % flatOptions.length);
        return;
      case "Home":
        event.preventDefault();
        setActiveIndex(0);
        return;
      case "End":
        event.preventDefault();
        setActiveIndex(flatOptions.length - 1);
        return;
      case "Enter":
      case " ": {
        const opt = flatOptions[activeIndex];
        if (opt) {
          event.preventDefault();
          void choose(opt.id, opt.label);
        }
        return;
      }
      default:
        return;
    }
  }

  const triggerLabel = useMemo(() => {
    if (isAuto) {
      return "Auto";
    }
    for (const provider of catalog?.providers ?? []) {
      const match = (provider.models ?? []).find((m) => m.full_id === currentSelection);
      if (match) {
        return match.name;
      }
    }
    return currentSelection.includes(":") ? currentSelection.split(":", 2)[1] : currentSelection;
  }, [isAuto, catalog?.providers, currentSelection]);

  const activeReason = catalog?.active?.reason ?? "Using Auto routing.";
  let optionCursor = 0;

  return (
    <div className="model-picker">
      <Popover.Root open={open} onOpenChange={setOpen}>
        <Popover.Trigger asChild>
          <button
            ref={triggerRef}
            type="button"
            role="combobox"
            className="model-picker__trigger"
            aria-haspopup="listbox"
            aria-expanded={open}
            aria-label={`Model ${triggerLabel}. Choose a model`}
            title={isAuto ? `Auto — ${activeReason}` : triggerLabel}
            onKeyDown={(event) => {
              if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                event.preventDefault();
                setOpen(true);
              }
            }}
          >
            <SparklesIcon size={13} aria-hidden="true" />
            <span className="model-picker__value">{triggerLabel}</span>
            <ChevronDownIcon size={13} aria-hidden="true" />
          </button>
        </Popover.Trigger>

        <Popover.Portal>
          <Popover.Content
            className="model-picker__menu"
            side="top"
            align="end"
            sideOffset={8}
            onKeyDown={onListKeyDown}
          >
            <div role="listbox" aria-label="Choose a model">
              {(() => {
                const idx = optionCursor++;
                const selected = currentSelection === "auto";
                return (
                  <button
                    key="auto"
                    ref={(el) => {
                      optionRefs.current[idx] = el;
                    }}
                    type="button"
                    role="option"
                    aria-selected={selected}
                    tabIndex={idx === activeIndex ? 0 : -1}
                    className={`model-picker__option${selected ? " is-selected" : ""}`}
                    onClick={() => void choose("auto", "Auto")}
                  >
                    <span className="model-picker__option-copy">
                      <span className="model-picker__option-name">Auto</span>
                      <span className="model-picker__option-desc">
                        {catalog?.active
                          ? `${catalog.active.model} · ${
                              catalog.active.is_local
                                ? "Local fallback"
                                : catalog.active.provider_label
                            }`
                          : "Best available model"}
                      </span>
                    </span>
                    <span className="model-picker__check-slot" aria-hidden="true">
                      {selected ? <CheckIcon className="model-picker__check" size={15} /> : null}
                    </span>
                  </button>
                );
              })()}

              {configuredCloudProviders.map((provider) => (
                <div key={provider.id} role="group" aria-labelledby={`provider-group-${provider.id}`}>
                  <div id={`provider-group-${provider.id}`} className="model-picker__group-label">
                    {provider.label}
                  </div>
                  {provider.models.map((model) => {
                    const idx = optionCursor++;
                    const selected = currentSelection === model.full_id;
                    return (
                      <button
                        key={model.full_id}
                        ref={(el) => {
                          optionRefs.current[idx] = el;
                        }}
                        type="button"
                        role="option"
                        aria-selected={selected}
                        tabIndex={idx === activeIndex ? 0 : -1}
                        className={`model-picker__option${selected ? " is-selected" : ""}`}
                        onClick={() => void choose(model.full_id, model.name)}
                      >
                        <span className="model-picker__option-copy">
                          <span className="model-picker__option-name">{model.name}</span>
                          {model.description ? (
                            <span className="model-picker__option-desc">{model.description}</span>
                          ) : null}
                        </span>
                        <span className="model-picker__check-slot" aria-hidden="true">
                          {selected ? (
                            <CheckIcon className="model-picker__check" size={15} />
                          ) : null}
                        </span>
                      </button>
                    );
                  })}
                </div>
              ))}

              {showRoutingDetails && localProvider && (localProvider.models?.length ?? 0) > 0 ? (
                <div role="group" aria-labelledby="provider-group-local">
                  <div id="provider-group-local" className="model-picker__group-label">
                    Local models
                  </div>
                  {(localProvider.models ?? []).map((model) => {
                    const idx = optionCursor++;
                    const selected = currentSelection === model.full_id;
                    return (
                      <button
                        key={model.full_id}
                        ref={(el) => {
                          optionRefs.current[idx] = el;
                        }}
                        type="button"
                        role="option"
                        aria-selected={selected}
                        tabIndex={idx === activeIndex ? 0 : -1}
                        className={`model-picker__option${selected ? " is-selected" : ""}`}
                        onClick={() => void choose(model.full_id, model.name)}
                      >
                        <span className="model-picker__option-copy">
                          <span className="model-picker__option-name">{model.name}</span>
                        </span>
                        <span className="model-picker__check-slot" aria-hidden="true">
                          {selected ? (
                            <CheckIcon className="model-picker__check" size={15} />
                          ) : null}
                        </span>
                      </button>
                    );
                  })}
                </div>
              ) : null}
            </div>

            {loading && !catalog ? (
              <p className="model-picker__state" role="status">
                Checking available models…
              </p>
            ) : null}
            {error ? <p className="model-picker__note">{error}</p> : null}

            <div className="model-picker__explain">
              <button
                type="button"
                className="quiet-action"
                aria-expanded={showRoutingDetails}
                onClick={() => setShowRoutingDetails((v) => !v)}
              >
                {showRoutingDetails ? "Hide routing details" : "Routing details"}
              </button>
              {showRoutingDetails && catalog?.active ? (
                <div className="model-picker__explain-body">
                  <p>{catalog.active.reason}</p>
                </div>
              ) : null}
            </div>

            <div className="model-picker__footer">
              <button
                type="button"
                className="model-picker__manage"
                onClick={() => {
                  setOpen(false);
                  setKeysOpen(true);
                }}
              >
                <KeyRoundIcon size={14} aria-hidden="true" />
                <span>Manage API keys &amp; providers…</span>
              </button>
            </div>
          </Popover.Content>
        </Popover.Portal>
      </Popover.Root>

      <ProviderKeysDialog
        open={keysOpen}
        onOpenChange={setKeysOpen}
        catalog={catalog}
        returnFocusTo={triggerRef}
        onCatalogChange={(next) => {
          catalogEpoch.current += 1;
          setCatalog(next);
          saveSettings({ ...settings, model_selection: next.selection });
        }}
      />

      <span className="sr-only" role="status">
        {announcement}
      </span>
    </div>
  );
}

export { ModelSelector as ModelPicker };
