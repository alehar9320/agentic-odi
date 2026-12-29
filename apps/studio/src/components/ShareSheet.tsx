import { useEffect, useState } from "react";

import {
  downloadSnapshotHtml,
  encodeSnapshot,
  snapshotPayload,
} from "../lib/shareSnapshot";
import { shareUrlFor, currentShareOrigin } from "../lib/shareUrl";
import type { ShareLink, SharedArtifactPayload } from "../types";
import { CheckIcon, CopyIcon } from "./icons";
import { Dialog } from "@/components/ui/dialog";

/**
 * The one place a read-only link is made.
 *
 * When a sidecar is reachable, choosing a duration mints a scoped token and
 * shows it once. When no sidecar is reachable, the landscape is deflated into
 * the URL fragment (`/shared#s=…`) — or downloaded as a self-contained HTML
 * file when it does not fit a link — because a browser with no server has
 * nowhere to mint a token.
 *
 * Tauri's webview reports `tauri://localhost` or `http://tauri.localhost`,
 * neither of which a browser can open. On those origins the sheet offers a
 * download instead of a link it cannot hand out.
 */

const DURATIONS = [
  { days: 7, label: "7 days" },
  { days: 14, label: "14 days" },
  { days: 30, label: "30 days" },
];

interface ShareSheetProps {
  isOpen: boolean;
  onClose: () => void;
  /** Mint a link for one artifact, for the chosen number of days. */
  onCreate: (days: number) => Promise<ShareLink>;
  /** Revoke a link by id, when the store supports it. Omit to hide revoke. */
  onRevoke?: (id: string) => Promise<void>;
  /** When set, build a serverless URL-fragment snapshot instead of calling the sidecar. */
  snapshotSource?: SharedArtifactPayload | null;
  /** Download payload offered when the origin cannot produce a shareable link. */
  payload?: SharedArtifactPayload | null;
}

const UNSHAREABLE_ORIGIN_NOTICE =
  "Sharing links need the web Studio or a public URL. You can save this landscape as a file instead.";

export function ShareSheet({
  isOpen,
  onClose,
  onCreate,
  onRevoke,
  snapshotSource,
  payload,
}: ShareSheetProps) {
  // The body mounts only while open, so each open starts from fresh state
  // without an effect resetting it after the fact.
  if (!isOpen) {
    return null;
  }
  return snapshotSource ? (
    <SnapshotShareBody onClose={onClose} payload={snapshotSource} />
  ) : (
    <ShareSheetBody
      onClose={onClose}
      onCreate={onCreate}
      onRevoke={onRevoke}
      payload={payload}
    />
  );
}

type SnapshotEncodeState =
  | { status: "encoding" }
  | { status: "ready"; url: string }
  | { status: "tooLarge"; length: number }
  | { status: "error"; message: string };

function SnapshotShareBody({
  onClose,
  payload,
}: {
  onClose: () => void;
  payload: SharedArtifactPayload;
}) {
  const [includeEvidence, setIncludeEvidence] = useState(false);
  const [state, setState] = useState<SnapshotEncodeState | null>(null);
  const [copied, setCopied] = useState(false);
  const [copyError, setCopyError] = useState<string | null>(null);

  const origin = currentShareOrigin();
  const canShare = shareUrlFor(origin, "/shared/x") !== null;
  const hasEvidence = (payload.evidence?.length ?? 0) > 0;

  useEffect(() => {
    if (!canShare) {
      return;
    }
    let cancelled = false;

    encodeSnapshot(payload, { includeEvidence })
      .then((encoded) => {
        if (cancelled) {
          return;
        }
        if (encoded.tooLarge) {
          setState({ status: "tooLarge", length: encoded.length });
          return;
        }
        const url = shareUrlFor(origin, `/shared#s=${encoded.fragment}`);
        if (url === null) {
          setState({
            status: "error",
            message: "Could not build a shareable URL for this origin.",
          });
          return;
        }
        setState({ status: "ready", url });
        if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
          navigator.clipboard
            .writeText(url)
            .then(() => {
              if (!cancelled) {
                setCopied(true);
              }
            })
            .catch(() => {
              // Clipboard permission may require an explicit button click.
            });
        }
      })
      .catch((caught: unknown) => {
        if (!cancelled) {
          setState({
            status: "error",
            message: caught instanceof Error ? caught.message : "Could not prepare the snapshot.",
          });
        }
      });

    return () => {
      cancelled = true;
    };
  }, [payload, includeEvidence, canShare]);

  async function copy(url: string) {
    setCopyError(null);
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
    } catch {
      setCopyError("Copying was blocked. Select the link and copy it by hand.");
    }
  }

  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      title="Share a read-only link"
    >
      <p className="share-sheet__body">
        Anyone with the link can read this copy. It won&apos;t update when you edit.
      </p>

      {hasEvidence ? (
        <label className="share-sheet__field" htmlFor="share-include-evidence">
          <span>Include evidence quotes</span>
          <input
            id="share-include-evidence"
            type="checkbox"
            checked={includeEvidence}
            onChange={(event) => {
              setState({ status: "encoding" });
              setCopied(false);
              setCopyError(null);
              setIncludeEvidence(event.target.checked);
            }}
          />
        </label>
      ) : null}

      {copyError ? (
        <p className="share-sheet__error" role="alert">
          {copyError}
        </p>
      ) : null}

      {!canShare ? (
        <>
          <p className="share-sheet__note" role="status">
            {UNSHAREABLE_ORIGIN_NOTICE}
          </p>
          <button
            type="button"
            className="button share-sheet__primary"
            onClick={() =>
              downloadSnapshotHtml(snapshotPayload(payload, { includeEvidence }))
            }
          >
            Download as file
          </button>
        </>
      ) : state === null || state.status === "encoding" ? (
        <p className="share-sheet__note" role="status">
          Preparing snapshot…
        </p>
      ) : state.status === "error" ? (
        <p className="share-sheet__error" role="alert">
          {state.message}
        </p>
      ) : state.status === "tooLarge" ? (
        <div className="share-sheet__result">
          <p className="share-sheet__note" role="status">
            This landscape is too large for a link ({state.length.toLocaleString()} characters).
            Download a self-contained file instead.
          </p>
          <button
            type="button"
            className="button share-sheet__primary"
            onClick={() => downloadSnapshotHtml(snapshotPayload(payload, { includeEvidence }))}
          >
            Download as file
          </button>
        </div>
      ) : (
        <div className="share-sheet__result">
          <label className="sr-only" htmlFor="share-url">
            Shareable link
          </label>
          <input id="share-url" className="input" readOnly value={state.url} />
          <button type="button" className="button" onClick={() => void copy(state.url)}>
            {copied ? <CheckIcon size={14} /> : <CopyIcon size={14} />} Copy link
          </button>
          <p className="share-sheet__note">
            This link cannot be revoked. Nothing in the link is sent to a server.
          </p>
        </div>
      )}
    </Dialog>
  );
}

