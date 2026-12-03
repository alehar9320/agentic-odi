import { useEffect, useState } from "react";

import { asStudioError, fetchModelKeyStatus, saveModelKey, type ModelKeyStatus } from "../../../api/studioApi";

/**
 * The model key, written once and never read back.
 *
 * A key is a secret the page must not be able to read, so this control never
 * renders a stored value: it reports only whether a key is set and when, and
 * offers a replace action. With a sidecar, the value is handed to it and held
 * with owner-only permissions. Without one, it can be kept encrypted in this
 * browser (opt-in), so a web-only user still has a model after a reload.
 */
/**
 * The browser store is only reached when no sidecar answers, so it stays off
 * the cold-start path (#529).
 */
async function browserSecrets(): Promise<import("../../../bff/secrets").SecretStore> {
  const { openBrowserSecretStore } = await import("../../../bff/secrets");
  return openBrowserSecretStore();
}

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

export function ModelKeyField() {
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
    fetchModelKeyStatus()
      .then((next) => {
        if (!cancelled) {
          setStatus(next);
          // Nothing stored yet: the field starts open so a key can be entered.
          setEditing(!next.configured);
        }
      })
      .catch(async () => {
        // No sidecar: fall back to the browser store so a web-only user can
        // still keep a key. Session-only unless they opt in to remembering it.
        try {
          const store = await browserSecrets();
          const next = await store.status("model-key");
          if (!cancelled) {
            setBrowserOnly(true);
            setStatus({ configured: next.configured, set_at: next.set_at ?? null });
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
  }, []);

  async function commit() {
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
        const status = await store.status("model-key");
        next = { configured: status.configured, set_at: status.set_at ?? null };
      } else {
        try {
          next = await saveModelKey(value);
        } catch (caught) {
          // The sidecar went away between load and save: keep the key here.
          const store = await browserSecrets();
          await store.set("model-key", value, { remember });
          const status = await store.status("model-key");
          next = { configured: status.configured, set_at: status.set_at ?? null };
          setBrowserOnly(true);
          void caught;
        }
      }
      setStatus(next);
      setUnavailable(false);
      setDraft("");
      setEditing(false);
      setError(null);
    } catch (caught) {
      setError(asStudioError(caught).message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="field">
      <label htmlFor="api-key">API key</label>
      {editing ? (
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
      ) : (
        <p className="field__hint">
          {status?.configured ? formatSetAt(status.set_at) : "No key set"}
        </p>
      )}
      {browserOnly ? (
        <div className="field">
          <label htmlFor="api-key-remember">
            <input
              id="api-key-remember"
              type="checkbox"
              checked={remember}
              onChange={(event) => setRemember(event.target.checked)}
            />
            Remember on this device
          </label>
          <p className="field__hint">
            Stored encrypted in this browser. It protects the key in exports and on disk; it
            can&apos;t protect against a compromised page or browser extension.
          </p>
        </div>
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
          {`Not saved — ${error}`}
        </p>
      ) : null}
    </div>
  );
}
