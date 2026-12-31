import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";

import { ResizablePanel, ResizablePanelGroup } from "@/components/ui/resizable";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import { PhysicalSize } from "@tauri-apps/api/dpi";
import { BannerBridge, useBannerActionDispatcher } from "./banners/BannerBridge";
import { BannerProvider, useBanner } from "./banners/BannerProvider";
import { BannerStack } from "./banners/BannerStack";
import { BannerToasts } from "./banners/BannerToasts";
import { BootFailurePage } from "./components/BootFailurePage";
import { ChangelogModal } from "./components/ChangelogModal";
import { KeyboardShortcutsModal } from "./components/KeyboardShortcutsModal";
import { ChatStage } from "./components/chat/ChatStage";
import { BriefingBanner } from "./components/notifications/BriefingBanner";
import { ConnectorSuggestionModal } from "./components/customize/ConnectorSuggestionModal";
const CustomizePage = lazy(() =>
  import("./components/customize/CustomizePage").then((m) => ({ default: m.CustomizePage })),
);
import { ErrorBoundary } from "./components/ErrorBoundary";
import { LeftDrawer } from "./components/layout/LeftDrawer";
import { MobileBottomNav } from "./components/layout/MobileBottomNav";
import { CaptureSheet } from "./components/mobile/CaptureSheet";
import { ShellBar } from "./components/layout/ShellBar";
import { SharedArtifact } from "./components/SharedArtifact";
import { GlobalCommandPalette } from "./components/workspace/GlobalCommandPalette";
import { PeekDrawer } from "./components/workspace/PeekDrawer";
import { SearchBox } from "./components/search/SearchBox";
import { PanelBoundary } from "./components/workspace/PanelBoundary";
import { WorkspacePanel } from "./components/workspace/WorkspacePanel";
import { findPanel } from "./components/workspace/panels";
const WorkspaceStage = lazy(() =>
  import("./components/workspace/WorkspaceStage").then((m) => ({ default: m.WorkspaceStage })),
);
import { dialogOpen, focusComposer, startComposerCommand } from "./lib/composerFocus";
import { homeTitle, threadTitle, unreadPrefix } from "./lib/brand";
import { isEditableTarget } from "./lib/commands";
import { sharedSnapshotFromLocation, sharedTokenFromPath } from "./lib/share";
import { useMediaQuery } from "./lib/useMediaQuery";
import { SHELL_MOBILE_QUERY } from "./lib/breakpoints";
import { useFirstWinNote } from "./lib/firstWins";
import { isTauri } from "./bridge/desktopBridge";
import {
  WINDOW_SIZE_STORAGE_KEY,
  clampWindowSize,
  createDebouncedWindowSizeSaver,
  parseStoredWindowSize,
} from "./lib/windowSize";
import { FirstRunWizard, OnboardingProvider } from "./onboarding";
import { GuidedTourProvider } from "./onboarding/guidedTour";
import { StudioRuntimeProvider } from "./assistant/StudioRuntime";
import { StudioProvider, useStudio } from "./state/StudioContext";
import { useCanvasState } from "./state/canvas/CanvasContext";
import type { WorkspacePanelId } from "./types";
import type { Detail } from "./state/regions";
import { UpdateProvider } from "./updater";
import { initInstall } from "./install";

const LEFT_DRAWER_STORAGE_KEY = "studio.layout.leftDrawerOpen";

function readDesktopLeftDrawerPref(): boolean {
  if (typeof window === "undefined") {
    return false;
  }
  try {
    return window.localStorage.getItem(LEFT_DRAWER_STORAGE_KEY) === "true";
  } catch {
    return false;
  }
}

/**
 * Three-pane Studio shell.
 *
 * The Left Drawer houses primary navigation, workspace lenses, and thread
 * history; the fluid center canvas holds the conversation or Customize stage;
 * the Right Drawer docks contextual detail lenses beside the conversation.
 */
