import { useEffect, useRef, useState } from "react";

import { ThreadPrimitive, useAui, useThreadViewport } from "@assistant-ui/react";

import { attachmentText } from "../../assistant/attachments";
import { asStudioError } from "../../api/studioApi";
import { isFeatureEnabled } from "../../features/flags";
import { canvasStatus } from "../../lib/canvasProvenance";
import { arrivalAnnouncement, arrivalLabel, arrivedSince } from "./arrivalCount";
import {
  HELP_TEXT,
  IMPACT_PROMPT,
  STUDIO_COMMANDS,
  isSlashCommand,
  planInterview,
  type StudioCommand,
  type TranscriptFile,
} from "../../lib/commands";
import { useReducedMotion } from "../../lib/useReducedMotion";
import { useStudio } from "../../state/StudioContext";
import {
  isStarterRecordId,
  planSampleRemoval,
  removeSampleRecords,
  starterRecordsIn,
} from "../../onboarding/sampleCleanup";
import type { StudioBrief, WorkspacePanelId } from "../../types";
import { IntroConversation } from "../setup/IntroConversation";
import { SetupConversation } from "../setup/SetupConversation";
import { BlockedReasonNote } from "../BlockedReasonNote";
import { SearchIcon } from "../icons";
import { ThreadElement } from "../../vendor/components/assistant/thread";
import { Conversation } from "./Conversation";
import { ConversationSearchBar } from "./ConversationSearchBar";
import { GuidanceHint } from "./GuidanceHint";
import { Hero } from "./Hero";
import { SelectionToolbar } from "./SelectionToolbar";
import { ThreadComposer } from "./ThreadComposer";
import { addPaletteRecent } from "../../lib/paletteRecents";
import { dialogOpen, registerCommandRunner } from "../../lib/composerFocus";
import { shortcutHint } from "../../lib/shortcuts";

const VIEW_COMMANDS = new Set<string>([
  "records",
  "landscape",
  "brief",
  "jobmap",
  "segments",
  "evidence",
  "dashboard",
  "settings",
]);

/**
 * The one scroll control.
 *
 * assistant-ui owns the viewport: `ThreadPrimitive.Viewport autoScroll` follows
 * the bottom and stops when a person scrolls up, and `useThreadViewport` exposes
 * that as `isAtBottom`. This component only adds the signal the viewport lacks —
 * how much arrived while the reader was away — and the way back, so there is
 * still exactly one authority over `scrollTop`.
 *
 * `messageCount` counts messages, not tokens: the tail assistant message exists
 * from the first frame and only its content grows, so a long stream announces
 * once, not per delta.
 */
function LatestMessageButton({ messageCount }: { messageCount: number }) {
  const isAtBottom = useThreadViewport((state) => state.isAtBottom);
  // A reader who asked for less motion should land on the newest reply, not
  // watch the transcript animate past everything in between.
  const reducedMotion = useReducedMotion();

  // The transcript length last seen from the bottom. It only advances while the
  // reader is at the bottom, so a scroll up freezes it and the difference is
  // what arrived in their absence. Adjusting it during render (not in an effect)
  // is React's documented pattern and keeps the count out of a second commit.
  const [seen, setSeen] = useState(messageCount);
  if (isAtBottom && seen !== messageCount) {
    setSeen(messageCount);
  }
  const arrived = isAtBottom ? 0 : arrivedSince(seen, messageCount);

  return (
    <>
      {!isAtBottom && (
        <ThreadPrimitive.ScrollToBottom
          className="chat__latest"
          behavior={reducedMotion ? "auto" : "smooth"}
        >
          {arrivalLabel(arrived)}
        </ThreadPrimitive.ScrollToBottom>
      )}
      {/* Always mounted, and updated only when the count changes, so a screen
          reader hears it once per arrival and never once per streamed token. */}
      <p className="sr-only" role="status" aria-live="polite" aria-label="New replies">
        {arrivalAnnouncement(arrived)}
      </p>
    </>
  );
}

/**
 * Reference-mode strip shown when the inquiry began from a starter reference.
 * Names the source so the person always knows they are in reference mode, and
 * offers one-click paths to switch references or start fresh with their own
 * context. Only rendered when `brief?.starter_reference` is set.
 */
