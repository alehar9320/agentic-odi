import { useEffect, useState } from "react";

import { BannerBridge, useBannerActionDispatcher } from "./banners/BannerBridge";
import { BannerProvider, useBanner } from "./banners/BannerProvider";
import { BannerStack } from "./banners/BannerStack";
import { BannerToasts } from "./banners/BannerToasts";
import { BootFailurePage } from "./components/BootFailurePage";
import { ChangelogModal } from "./components/ChangelogModal";
import { ChatStage } from "./components/chat/ChatStage";
import { ThreadComposer } from "./components/chat/ThreadComposer";
import { ConnectorSuggestionModal } from "./components/customize/ConnectorSuggestionModal";
import { CustomizePage } from "./components/customize/CustomizePage";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { SharedArtifact } from "./components/SharedArtifact";
import { StudioBar } from "./components/layout/StudioBar";
import { WorkbenchRail } from "./components/workspace/WorkbenchRail";
import { WorkspacePanel } from "./components/workspace/WorkspacePanel";
import { dialogOpen, focusComposer, startComposerCommand } from "./lib/composerFocus";
import {
  HELP_TEXT,
  IMPACT_PROMPT,
  STUDIO_COMMANDS,
  isSlashCommand,
  type StudioCommand,
} from "./lib/commands";
import { isEditableTarget } from "./lib/commands";
import { sharedTokenFromPath } from "./lib/share";
import type { WorkspacePanelId } from "./types";
import { FirstRunWizard, OnboardingProvider } from "./onboarding";
import { StudioRuntimeProvider } from "./assistant/StudioRuntime";
import { StudioProvider, useStudio } from "./state/StudioContext";
import { UpdateBanner, UpdateProvider } from "./updater";
import { initInstall } from "./install";

/**
 * One room, one intelligence.
 *
 * The conversation owns the stage at every moment. The rail above it is the
 * only navigation, and it is derived from what the thread has produced. A
 * workspace view docks beside the thread instead of replacing it, so the
 * composer never leaves the screen.
 */
