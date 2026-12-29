import { useState } from "react";

import { Dialog } from "@/components/ui/dialog";
import { useStudio } from "../../state/StudioContext";
import { PlugIcon } from "../icons";

/**
 * The discovery nudge. The studio offers one connector at a time: either the
 * one the agent just suggested, or — when the studio has nothing to read at
 * all — its first Editor's pick. One offer, three ways out, never a wall of
 * choices before the user has asked for one.
 *
 * Dismissal (Not now, Escape/overlay close, or a successful install) removes
 * the suggestion for good: it is persisted to localStorage and stays dismissed
 * until Customize is opened, which re-arms suggestions. A listing whose
 * required env vars are not set where the local service runs never gets an
 * "Add it" button — it only names the variables and where they are set.
 */
export function ConnectorSuggestionModal() {
  const {
    connectorSuggestion,
    dismissConnectorSuggestion,
    openCustomize,
    installFromMarketplace,
  } = useStudio();
  const [installing, setInstalling] = useState(false);

  if (!connectorSuggestion) {
    return null;
  }

  const { listing, reason, id } = connectorSuggestion;

  function notNow() {
    dismissConnectorSuggestion(id);
  }

  function browseAll() {
    openCustomize({ query: listing?.name ?? id });
  }

  async function install() {
    if (!listing) {
      browseAll();
      return;
    }
    setInstalling(true);
    const ok = await installFromMarketplace(listing);
    setInstalling(false);
    if (ok) {
      dismissConnectorSuggestion(id);
    }
  }

  const ready = listing?.installable && listing.missing_env_vars.length === 0;

  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next) {
          dismissConnectorSuggestion(id);
        }
      }}
      title={reason === "empty" ? "Give the studio something to read" : "Connect a suggested system"}
      footer={
        <>
          {ready ? (
            <button
              type="button"
              className="button suggestion-modal__primary"
              disabled={installing}
              onClick={() => void install()}
            >
              {installing ? "Adding…" : "Add it"}
            </button>
          ) : null}
          <button type="button" className="button button--ghost" onClick={browseAll}>
            Browse all
          </button>
          <button type="button" className="quiet-action" onClick={notNow}>
            Not now
          </button>
        </>
      }
    >
      <span className="suggestion-modal__mark" aria-hidden="true">
        <PlugIcon size={20} />
      </span>
      <p className="suggestion-modal__body">
        {listing
          ? `${listing.title ?? listing.name} — ${listing.summary}`
          : `The agent suggested “${id}”. Browse the marketplace to add it.`}
      </p>
      {listing && listing.missing_env_vars.length > 0 ? (
        <p className="suggestion-modal__creds">
          Set <code>{listing.missing_env_vars.join(", ")}</code> in the environment where the Studio's local service runs before the studio can use it.
        </p>
      ) : null}
    </Dialog>
  );
}
