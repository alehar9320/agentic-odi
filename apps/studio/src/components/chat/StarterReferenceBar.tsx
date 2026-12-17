import { useState } from "react";

import {
  planSampleRemoval,
  removeSampleRecords,
  sampleRecordsIn,
  starterRecordsIn,
} from "../../onboarding/sampleCleanup";
import { useStudio } from "../../state/StudioContext";
import type { StudioBrief } from "../../types";

/**
 * Reference mode, said plainly.
 *
 * While the workspace carries a starter reference, this strip names it, links
 * to where it came from, and offers the two ways out: another reference, or the
 * person's own context. A brief without a reference renders nothing at all.
 */
export function StarterReferenceBar() {
  const {
    brief,
    canvas,
    saveBrief,
    openSetup,
    deleteEvidence,
    deleteOutcome,
    deleteStep,
    deleteJob,
  } = useStudio();
  const [busy, setBusy] = useState(false);

  const reference = brief?.starter_reference;
  if (!reference) {
    return null;
  }

  async function startOwn() {
    if (busy || !brief) {
      return;
    }
    setBusy(true);
    try {
      // The ids decide what goes: starter and tour records only, so a person's
      // own jobs and outcomes survive even when the sidecar is unreachable.
      const records = planSampleRemoval(starterRecordsIn(canvas), sampleRecordsIn(canvas));
      if (records.length) {
        await removeSampleRecords(records, {
          deleteEvidence,
          deleteOutcome,
          deleteStep,
          deleteJob,
        });
      }
    } catch {
      // The strip still hands the person their own context.
    } finally {
      setBusy(false);
    }
    const own: StudioBrief = { ...brief };
    delete own.starter_reference;
    saveBrief(own);
    openSetup();
  }

  return (
    <div className="starter-reference" role="region" aria-label="Starter reference">
      <p className="starter-reference__line">
        <span className="mainstage__provenance">STARTER</span>
        <span className="starter-reference__title">{reference.title}</span>
        <a
          className="starter-reference__source"
          href={reference.source_url}
          target="_blank"
          rel="noopener noreferrer"
        >
          {reference.source_label}
        </a>
      </p>
      <div className="starter-reference__actions">
        <button type="button" className="quiet-action" onClick={openSetup} disabled={busy}>
          Try another reference
        </button>
        <button
          type="button"
          className="quiet-action"
          onClick={() => void startOwn()}
          disabled={busy}
        >
          Start with my own context
        </button>
      </div>
    </div>
  );
}
