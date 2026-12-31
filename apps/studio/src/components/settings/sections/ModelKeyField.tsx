import { useEffect, useState } from "react";

import {
  asStudioError,
  fetchModelKeyStatus,
  isTransportFailure,
  saveModelKey,
  type ModelKeyStatus,
} from "../../../api/studioApi";

/**
 * The model key, written once and never read back.
 *
 * A key is a secret the page must not be able to read, so this control never
 * renders a stored value: it reports only whether a key is set and when, and
 * offers a replace action. With a sidecar, the value is handed to it and held
 * with owner-only permissions. Without one, it can be kept encrypted in this
 * browser (opt-in), so a web-only user still has a model after a reload.
 */
function formatSetAt(value: string | null): string {
  if (!value) {
    return "Key set";
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return "Key set";
  }
  return `Key set on ${date.toLocaleDateString(undefined, { day: "numeric", month: "short" })}`;
}

/**
 * The browser store is only reached when no sidecar answers, so it stays off
 * the cold-start path (#529).
 */
async function browserSecrets(): Promise<import("../../../bff/secrets").SecretStore> {
  const { openBrowserSecretStore } = await import("../../../bff/secrets");
  return openBrowserSecretStore();
}

/** The status shape the sidecar and the browser store share. */
function toStatus(next: {
  configured: boolean;
  set_at?: string | null;
}): ModelKeyStatus {
  return { configured: next.configured, set_at: next.set_at ?? null };
}

interface ModelKeyFieldProps {
  /** `"browser"` renders a session-only key and never touches the sidecar (#1698). */
  transport?: "sidecar" | "browser";
  value?: string;
  onChange?: (value: string) => void;
}

export function ModelKeyField({
  transport = "sidecar",
  value = "",
  onChange,
}: ModelKeyFieldProps) {
  const [status, setStatus] = useState<ModelKeyStatus | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  // True when no sidecar answered: the key can only live in this browser.
  const [browserOnly, setBrowserOnly] = useState(false);
  const [remember, setRemember] = useState(false);

  useEffect(() => {
    let cancelled = false;
    if (transport === "browser") {
      // The browser mode owns the key as tab state; it must not read or write
      // the sidecar's key store, and it must not fall back to the encrypted
      // browser store either (#1698).
      return;
    }
    fetchModelKeyStatus()
      .then((next) => {
        if (!cancelled) {
          setStatus(next);
          // Nothing stored yet: the field starts open so a key can be entered.
          setEditing(!next.configured);
        }
      })
      .catch(async (caught) => {
        // A sidecar that answered and refused is not an absent sidecar. Saying
        // so keeps a rejection (a bad token, a server fault) visible instead of
        // moving the key into the browser behind the person's back.
        if (!isTransportFailure(caught)) {
          if (!cancelled) {
            setError(`Couldn't read the key: ${asStudioError(caught).message}`);
            setEditing(true);
          }
          return;
        }
        // No sidecar: fall back to the browser store so a web-only user can
        // still keep a key. Session-only unless they opt in to remembering it.
        try {
          const store = await browserSecrets();
          const next = await store.status("model-key");
          const remembered =
            next.configured && store.isRemembered
              ? await store.isRemembered("model-key")
              : false;
          if (!cancelled) {
            setBrowserOnly(true);
            setRemember(remembered);
            setStatus(toStatus(next));
            setEditing(!next.configured);
          }
        } catch {
          if (!cancelled) {
            setUnavailable(true);
            setEditing(true);
          }
        }
      });
    return () => {
      cancelled = true;
    };
  }, [transport]);

  async function onRememberToggle(checked: boolean) {
    setRemember(checked);
    // Toggling Remember for an existing key (with no replacement draft) must
    // update storage for both values: ticking persists the session key, and
    // unticking moves a remembered key back to session-only storage.
    if (!browserOnly || draft.trim() || !status?.configured) {
      return;
    }
    setSaving(true);
    try {
      const store = await browserSecrets();
      const existing = await store.get("model-key");
      if (existing) {
        await store.set("model-key", existing, { remember: checked });
      }
    } catch {
      // Best-effort: the save flow is where a refusal must be surfaced.
    } finally {
      setSaving(false);
    }
  }

  async function commit() {
    if (saving) {
      return;
    }
    const value = draft.trim();
    if (!value) {
      setError("Enter a key.");
      return;
    }
    setSaving(true);
    try {
      let next: ModelKeyStatus;
      if (browserOnly) {
        const store = await browserSecrets();
        await store.set("model-key", value, { remember });
        next = toStatus(await store.status("model-key"));
      } else {
        try {
          next = await saveModelKey(value);
        } catch (caught) {
          // Only a sidecar that went away may fall back: one that answered and
          // refused said something the person needs to see.
          if (!isTransportFailure(caught)) {
            throw caught;
          }
          const store = await browserSecrets();
          await store.set("model-key", value, { remember });
          next = toStatus(await store.status("model-key"));
          setBrowserOnly(true);
        }
      }
      setStatus(next);
      setUnavailable(false);
      setDraft("");
      setEditing(false);
      setError(null);
    } catch (caught) {
      setError(`Not saved — ${asStudioError(caught).message}`);
    } finally {
      setSaving(false);
    }
  }

  if (transport === "browser") {
    return (
      <div className="field">
        <label htmlFor="api-key">API key</label>
        <input
          id="api-key"
          className="input"
          type="password"
          autoComplete="off"
          value={value}
          onChange={(event) => onChange?.(event.target.value)}
        />
        <p className="field__hint">Used in this tab only - cleared when you close it.</p>
      </div>
    );
  }

  return (
    <div className="field">
      <label htmlFor="api-key">API key</label>
      {editing ? (
        <>
          <div className="field__row">
            <input
              id="api-key"
              className="input"
              type="password"
              autoComplete="off"
              value={draft}
              spellCheck={false}
              onChange={(event) => setDraft(event.target.value)}
            />
            <button
              type="button"
              className="quiet-action"
              disabled={saving}
              onClick={() => void commit()}
            >
              {saving ? "Saving…" : "Save key"}
            </button>
          </div>
          {/* Part of the save it belongs to: ticking it after a key was stored
              used to change nothing, so a reload lost a key the box promised. */}
          {browserOnly ? (
            <label htmlFor="api-key-remember">
              <input
                id="api-key-remember"
                type="checkbox"
                checked={remember}
                disabled={saving}
                onChange={(event) => void onRememberToggle(event.target.checked)}
              />
              Remember on this device
            </label>
          ) : null}
        </>
      ) : (
        <p className="field__hint">
          {status?.configured ? formatSetAt(status.set_at) : "No key set"}
        </p>
      )}
      {browserOnly ? (
        <p className="field__hint">
          Stored encrypted in this browser. It protects the key in exports and on disk; it
          can&apos;t protect against a compromised page or browser extension.
        </p>
      ) : null}
      {!editing ? (
        <button type="button" className="quiet-action" onClick={() => setEditing(true)}>
          Replace key
        </button>
      ) : null}
      {unavailable ? (
        <p className="field__hint">The local service is not reachable, so no key can be stored.</p>
      ) : null}
      {error ? (
        <p className="field__save" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}