function ShareSheetBody({
  onClose,
  onCreate,
  onRevoke,
  payload,
}: {
  onClose: () => void;
  onCreate: (days: number) => Promise<ShareLink>;
  onRevoke?: (id: string) => Promise<void>;
  payload?: SharedArtifactPayload | null;
}) {
  const [days, setDays] = useState(7);
  const [link, setLink] = useState<ShareLink | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [revoked, setRevoked] = useState(false);

  const origin = currentShareOrigin();
  const canCreate = shareUrlFor(origin, "/shared/x") !== null;

  async function create() {
    setBusy(true);
    setError(null);
    try {
      const created = await onCreate(days);
      setLink(created);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not create the link.");
    } finally {
      setBusy(false);
    }
  }

  async function copy() {
    if (!link || !shareUrl) {
      return;
    }
    try {
      await navigator.clipboard.writeText(shareUrl);
      setCopied(true);
    } catch {
      setError("Copying was blocked. Select the link and copy it by hand.");
    }
  }

  async function revoke() {
    if (!link || !onRevoke) {
      return;
    }
    setBusy(true);
    try {
      await onRevoke(link.id);
      setRevoked(true);
      setLink(null);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not revoke the link.");
    } finally {
      setBusy(false);
    }
  }

  let publicUrl: string | null = null;
  if (link && link.shareable && link.url) {
    try {
      const u = new URL(link.url);
      if (u.protocol === "http:" || u.protocol === "https:") {
        publicUrl = `${u.origin}/shared/${link.token}`;
      }
    } catch {
      // fall through to shareUrlFor below
    }
  }
  const shareUrl = link ? (publicUrl ?? shareUrlFor(origin, `/shared/${link.token}`)) : null;

  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      title="Share a read-only link"
    >
      <p className="share-sheet__body">
        One artifact, read-only, expiring. The link never carries the workspace, memory,
        conversations, or connector secrets.
      </p>

      {error ? (
        <p className="share-sheet__error" role="alert">
          {error}
        </p>
      ) : null}

      {link ? (
        shareUrl === null ? (
          <>
            <p className="share-sheet__note" role="status">
              {UNSHAREABLE_ORIGIN_NOTICE}
            </p>
            {payload ? (
              <button
                type="button"
                className="button share-sheet__primary"
                onClick={() => void downloadSnapshotHtml(payload)}
              >
                Download as file
              </button>
            ) : null}
          </>
        ) : (
          <div className="share-sheet__result">
            {link && !link.shareable && (
              <p className="share-sheet__note">
                This link only opens on this machine. Set a public URL to share
                it.
              </p>
            )}
            <label className="sr-only" htmlFor="share-url">
              Shareable link
            </label>
            <input id="share-url" className="input" readOnly value={shareUrl} />
            <button type="button" className="button" onClick={() => void copy()}>
              {copied ? <CheckIcon size={14} /> : <CopyIcon size={14} />} Copy link
            </button>
            {onRevoke ? (
              <button
                type="button"
                className="quiet-action quiet-action--danger"
                disabled={busy}
                onClick={() => void revoke()}
              >
                Revoke link
              </button>
            ) : (
              <p className="share-sheet__note">
                This link cannot be revoked from this build. It stops working on its own when it
                expires.
              </p>
            )}
          </div>
        )
      ) : revoked ? (
        <p className="share-sheet__note" role="status">
          The link no longer works.
        </p>
      ) : canCreate ? (
        <div className="share-sheet__create">
          <label className="share-sheet__field" htmlFor="share-duration">
            Link expires
            <select
              id="share-duration"
              className="select"
              value={days}
              disabled={busy}
              onChange={(event) => setDays(Number(event.target.value))}
            >
              {DURATIONS.map((option) => (
                <option key={option.days} value={option.days}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>
          <button
            type="button"
            className="button share-sheet__primary"
            disabled={busy}
            onClick={() => void create()}
          >
            {busy ? "Creating…" : "Create link"}
          </button>
        </div>
      ) : payload ? (
        <>
          <p className="share-sheet__note" role="status">
            {UNSHAREABLE_ORIGIN_NOTICE}
          </p>
          <button
            type="button"
            className="button share-sheet__primary"
            onClick={() => void downloadSnapshotHtml(payload)}
          >
            Download as file
          </button>
        </>
      ) : (
        <p className="share-sheet__note" role="status">
          {UNSHAREABLE_ORIGIN_NOTICE}
        </p>
      )}
    </Dialog>
  );
}
