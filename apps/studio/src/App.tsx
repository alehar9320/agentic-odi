import { useEffect, useState } from "react";

import { ResizablePanel, ResizablePanelGroup } from "@/components/ui/resizable";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import { LogicalSize } from "@tauri-apps/api/dpi";
import { BannerBridge, useBannerActionDispatcher } from "./banners/BannerBridge";
import { BannerProvider, useBanner } from "./banners/BannerProvider";
import { BannerStack } from "./banners/BannerStack";
import { BannerToasts } from "./banners/BannerToasts";
import { BootFailurePage } from "./components/BootFailurePage";
import { ChangelogModal } from "./components/ChangelogModal";
import { ChatStage, useStudioCommands } from "./components/chat/ChatStage";
import { ThreadComposer } from "./components/chat/ThreadComposer";
import { ConnectorSuggestionModal } from "./components/customize/ConnectorSuggestionModal";
import { CustomizePage } from "./components/customize/CustomizePage";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { SharedArtifact } from "./components/SharedArtifact";
import { StudioBar } from "./components/layout/StudioBar";
import { WorkbenchRail } from "./components/workspace/WorkbenchRail";
import { WorkspacePanel } from "./components/workspace/WorkspacePanel";
import { dialogOpen, focusComposer, startComposerCommand } from "./lib/composerFocus";
import { isEditableTarget } from "./lib/commands";
import { sharedTokenFromPath } from "./lib/share";
import { isTauri } from "./bridge/desktopBridge";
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
    peek,
    setPeek,
    bootError,
    recheckBoot,
    migrationError,
    retryLegacyMigration,
    stageMode,
  } = useStudio();
  // Canvas mode docks the composer over the lens, so the shell needs the same
  // command handlers the thread's composer uses.
  const { runCommand, submitCommand } = useStudioCommands();
  const { view, raise, resolve } = useBanner();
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
        // Close a peek drawer before anything else: it overlays the canvas and
        // owns focus while open.
        if (peek) {
          setPeek(null);
          return;
        }
        // A running reply stops before the lens closes, so Escape never loses
        // an in-flight answer to a stray key (#692, #1331).
        if (streaming) {
          stopStreaming();
          return;
        }
        // A lens owns Escape: close it once the reply has settled.
        if (activePanel) {
          closePanel();
          return;
        }
        // Nothing is open, so Escape does the one thing it can: it takes you
        // back to the place where you can type.
        focusComposer();
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [activePanel, closePanel, streaming, stopStreaming, peek, setPeek]);

  // Capture the install prompt as early as possible so the browser's
  // beforeinstallprompt event is not missed before Settings is opened.
  useEffect(() => {
    initInstall();
  }, []);

  // Remember the window size across desktop sessions so the app reopens at the
  // size the person last chose, like Linear / Copilot. No-op in the browser
  // and in tests (isTauri is false there).
  useEffect(() => {
    if (!isTauri()) return;
    const win = getCurrentWebviewWindow();
    let unlisten: (() => void) | undefined;

    const save = () => {
      win.innerSize().then(({ width, height }) => {
        try {
          localStorage.setItem("studio:window-size", JSON.stringify({ width, height }));
        } catch { /* ignored: storage may be unavailable or quota-full */ }
      }).catch(() => {});
    };

    (async () => {
      try {
        const raw = localStorage.getItem("studio:window-size");
        if (raw) {
          const { width, height } = JSON.parse(raw);
          await win.setSize(new LogicalSize(width, height));
        }
      } catch { /* ignored: malformed stored size or tauri unavailable */ }
      const un = await win.listen("tauri://resize", () => save());
      unlisten = un;
    })();

    window.addEventListener("beforeunload", save);

    return () => {
      unlisten?.();
      window.removeEventListener("beforeunload", save);
    };
  }, []);

  // A legacy key that could not be moved to the sidecar's write-only store is
  // a warning, not a wall. The browser copy is kept, so nothing is lost, and
  // the Studio stays usable: an unreachable sidecar is exactly the state that
  // fails the migration, and taking the shell away there would lock the person
  // out of work that never depended on the key.
  useEffect(() => {
    if (!migrationError) {
      return;
    }
    raise({
      kind: "model-key-unsaved",
      body: [migrationError.message, migrationError.suggestion].filter(Boolean).join(" "),
      actions: [
        {
          label: "Retry",
          run: () => {
            void retryLegacyMigration();
          },
          tone: "primary",
        },
      ],
    });
    return () => resolve("model-key-unsaved");
  }, [migrationError, raise, resolve, retryLegacyMigration]);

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
            <WorkspacePanel />
            <div className="stage__composer-dock">
              <ThreadComposer
                onCommand={runCommand}
                onSlashCommand={submitCommand}
                suggestions={false}
              />
            </div>
            <div className="stage__thread--hidden" aria-hidden="true">
              <ChatStage hideComposer />
            </div>
          </div>
        ) : (
          <div className="stage__split">
            <ResizablePanelGroup orientation="horizontal" className="stage__split-group">
              <ResizablePanel className="stage__thread" minSize="40%">
                <WorkbenchRail />
                <ChatStage />
              </ResizablePanel>
              <WorkspacePanel />
            </ResizablePanelGroup>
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