function StudioShell() {
  const {
    stageView,
    closeStageView,
    openPanel,
    detail,
    openDetail,
    closeDetail,
    setupOpen,
    closeSetup,
    customizeOpen,
    closeCustomize,
    startNewThread,
    streaming,
    stopStreaming,
    bootError,
    recheckBoot,
    navigateTo,
    conversationId,
    conversations,
    messages,
    unreadSignalCount,
    migrationError,
    retryLegacyMigration,
    peek,
    setPeek,
    activePanel,
    briefSavedCount,
  } = useStudio();
  const { view, raise, resolve } = useBanner();
  const { canvas } = useCanvasState();

  // One calm line the first time the person reaches each milestone: first
  // customer words, first scored outcome, first complete job map, first saved
  // brief. Shown once per workspace through the existing toast surface.
  useFirstWinNote(canvas, briefSavedCount);
  const { onIntent, onAction, onDismiss } = useBannerActionDispatcher();
  const [showChangelog, setShowChangelog] = useState(false);
  const [showShortcuts, setShowShortcuts] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const focusSnapshotRef = useRef<{ left: boolean; detail: Detail | null; rightOpen: boolean } | null>(null);
  const [captureOpen, setCaptureOpen] = useState(false);

  const isMobile = useMediaQuery(SHELL_MOBILE_QUERY);
  const [leftDrawerOpen, setLeftDrawerOpen] = useState(() => {
    if (
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia(SHELL_MOBILE_QUERY).matches
    ) {
      return false;
    }
    return readDesktopLeftDrawerPref();
  });
  const [prevMobile, setPrevMobile] = useState(isMobile);
  const [rightDrawerOpen, setRightDrawerOpen] = useState(false);
  const detailPanel = detail?.panel ?? null;
  const [prevDetailPanel, setPrevDetailPanel] = useState<WorkspacePanelId | null>(detailPanel);
  const [lastDetailPanel, setLastDetailPanel] = useState<WorkspacePanelId | null>(detailPanel);
  const [prevStageView, setPrevStageView] = useState<WorkspacePanelId | null>(stageView);
  const leftToggleRef = useRef<HTMLButtonElement>(null);
  const focusLeftToggleOnCloseRef = useRef(false);
  const prevMobileRef = useRef(isMobile);

  if (isMobile !== prevMobile) {
    setPrevMobile(isMobile);
    setLeftDrawerOpen(isMobile ? false : readDesktopLeftDrawerPref());
  }

  if (detailPanel !== prevDetailPanel) {
    setPrevDetailPanel(detailPanel);
    if (detailPanel) {
      setLastDetailPanel(detailPanel);
      setRightDrawerOpen(false);
      if (isMobile) {
        setLeftDrawerOpen(false);
      }
    }
  }

  if (stageView !== prevStageView) {
    setPrevStageView(stageView);
    if (stageView && isMobile) {
      setLeftDrawerOpen(false);
    }
  }

  const isRightDrawerOpen = detail !== null || rightDrawerOpen;

  // The tab says where you are: the thread's own name when a thread is open, the
  // product at home, and a `(3) ` when signals are waiting. The name is what the
  // store already derived; nothing here invents one.
  useEffect(() => {
    const open = conversations.find((conversation) => conversation.id === conversationId);
    const base =
      messages.length > 0 ? threadTitle(open?.title) : homeTitle();
    const lensLabel = activePanel !== null ? findPanel(activePanel)?.label : null;
    if (lensLabel) {
      document.title = `${unreadPrefix(unreadSignalCount)}${lensLabel} · ${base}`;
    } else {
      document.title = `${unreadPrefix(unreadSignalCount)}${base}`;
    }
  }, [conversationId, conversations, messages.length, unreadSignalCount, activePanel]);

  useEffect(() => {
    if (isMobile || typeof window === "undefined") {
      return;
    }
    try {
      window.localStorage.setItem(LEFT_DRAWER_STORAGE_KEY, String(leftDrawerOpen));
    } catch {
      // Ignore storage quota / private-mode failures.
    }
  }, [leftDrawerOpen, isMobile]);

  useEffect(() => {
    if (isMobile !== prevMobileRef.current) {
      prevMobileRef.current = isMobile;
      focusLeftToggleOnCloseRef.current = false;
      return;
    }
    if (!leftDrawerOpen && !isMobile && focusLeftToggleOnCloseRef.current) {
      focusLeftToggleOnCloseRef.current = false;
      leftToggleRef.current?.focus();
    }
  }, [leftDrawerOpen, isMobile]);

  const closeRightDrawer = useCallback(() => {
    closeDetail();
    setRightDrawerOpen(false);
  }, [closeDetail]);

  const toggleLeftDrawer = useCallback(() => {
    const next = !leftDrawerOpen;
    if (next && isMobile) {
      closeRightDrawer();
    }
    const closingWithFocusInside =
      !next &&
      !isMobile &&
      typeof document !== "undefined" &&
      Boolean(
        document.getElementById("studio-left-drawer")?.contains(document.activeElement),
      );
    focusLeftToggleOnCloseRef.current = closingWithFocusInside;
    setLeftDrawerOpen(next);
  }, [leftDrawerOpen, isMobile, closeRightDrawer]);

  function closeLeftDrawerFromDrawer() {
    if (!isMobile) {
      focusLeftToggleOnCloseRef.current = true;
    }
    setLeftDrawerOpen(false);
  }

  const toggleRightDrawer = useCallback(() => {
    if (isRightDrawerOpen) {
      closeRightDrawer();
      return;
    }
    if (isMobile) {
      setLeftDrawerOpen(false);
    }
    if (lastDetailPanel) {
      openDetail(lastDetailPanel);
    } else {
      setRightDrawerOpen(true);
    }
  }, [isRightDrawerOpen, closeRightDrawer, isMobile, lastDetailPanel, openDetail]);

  const toggleFocusMode = useCallback(() => {
    const snapshot = focusSnapshotRef.current;
    if (snapshot) {
      focusSnapshotRef.current = null;
      setLeftDrawerOpen(snapshot.left);
      closeRightDrawer();
      if (snapshot.detail) {
        openDetail(snapshot.detail.panel, snapshot.detail.subject);
      } else if (snapshot.rightOpen) {
        setRightDrawerOpen(true);
      }
      return;
    }
    if (!leftDrawerOpen && !isRightDrawerOpen) {
      return;
    }
    focusSnapshotRef.current = {
      left: leftDrawerOpen,
      detail,
      rightOpen: rightDrawerOpen,
    };
    setLeftDrawerOpen(false);
    closeRightDrawer();
  }, [leftDrawerOpen, isRightDrawerOpen, detail, rightDrawerOpen, closeRightDrawer, openDetail]);

  function goHome() {
    // Home closes what is open; `newThread` starts the new one, so the brand
    // action calls both and this half stays the surface-closing half.
    closeRightDrawer();
    closeStageView();
    closeSetup();
    closeCustomize();
    navigateTo({ name: "home" }, true);
  }

  const newThread = useCallback((options?: { stop?: boolean }) => {
    startNewThread(options);
    closeRightDrawer();
    closeStageView();
    closeSetup();
    closeCustomize();
    navigateTo({ name: "home" }, true);
  }, [startNewThread, closeRightDrawer, closeStageView, closeSetup, closeCustomize, navigateTo]);

  // The bottom nav's Home is the drawer's Home: it leaves for a fresh thread.
  // While a reply streams the drawer owns the "stop it?" ask, so Home opens it.
  function homeFromNav() {
    if (streaming) {
      setLeftDrawerOpen(true);
      return;
    }
    goHome();
    newThread();
  }

  // One listener for the keys the whole room shares. The composer registers
  // how to take the caret (lib/composerFocus), so this is installed once for
  // the shell instead of once per composer.
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      const modifier = event.metaKey || event.ctrlKey;

      // ⌘/Ctrl+K opens the one palette from every view (#1181). A dialog
      // already on screen keeps the keyboard; the palette itself is a dialog,
      // so a second press while it is open is a no-op.
      if (modifier && !event.altKey && event.key.toLowerCase() === "k") {
        if (dialogOpen()) {
          return;
        }
        event.preventDefault();
        setPaletteOpen(true);
        return;
      }

      if (modifier && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "b") {
        if (!dialogOpen()) {
          event.preventDefault();
          toggleLeftDrawer();
        }
        return;
      }

      if (modifier && !event.altKey && !event.shiftKey && event.key === ".") {
        if (!dialogOpen()) {
          event.preventDefault();
          toggleRightDrawer();
        }
        return;
      }

      if (modifier && !event.altKey && !event.shiftKey && event.key === ",") {
        if (!dialogOpen()) {
          event.preventDefault();
          openPanel("settings");
        }
        return;
      }

      if (modifier && !event.altKey && event.shiftKey && event.key.toLowerCase() === "o") {
        if (!dialogOpen() && !streaming) {
          event.preventDefault();
          newThread();
        }
        return;
      }

      if (modifier && !event.altKey && !event.shiftKey && event.key === "/") {
        if (!dialogOpen() || showShortcuts) {
          event.preventDefault();
          setShowShortcuts((v) => !v);
        }
        return;
      }

      if (event.key === "?" && !modifier && !event.altKey) {
        if (!dialogOpen() && !isEditableTarget(event.target)) {
          event.preventDefault();
          setShowShortcuts(true);
        }
        return;
      }

      if (modifier && !event.altKey && event.shiftKey && (event.key === "\\" || event.code === "Backslash")) {
        if (!dialogOpen()) {
          event.preventDefault();
          toggleFocusMode();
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
        // The peek drawer sits over the lens, so it takes the first Escape:
        // closing it must not also close the lens behind it.
        if (peek) {
          setPeek(null);
          return;
        }
        if (detail || rightDrawerOpen) {
          closeRightDrawer();
          return;
        }
        if (stageView) {
          closeStageView();
          return;
        }
        // Nothing is open, so Escape does the one thing it can: it takes you
        // back to the place where you can type.
        focusComposer();
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [detail, rightDrawerOpen, closeRightDrawer, peek, setPeek, stageView, closeStageView, streaming, stopStreaming, showShortcuts, leftDrawerOpen, isRightDrawerOpen, newThread, openPanel, toggleFocusMode, toggleLeftDrawer, toggleRightDrawer]);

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
    let latestSize: { width: number; height: number } | null = null;

    const persist = (size: { width: number; height: number }) => {
      const clamped = clampWindowSize(size);
      if (clamped) {
        try {
          localStorage.setItem(WINDOW_SIZE_STORAGE_KEY, JSON.stringify(clamped));
        } catch { /* ignored: storage may be unavailable or quota-full */ }
      }
    };

    const save = () => {
      if (latestSize) {
        persist(latestSize);
        return;
      }
      win.innerSize().then(persist).catch(() => {});
    };

    const saver = createDebouncedWindowSizeSaver(save);

    (async () => {
      try {
        const raw = localStorage.getItem(WINDOW_SIZE_STORAGE_KEY);
        const size = parseStoredWindowSize(raw);
        if (size) {
          await win.setSize(new PhysicalSize(size.width, size.height));
        }
      } catch { /* ignored: malformed stored size or tauri unavailable */ }
      const un = await win.listen("tauri://resize", (event) => {
        const payload = event.payload as Partial<{ width: number; height: number }> | null;
        if (
          payload &&
          typeof payload.width === "number" &&
          typeof payload.height === "number"
        ) {
          latestSize = { width: payload.width, height: payload.height };
        }
        saver.schedule();
      });
      unlisten = un;
    })();

    const handleBeforeUnload = () => saver.flush();
    window.addEventListener("beforeunload", handleBeforeUnload);

    return () => {
      saver.cancel();
      unlisten?.();
      window.removeEventListener("beforeunload", handleBeforeUnload);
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
      <div className={`shell${isMobile ? " shell--mobile" : ""}`}>
        <LeftDrawer
          open={leftDrawerOpen}
          isMobile={isMobile}
          onClose={closeLeftDrawerFromDrawer}
          onHome={goHome}
          onOpen={toggleLeftDrawer}
          toggleRef={leftToggleRef}
          onNew={newThread}
          onThreadSwitch={() => setRightDrawerOpen(false)}
          onChangelog={() => setShowChangelog(true)}
          onShortcuts={() => setShowShortcuts(true)}
        />
        <div className="shell__center">
          <ShellBar
            leftDrawerOpen={leftDrawerOpen}
            rightDrawerOpen={isRightDrawerOpen}
            isMobile={isMobile}
            leftToggleRef={leftToggleRef}
            onToggleLeftDrawer={toggleLeftDrawer}
            onToggleRightDrawer={toggleRightDrawer}
            onOpenPalette={() => setPaletteOpen(true)}
          />
          <main id="studio-stage" className="stage" tabIndex={-1}>
            <div className="stage__split">
              <ResizablePanelGroup orientation="horizontal" className="stage__split-group">
                <ResizablePanel className="stage__thread" minSize="40%">
                  {customizeOpen ? (
                    <PanelBoundary key="customize" name="customize">
                      <Suspense fallback={null}>
                        <CustomizePage />
                      </Suspense>
                    </PanelBoundary>
                  ) : stageView ? (
                    <PanelBoundary key={stageView} name={stageView}>
                      <Suspense fallback={null}>
                        <WorkspaceStage panelId={stageView} />
                      </Suspense>
                    </PanelBoundary>
                  ) : (
                    <>
                      <BriefingBanner />
                      <ChatStage onClearWorkspace={closeRightDrawer} />
                    </>
                  )}
                </ResizablePanel>
                <WorkspacePanel
                  open={rightDrawerOpen}
                  onClose={() => setRightDrawerOpen(false)}
                  fallbackFocusRef={leftToggleRef}
                />
              </ResizablePanelGroup>
            </div>
          </main>
        </div>
        <MobileBottomNav
          isMobile={isMobile}
          homeActive={
            stageView === null &&
            messages.length === 0 &&
            !streaming &&
            !setupOpen &&
            !customizeOpen &&
            detail === null
          }
          recordsActive={stageView === "records"}
          focusActive={stageView === "landscape"}
          moreExpanded={leftDrawerOpen}
          onHome={homeFromNav}
          onRecords={() => openPanel("records")}
          onCapture={() => setCaptureOpen(true)}
          onFocus={() => openPanel("landscape")}
          onMore={toggleLeftDrawer}
        />
      </div>
      {/* The drawer belongs to a lens, so it renders only while one is open: a
          peek left over from a closed lens must not sit over the thread. */}
      {peek && activePanel && !isMobile ? (
        <PeekDrawer target={peek} onClose={() => setPeek(null)} />
      ) : null}
      <GlobalCommandPalette open={paletteOpen} onClose={() => setPaletteOpen(false)} />
      <ChangelogModal isOpen={showChangelog} onClose={() => setShowChangelog(false)} />
      <KeyboardShortcutsModal isOpen={showShortcuts} onClose={() => setShowShortcuts(false)} />
      <ConnectorSuggestionModal />
      <SearchBox />
      {captureOpen ? <CaptureSheet open onClose={() => setCaptureOpen(false)} /> : null}
    </div>
  );
}

export { StudioShell };

function StudioWithTours() {
  return (
    <GuidedTourProvider>
      <StudioShell />
      <FirstRunWizard />
    </GuidedTourProvider>
  );
}

export default function App() {
  // A shared link opens one artifact and nothing else. It must render without
  // the workspace boot — no canvas fetch, no rail, no composer, no sidecar
  // config — so it is decided before any provider mounts.
  const sharedToken =
    typeof window === "undefined" ? null : sharedTokenFromPath(window.location.pathname);
  // A snapshot rides in the fragment, so it renders from the link alone: no
  // token, no API call, and nothing the reader's browser asks a server for.
  const sharedSnapshot =
    typeof window === "undefined" ? null : sharedSnapshotFromLocation(window.location);

  if (sharedSnapshot) {
    return (
      <ErrorBoundary>
        <SharedArtifact snapshot={sharedSnapshot} />
      </ErrorBoundary>
    );
  }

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
                <StudioWithTours />
              </OnboardingProvider>
            </StudioRuntimeProvider>
          </BannerProvider>
        </StudioProvider>
      </UpdateProvider>
    </ErrorBoundary>
  );
}