function StudioShell() {
  const {
    activePanel,
    closePanel,
    closeSetup,
    customizeOpen,
    closeCustomize,
    startNewThread,
    streaming,
    stopStreaming,
    bootError,
    recheckBoot,
    pushNotice,
    clearChat,
    openSetup,
    sendMessage,
    canvas,
    brief,
    settings,
    mcpReachable,
    llmHealth,
    stageMode,
    returnToThread,
  } = useStudio();
  const { view } = useBanner();
  const { onIntent, onAction, onDismiss } = useBannerActionDispatcher();
  const [showChangelog, setShowChangelog] = useState(false);

  function goHome() {
    // Home closes what is open and leaves the thread alone. Discarding it is
    // the other control's job, and only after asking what is being lost.
    closePanel();
    closeSetup();
    closeCustomize();
  }

  function newThread(options?: { stop?: boolean }) {
    startNewThread(options);
    closePanel();
    closeSetup();
    closeCustomize();
  }

  const VIEW_COMMANDS = new Set<string>([
    "records",
    "landscape",
    "brief",
    "jobmap",
    "segments",
    "evidence",
    "settings",
  ]);

  function runCommand(command: StudioCommand) {
    if (VIEW_COMMANDS.has(command.id)) {
      openPanel(command.id as WorkspacePanelId);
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
      case "status":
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
          ].join("\n"),
        );
        return;
      default:
        return;
    }
  }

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

  // One listener for the keys the whole room shares. The composer registers
  // how to take the caret (lib/composerFocus), so this is installed once for
  // the shell instead of once per composer.
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      const modifier = event.metaKey || event.ctrlKey;

      if (modifier && !event.altKey && event.key.toLowerCase() === "k") {
        if (dialogOpen()) {
          return;
        }
        if (focusComposer()) {
          event.preventDefault();
        }
        return;
      }

      // `/` is a command only where it cannot be a character: inside a field
      // the slash belongs to what the person is typing.
      if (event.key === "/" && !modifier && !event.altKey) {
        if (dialogOpen() || isEditableTarget(event.target)) {
          return;
        }
        if (startComposerCommand()) {
          event.preventDefault();
        }
        return;
      }

      if (event.key === "Escape") {
        // A dialog owns its Escape. Closing it must not also stop the reply
        // behind it or move the caret out from under the person.
        if (dialogOpen()) {
          return;
        }
        if (streaming) {
          stopStreaming();
          return;
        }
        // In canvas mode a lens is on stage. Escape closes peek or drill first
        // (handled by the drawer), then returns to the thread: close the lens
        // and take the caret back to the composer.
        if (activePanel) {
          returnToThread();
          focusComposer();
          return;
        }
        // Nothing is open, so Escape does the one thing it can: it takes you
        // back to the place where you can type.
        focusComposer();
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [activePanel, closePanel, streaming, stopStreaming, returnToThread]);

  // Capture the install prompt as early as possible so the browser's
  // beforeinstallprompt event is not missed before Settings is opened.
  useEffect(() => {
    initInstall();
  }, []);

  // A damaged database is not a broken screen: the file is intact on disk and
  // the only honest thing to show is that failure, not a zeroed-out studio.
  // This return sits after every hook so the hook order never changes.
  if (bootError) {
    return <BootFailurePage error={bootError} onRecheck={() => void recheckBoot()} />;
  }

  return (
    <div className="studio-app">
      <a className="skip-link" href="#studio-stage">
        Skip to conversation
      </a>
      <BannerBridge />
      <BannerToasts />
      <BannerStack
        banners={view.visible}
        overflow={view.overflow}
        onDismiss={onDismiss}
        onAction={onAction}
        onIntent={onIntent}
      />
      <StudioBar
        onHome={goHome}
        onNew={newThread}
        onChangelog={() => setShowChangelog(true)}
      />
      <UpdateBanner />
      <main id="studio-stage" className="stage" tabIndex={-1}>
        {customizeOpen ? (
          <CustomizePage />
        ) : stageMode === "canvas" ? (
          // Canvas mode: the lens fills the stage, the transcript stays mounted
          // but hidden (scroll preserved), and the composer is a dock along the
          // bottom. The lens stops sharing stage__split with the thread.
          <div className="stage__canvas">
            <div className="stage__composer-dock">
              <ThreadComposer
                onCommand={runCommand}
                onSlashCommand={submitCommand}
              />
            </div>
            <WorkspacePanel />
            <div className="stage__thread--hidden" aria-hidden="true">
              <ChatStage hideComposer />
            </div>
          </div>
        ) : (
          <div className="stage__split">
            <div className="stage__thread">
              <WorkbenchRail />
              <ChatStage />
            </div>
          </div>
        )}
      </main>
      <ChangelogModal isOpen={showChangelog} onClose={() => setShowChangelog(false)} />
      <ConnectorSuggestionModal />
    </div>
  );
}

export { StudioShell };

export default function App() {
  // A shared link opens one artifact and nothing else. It must render without
  // the workspace boot — no canvas fetch, no rail, no composer, no sidecar
  // config — so it is decided before any provider mounts.
  const sharedToken =
    typeof window === "undefined" ? null : sharedTokenFromPath(window.location.pathname);

  if (sharedToken) {
    return (
      <ErrorBoundary>
        <SharedArtifact token={sharedToken} />
      </ErrorBoundary>
    );
  }

  return (
    <ErrorBoundary>
      <UpdateProvider>
        <StudioProvider>
          <BannerProvider>
            <StudioRuntimeProvider>
              <OnboardingProvider>
                <StudioShell />
                <FirstRunWizard />
              </OnboardingProvider>
            </StudioRuntimeProvider>
          </BannerProvider>
        </StudioProvider>
      </UpdateProvider>
    </ErrorBoundary>
  );
}