function StarterReferenceStrip({
  starterReference,
  onTryAnother,
  onStartOwn,
}: {
  starterReference: NonNullable<StudioBrief["starter_reference"]>;
  onTryAnother: () => void;
  onStartOwn: () => void;
}) {
  return (
    <div className="mainstage__starter-reference" role="region" aria-label="Starter reference">
      <span className="mainstage__provenance">Starter reference</span>
      <span className="mainstage__starter-title">{starterReference.title}</span>
      {starterReference.source_label ? (
        <a
          href={starterReference.source_url}
          target="_blank"
          rel="noopener noreferrer"
          className="mainstage__starter-link"
        >
          {starterReference.source_label}
        </a>
      ) : (
        <a
          href={starterReference.source_url}
          target="_blank"
          rel="noopener noreferrer"
          className="mainstage__starter-link"
        >
          {starterReference.title}
        </a>
      )}
      <button type="button" className="quiet-action" onClick={onTryAnother}>
        Try another reference
      </button>
      <button type="button" className="quiet-action" onClick={onStartOwn}>
        Start with my own context
      </button>
    </div>
  );
}

export function ChatStage({
  onClearWorkspace,
}: {
  onClearWorkspace?: () => void;
} = {}) {
  const {
    messages,
    threadRestoring,
    restoreFailed,
    sidecarAuthRefused,
    retrySidecarAuth,
    sendMessage,
    pushNotice,
    openPanel,
    closePanel,
    clearChat,
    openSetup,
    setupOpen,
    canvas,
    brief,
    settings,
    capabilities,
    mcpReachable,
    llmHealth,
    hostPolicyReason,
    importInterview,
    deleteEvidence,
    deleteOutcome,
    deleteStep,
    deleteJob,
    saveBrief,
  } = useStudio();
  const aui = useAui();
  // Guards a double-run: a second `/interview` while the first is in flight
  // would import the same transcript twice.
  const importing = useRef(false);

  const empty = messages.length === 0;
  // The provenance chip the rail already shows, reused here so the inquiry's
  // own bar says whether the board it describes is real or a sample (#737).
  const provenance = canvasStatus(canvas);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchFocusRequest, setSearchFocusRequest] = useState(0);
  const searchTriggerRef = useRef<HTMLButtonElement | null>(null);

  async function importFromComposer() {
    if (importing.current) {
      return;
    }
    const attachments = aui.composer.getState().attachments;
    const files: TranscriptFile[] = await Promise.all(
      attachments.map(async (attachment) => ({
        name: attachment.name,
        contentType: attachment.contentType,
        text: attachment.file ? await attachmentText(attachment.file).catch(() => undefined) : undefined,
      })),
    );
    const plan = planInterview(files);
    if (plan.kind === "refuse") {
      pushNotice(plan.reason);
      return;
    }

    const [attachment] = attachments;
    const [file] = files;
    importing.current = true;
    pushNotice(`Importing **${attachment.name}**…`);
    try {
      const result = await importInterview({
        text: file.text ?? "",
        title: plan.title,
        participant: "Participant",
        ...(plan.format ? { format: plan.format } : {}),
        filename: attachment.name,
        ...(brief?.job_id ? { job_id: brief.job_id } : {}),
      });
      await aui.composer.clearAttachments();
      pushNotice(
        `Imported **${result.interview.title}** as an interview with ` +
          `${result.quote_count} quote${result.quote_count === 1 ? "" : "s"}.`,
      );
    } catch (error) {
      // The importer's refusal names the file and the reason; show it as-is
      // rather than a generic failure.
      pushNotice(`Could not import **${attachment.name}**: ${asStudioError(error).message}`);
    } finally {
      importing.current = false;
    }
  }

  useEffect(() => {
    if (empty || setupOpen) {
      return;
    }
    function handleKeyDown(event: KeyboardEvent) {
      if (
        (event.metaKey || event.ctrlKey) &&
        !event.altKey &&
        !event.shiftKey &&
        event.key.toLowerCase() === "f"
      ) {
        if (dialogOpen()) {
          return;
        }
        event.preventDefault();
        setSearchOpen(true);
        setSearchFocusRequest((request) => request + 1);
      }
    }
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [empty, setupOpen]);

  function runCommand(command: StudioCommand) {
    if (VIEW_COMMANDS.has(command.id)) {
      openPanel(command.id as WorkspacePanelId);
      addPaletteRecent(command.id as WorkspacePanelId);
      return;
    }
    switch (command.id) {
      case "help":
        pushNotice(HELP_TEXT);
        return;
      case "new":
      case "home":
        clearChat();
        closePanel();
        onClearWorkspace?.();
        return;
      case "start":
        openSetup();
        return;
      case "jobs": {
        const jobs = canvas?.jobs ?? [];
        const lines = jobs.length
          ? jobs.map((job) => `- **${job.id}** — ${job.name ?? "Untitled job"}`)
          : ["- Nothing captured yet. Use `/start` to name the job."];
        pushNotice(
          [
            `**${jobs.length} job${jobs.length === 1 ? "" : "s"} on the canvas**`,
            ...lines,
            "",
            brief?.job_statement ? `Working job: ${brief.job_statement}` : "",
          ]
            .filter(Boolean)
            .join("\n"),
        );
        openPanel("jobmap");
        return;
      }
      case "impact":
        void sendMessage(IMPACT_PROMPT);
        return;
      case "interview":
        // The transcript goes to the importer, never to the model: this is the
        // one command that writes without a chat turn.
        void importFromComposer();
        return;
      case "capture":
        // With a model, capture is a sentence. Without one, the offline form
        // is the only honest path that still writes to the repository.
        if (llmHealth.healthy === false) {
          openPanel("capture");
          return;
        }
        void sendMessage(
          "I want to capture an outcome I heard from a customer. Ask me what they said.",
        );
        return;
      case "status": {
        const unavailable = capabilities.filter(
          (capability) => capability.status === "unavailable",
        );
        pushNotice(
          [
            "**Studio status**",
            `- Model: ${settings.model_name} at ${settings.base_url} — ${
              llmHealth.healthy === null
                ? "checking"
                : llmHealth.healthy
                  ? "reachable"
                  : "offline"
            }`,
            `- MCP: ${mcpReachable ? "connected" : "offline"} (${settings.mcp_url})`,
            `- Context: ${
              brief ? `${brief.product_name || "named job"} — ${brief.job_statement}` : "not set"
            }`,
            `- Canvas: ${canvas?.jobs.length ?? 0} jobs, ${canvas?.outcomes.length ?? 0} outcomes`,
            ...unavailable.map(
              (capability) =>
                `- Unavailable: ${capability.label}${capability.reason ? ` — ${capability.reason}` : ""}`,
            ),
          ].join("\n"),
        );
        return;
      }
      default:
        return;
    }
  }

  // The global palette reaches this stage's command dispatcher from any view;
  // it re-registers each render so the closure never sees stale canvas data.
  useEffect(() => registerCommandRunner(runCommand));

  function submitCommand(text: string) {
    if (!isSlashCommand(text)) {
      return false;
    }
    const token = text.split(/\s+/)[0].toLowerCase();
    const command = STUDIO_COMMANDS.find((entry) => entry.name === token);
    if (command) {
      runCommand(command);
    } else {
      pushNotice(`Unknown command: \`${token}\`. Type \`/help\` for the full list.`);
    }
    return true;
  }

  if (setupOpen) {
    return isFeatureEnabled("firstRunIntro") ? <IntroConversation /> : <SetupConversation />;
  }

  const composer = (autoFocus = false) => (
    <ThreadComposer
      onCommand={(command) => runCommand(command)}
      onSlashCommand={submitCommand}
      {...(autoFocus ? { autoFocus: true } : {})}
    />
  );

  // The page's own policy refused the configured provider. Say so where the
  // person asks, not only in Settings, and keep the deterministic surfaces
  // offered below it — local data still answers without a model (#1295).
  const hostPolicyNote = hostPolicyReason ? (
    <BlockedReasonNote capability="endpoint-model" />
  ) : null;

  // Starter-reference strip handlers, only relevant when the brief came from
  // a starter reference (#1394).
  const showStarterStrip = Boolean(brief?.starter_reference);
  const onTryAnotherReference = () => {
    openSetup();
  };
  const onStartOwnContext = async () => {
    if (!brief) {
      return;
    }
    // Remove only starter-reference and sample records; user records survive.
    const records = starterRecordsIn(canvas);
    if (records.length) {
      try {
        await removeSampleRecords(
          planSampleRemoval(records),
          { deleteEvidence, deleteOutcome, deleteStep, deleteJob },
        );
      } catch {
        // A failed cleanup must not trap the person; continue to own context.
      }
    }
    // Clear the starter-reference marker so the strip no longer shows.
    // Drop any starter REF-*-JOB id so the next intro creates a real job
    // instead of trying to update a removed starter record.
    saveBrief({
      ...brief,
      starter_reference: undefined,
      ...(brief.job_id && isStarterRecordId(brief.job_id) ? { job_id: undefined } : {}),
    });
    openSetup();
  };

  const auraBackdrop = (
    <div className="chat__aura" aria-hidden="true">
      <div className="chat__aura-orb chat__aura-orb--indigo" />
      <div className="chat__aura-orb chat__aura-orb--sky" />
      <div className="chat__aura-orb chat__aura-orb--violet" />
    </div>
  );

  // One assistant-ui thread frame for both states: the Element owns the root,
  // the viewport, and the footer the composer docks into, so an empty stage and
  // a running thread share the same layout instead of two hand-built ones.
  if (empty) {
    return (
      <ThreadElement
        empty
        className="chat--empty"
        aria-label="Studio conversation"
        backdrop={auraBackdrop}
        welcome={
          <>
            {/* Hold the hero until boot has looked for a stored thread, so a
                reload with one never paints home first (#695 D17). */}
            {threadRestoring ? null : (
              <>
                <Hero />
                {sidecarAuthRefused ? (
                  <p className="chat__restore-note" role="alert">
                    The local service refused this browser (401). It is running, but this
                    page has no valid access token.{" "}
                    <button
                      type="button"
                      className="quiet-action"
                      onClick={() => void retrySidecarAuth()}
                    >
                      Retry
                    </button>
                  </p>
                ) : restoreFailed ? (
                  <p className="chat__restore-note">
                    Your last thread could not be reopened. Starting fresh here.
                  </p>
                ) : null}
              </>
            )}
            {hostPolicyNote}
            {composer(true)}
          </>
        }
        composer={null}
      />
    );
  }

  return (
    <ThreadElement
      aria-label="Studio conversation"
      backdrop={auraBackdrop}
      header={
        <>
          {/* Outside the viewport, so the toolbar is never clipped by the scroll
              frame; absent on the empty stage because there is nothing to quote. */}
          <SelectionToolbar />
          <header className="mainstage__bar">
            <h2 className="mainstage__title">
              {brief?.product_name || brief?.job_statement || "This conversation"}
            </h2>
            <div className="mainstage__bar-actions">
              {provenance ? (
                <span
                  className={`mainstage__provenance${provenance.label === "OFFLINE" ? " is-offline" : ""}`}
                  title={provenance.detail}
                >
                  {provenance.label}
                </span>
              ) : null}
              <button
                ref={searchTriggerRef}
                type="button"
                className="quiet-action mainstage__find"
                aria-label="Find in conversation"
                title={`Find in conversation (${shortcutHint("find")})`}
                aria-expanded={searchOpen}
                onClick={() => setSearchOpen((open) => !open)}
              >
                <SearchIcon size={13} />
                <span>Find</span>
              </button>
            </div>
          </header>
          {showStarterStrip && brief?.starter_reference && (
            <StarterReferenceStrip
              starterReference={brief.starter_reference}
              onTryAnother={onTryAnotherReference}
              onStartOwn={onStartOwnContext}
            />
          )}
          {searchOpen ? (
            <ConversationSearchBar
              focusRequest={searchFocusRequest}
              onClose={() => {
                setSearchOpen(false);
                searchTriggerRef.current?.focus();
              }}
            />
          ) : null}
        </>
      }
      messages={<Conversation />}
      float={<LatestMessageButton messageCount={messages.length} />}
      composer={
        <>
          <GuidanceHint />
          {hostPolicyNote}
          {composer()}
        </>
      }
    />
  );
}
