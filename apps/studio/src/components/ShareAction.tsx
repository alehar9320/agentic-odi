import { useMemo, useState } from "react";

import { createShareLink } from "../api/studioApi";
import { canvasHasRecords, isBrowserCanvas } from "../lib/canvasProvenance";
import { useStudio } from "../state/StudioContext";
import { useCanvasState } from "../state/canvas/CanvasContext";
import type { SharedArtifactPayload } from "../types";
import { ShareSheet } from "./ShareSheet";

/**
 * The way to make one read-only link from the landscape.
 *
 * When the sidecar is reachable, creation mints a scoped token on `/api/share`
 * and opens `/shared/:token`. When running without a sidecar (`sidecarReachable
 * === false` or the browser-local store answered), the landscape is encoded
 * into the URL fragment (`/shared#s=…`) or downloaded as a self-contained HTML
 * file if it does not fit a link. An empty canvas has nothing to share.
 */
export function ShareAction() {
  const { sidecarReachable } = useStudio();
  const { canvasState } = useCanvasState();
  const [open, setOpen] = useState(false);

  const hasRecords = canvasHasRecords(canvasState.data);
  const isLocal = sidecarReachable === false || isBrowserCanvas(canvasState.data);
  const disabled = !hasRecords;
  const reason = !hasRecords ? "Nothing to share yet." : null;

  const snapshotSource = useMemo<SharedArtifactPayload | null>(() => {
    if (!open || !isLocal || !canvasState.data) {
      return null;
    }
    return {
      kind: "landscape",
      expires_at: "",
      generated_at: canvasState.data.provenance?.generated_at ?? new Date().toISOString(),
      source: canvasState.data.source,
      jobs: canvasState.data.jobs,
      outcomes: canvasState.data.outcomes,
      evidence: canvasState.data.evidence,
    };
  }, [open, isLocal, canvasState.data]);

  return (
    <div className="share-action">
      <button
        type="button"
        className="landscape__action"
        disabled={disabled}
        aria-disabled={disabled}
        title={reason ?? "Create a read-only link to this landscape"}
        onClick={() => setOpen(true)}
      >
        Share
      </button>
      {reason ? (
        <p className="share-action__reason" role="status">
          {reason}
        </p>
      ) : null}
      <ShareSheet
        isOpen={open}
        onClose={() => setOpen(false)}
        onCreate={(days) => createShareLink({ kind: "landscape", expires_in_days: days })}
        snapshotSource={snapshotSource}
      />
    </div>
  );
}
