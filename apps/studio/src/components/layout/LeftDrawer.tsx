import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent as ReactKeyboardEvent,
  type RefObject,
} from "react";

import {
  ThreadListItemByIndexProvider,
  ThreadListItemMorePrimitive,
  ThreadListPrimitive,
  useAuiState,
} from "@assistant-ui/react";

import { DropdownMenu as DropdownMenuPrimitive } from "radix-ui";

import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import { ThreadListSidebarItem } from "../../vendor/components/assistant/threadlist-sidebar";
import { LOCAL_MODE_LABEL, versionLabel } from "../../lib/brand";
import { conversationToMarkdown, downloadMarkdown, exportFilename } from "../../lib/export";
import { isEndpointConfiguredForSettings, endpointReachability, isPrivateHost } from "../../lib/modelEndpoint";
import { formatRelativeTime, groupByDay } from "../../lib/relativeTime";
import { useSettings } from "../../state/settings/SettingsContext";
import { formatRetryCountdown } from "../../state/probeBreaker";
import { useReducedMotion } from "../../lib/useReducedMotion";
import { useStudio } from "../../state/StudioContext";
import {
  dialogOpen,
  hasComposer,
  startComposerCommand,
  subscribeComposer,
} from "../../lib/composerFocus";
import { useOptionalOnboarding } from "../../onboarding/context";
import { useGuidedTour } from "../../onboarding/guidedTour";
import { useUpdateSnapshot } from "../../updater";
import {
  BellIcon,
  CloseIcon,
  CompassIcon,
  FileIcon,
  MoonIcon,
  MoreIcon,
  PanelLeftIcon,
  PencilIcon,
  PlugIcon,
  PlusIcon,
  SearchIcon,
  SettingsIcon,
  SparkIcon,
  SunIcon,
  TrashIcon,
} from "../icons";
import { OdiHomeButton } from "./OdiHomeButton";
import { ProfileMenu } from "../profile/ProfileMenu";
import { StatusDot } from "../status/StatusDot";
import { WorkbenchRail } from "../workspace/WorkbenchRail";
import { shortcutHint } from "../../lib/shortcuts";

export interface LeftDrawerProps {
  open: boolean;
  isMobile: boolean;
  onClose: () => void;
  onHome: () => void;
  onNew: (options?: { stop?: boolean }) => void;
  onThreadSwitch?: () => void;
  onChangelog: () => void;
  onShortcuts?: () => void;
  /** Expands the collapsed desktop rail. */
  onOpen?: () => void;
  /** The rail's expand toggle; the shell returns focus here after collapsing. */
  toggleRef?: RefObject<HTMLButtonElement | null>;
}

const DEFAULT_PROBE_RETRY = { state: "closed" as const, retryInMs: 0 };

/**
 * Collapsible primary navigation drawer.
 *
 * Houses brand/home, New thread (with streaming confirmation), workspace
 * views derived from canvas state, persistent Studio actions (including the
 * empty state), conversation history (rename, delete, switch via assistant-ui
 * ThreadListPrimitive), model health, version/update status, and theme toggle.
 */
export function LeftDrawer({
  open,
  isMobile,
  onClose,
  onHome,
  onNew,
  onThreadSwitch,
  onChangelog,
  onShortcuts,
  onOpen,
  toggleRef,
}: LeftDrawerProps) {
  const {
    conversationId,
    conversations = [],
    deleteConversation,
    renameConversation,
    llmHealth,
    probeRetry = DEFAULT_PROBE_RETRY,
    messages,
    refreshConversations,
    sidecarReachable,
    streaming,
    unreadSignalCount,
    openPanel,
    activePanel,
    detail = null,
    closeStageView,
    customizeOpen,
    setupOpen,
    brief,
    openSetup,
    closeSetup,
    openCustomize,
    closeCustomize,
    pushToast,
    saveSettings,
    settings,
  } = useStudio();
  const onboarding = useOptionalOnboarding();
  const hasActiveComposer = useSyncExternalStore(
    subscribeComposer,
    hasComposer,
    () => false,
  );
  const wizardEnabled = onboarding?.enabled ?? false;
  const openTour = onboarding?.openTour ?? (() => {});
  const { enabled: guidedTourEnabled, startGuidedTour } = useGuidedTour();
  const update = useUpdateSnapshot();
  const { theme } = useSettings();
  const nextTheme = theme === "dark" ? "light" : "dark";
  // The row that has been asked to confirm its own deletion, and the row whose
  // delete is in flight. Both are ids, not indexes: the list re-reads after a
  // delete and an index would point at the wrong row.
  const [confirmingDeleteId, setConfirmingDeleteId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  // The row being renamed and its draft. An id, not an index: the list re-reads
  // after the rename and an index would point at the wrong row.
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  const [threadFilter, setThreadFilter] = useState("");
  // Escape cancels and Enter commits, and either unmounts the input — which can
  // fire one last blur. Two refs settle the row exactly once: `abandoned` when
  // Escape threw the draft away, `settled` once a commit has been sent.
  const renameAbandonedRef = useRef(false);
  const renameSettledRef = useRef(false);
  const keepThreadRef = useRef<HTMLButtonElement>(null);
  const reduceMotion = useReducedMotion();
  const [askOpen, setAskOpen] = useState(false);
  const askRef = useRef<HTMLDivElement>(null);
  const homeRef = useRef<HTMLButtonElement>(null);
  const keepWritingRef = useRef<HTMLButtonElement>(null);
  const activeHistoryRef = useRef<HTMLButtonElement>(null);
  const newThreadRef = useRef<HTMLButtonElement>(null);
  const wasOpenRef = useRef(open);
  const hasScrolledForOpenRef = useRef(false);
  const suppressReturnFocusRef = useRef(false);
  const studioMenuTriggerRef = useRef<HTMLButtonElement>(null);

  const [prevScope, setPrevScope] = useState({ open, streaming });
  if (prevScope.open !== open || prevScope.streaming !== streaming) {
    setPrevScope({ open, streaming });
    if ((prevScope.open !== open || !streaming) && askOpen) {
      setAskOpen(false);
    }
    if (!open && prevScope.open) {
      setConfirmingDeleteId(null);
      setDeletingId(null);
      setRenamingId(null);
      setRenameDraft("");
      setThreadFilter("");
    }
  }

  const runtimeThreadIds = useAuiState((state) => state.threads.threadIds);
  const runtimeIndexById = useMemo(
    () => new Map(runtimeThreadIds.map((id, index) => [id, index])),
    [runtimeThreadIds],
  );

  const filteredConversations = useMemo(() => {
    if (!threadFilter.trim()) {
      return conversations;
    }
    const query = threadFilter.trim().toLowerCase();
    return conversations.filter((c) =>
      (c.title.trim() || "New conversation").toLowerCase().includes(query),
    );
  }, [conversations, threadFilter]);

  // An empty transcript is only nothing to lose when nothing is on screen to
  // leave: the plus is the documented way out of the first-run setup, and a
  // disabled control there would strand the person in it.
  const nothingToLeave =
    messages.length === 0 &&
    !streaming &&
    !setupOpen &&
    !customizeOpen &&
    activePanel === null &&
    detail === null;

  const isOnHome = nothingToLeave;

  // Refresh conversations when opening the drawer after it was closed.
  useEffect(() => {
    if (open && !wasOpenRef.current) {
      suppressReturnFocusRef.current = false;
      void refreshConversations?.();
    }
    wasOpenRef.current = open;
  }, [open, refreshConversations]);

  useEffect(() => {
    if (!askOpen) {
      return;
    }
    // The ask is an interruption, not a mode: focus lands on the choice that
    // changes nothing, so an accidental Enter keeps the reply.
    keepWritingRef.current?.focus();
    function onPointerDown(event: MouseEvent) {
      if (askRef.current && !askRef.current.contains(event.target as Node)) {
        setAskOpen(false);
      }
    }
    window.addEventListener("mousedown", onPointerDown);
    return () => {
      window.removeEventListener("mousedown", onPointerDown);
    };
  }, [askOpen]);

  // The confirmation opens with focus on the choice that changes nothing, so an
  // accidental Enter keeps the thread. #696's rule: a destructive ask is never
  // answered by the key that opened it.
  useEffect(() => {
    if (confirmingDeleteId) {
      keepThreadRef.current?.focus();
    }
  }, [confirmingDeleteId]);

  // Landing on the active thread once per drawer opening: wait until the active
  // row is mounted (including after async refreshConversations), then scroll once.
  useEffect(() => {
    if (!open) {
      hasScrolledForOpenRef.current = false;
      return;
    }
    if (hasScrolledForOpenRef.current) {
      return;
    }
    const active = activeHistoryRef.current;
    if (active) {
      hasScrolledForOpenRef.current = true;
      if (typeof active.scrollIntoView === "function") {
        active.scrollIntoView({ block: "nearest", behavior: reduceMotion ? "auto" : "smooth" });
      }
    }
  }, [open, conversations, conversationId, runtimeIndexById, reduceMotion]);

  function goHome() {
    if (streaming) {
      setAskOpen((openState) => !openState);
      return;
    }
    onHome();
    onNew();
    onThreadSwitch?.();
    if (isMobile) {
      onClose();
    }
  }

  function onAskKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
    if (event.key !== "Escape" || !askOpen) {
      return;
    }
    // Stop the keystroke before the shell's global Escape hears it: closing the
    // ask is not the same as cancelling the reply still streaming behind it.
    event.stopPropagation();
    setAskOpen(false);
    (open ? newThreadRef : homeRef).current?.focus();
  }

  function beginDelete(id: string) {
    setConfirmingDeleteId(id);
    setDeletingId(null);
  }

  function beginRename(id: string, currentTitle: string) {
    setRenamingId(id);
    setRenameDraft(currentTitle);
    renameAbandonedRef.current = false;
    renameSettledRef.current = false;
  }

  function cancelRename() {
    // Tell the input's blur, which fires as focus leaves, not to commit.
    renameAbandonedRef.current = true;
    setRenamingId(null);
    setRenameDraft("");
  }

  async function commitRename(id: string, currentTitle: string) {
    if (renameAbandonedRef.current || renameSettledRef.current) {
      return;
    }
    renameSettledRef.current = true;
    const next = renameDraft.trim().slice(0, 200);
    setRenamingId(null);
    setRenameDraft("");
    // An empty name, or a name unchanged, is not a rename: leaving it as it was
    // is quieter than a write that changes nothing and bumps the thread's time.
    if (!next || next === currentTitle.trim()) {
      return;
    }
    await renameConversation?.(id, next);
  }

  function onRenameKeyDown(event: ReactKeyboardEvent<HTMLInputElement>, id: string, currentTitle: string) {
    if (event.key === "Enter") {
      event.preventDefault();
      void commitRename(id, currentTitle);
    } else if (event.key === "Escape") {
      // Escape cancels the edit without closing navigation on mobile.
      event.preventDefault();
      event.stopPropagation();
      cancelRename();
    }
  }

  function runNavAction(action: () => void) {
    if (isMobile) {
      suppressReturnFocusRef.current = true;
    }
    action();
    if (isMobile) {
      onClose();
    }
  }

  function cancelDelete() {
    setConfirmingDeleteId(null);
    setDeletingId(null);
  }

  async function confirmDelete(id: string) {
    // A second click while the first delete is in flight must not send another:
    // the row is already going, and two deletes would name two threads.
    if (deletingId) {
      return;
    }
    setDeletingId(id);
    await deleteConversation(id);
    setDeletingId(null);
    setConfirmingDeleteId(null);
  }

  const exportConversation = useCallback(() => {
    const exportedAt = new Date();
    const filename = exportFilename(exportedAt);
    downloadMarkdown(conversationToMarkdown(messages, exportedAt), filename);
    // The confirmation names the file that was written, so the toast and the
    // download folder agree without the person opening the folder to check.
    pushToast("success", `Exported ${filename}`);
    if (isMobile) {
      onClose();
    }
  }, [messages, pushToast, isMobile, onClose]);

  // One action is a button, not a menu (#695 D20): Export is the icon beside
  // Settings, and ⌘⇧E / Ctrl+Shift+E is the same action. With nothing to export
  // the shortcut is inert, and a dialog owns its own keys.
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      // A held key repeats; one press is one export, not a download per repeat.
      if (event.repeat) {
        return;
      }
      const modifier = event.metaKey || event.ctrlKey;
      if (!modifier || !event.shiftKey || event.altKey) {
        return;
      }
      if (event.key.toLowerCase() !== "e") {
        return;
      }
      if (messages.length === 0 || dialogOpen()) {
        return;
      }
      event.preventDefault();
      exportConversation();
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [exportConversation, messages.length]);

  // A measured answer outranks an inference from the settings. The shipped desktop
  // default points at the sidecar's own proxy — a loopback address the browser cannot
  // talk model-to — so guessing from the endpoint alone would read "no model connected"
  // forever on a machine where the model is in fact answering. "Connecting" is for a
  // connection somebody is trying to make and has not yet heard back from.
  const endpointConfigured = isEndpointConfiguredForSettings({
    base_url: settings.base_url,
    api_key: settings.api_key,
    model_name: settings.model_name,
  });
  const originClass = isPrivateHost(window.location.hostname) ? "device" : "hosted";
  const reachability = endpointConfigured
    ? endpointReachability(
        {
          base_url: settings.base_url,
          api_key: settings.api_key,
          model: settings.model_name,
        },
        { originClass },
      )
    : "reachable";
  const deviceOnly = reachability === "device-only";
  // While the breaker is open nothing is being probed, so a spinner would be a
  // lie: say when the next try is, not that one is happening (#536).
  const retryCountdown =
    probeRetry.state === "open" ? formatRetryCountdown(probeRetry.retryInMs) : null;
  // One phrase for "no model connected, answering from this device" (#698 D35).
  // Both the measured and the not-yet-measured case read LOCAL_MODE_LABEL, so
  // the bar never invents a synonym for what the banner and hint already say.
  const status =
    retryCountdown !== null
      ? retryCountdown
      : llmHealth.healthy === true
        ? "Live"
        : llmHealth.healthy === false
          ? LOCAL_MODE_LABEL
          : endpointConfigured || sidecarReachable === true
            ? "Connecting"
            : LOCAL_MODE_LABEL;
  const statusDetail = deviceOnly
    ? "local endpoint, not reachable from this page"
    : llmHealth.healthy === false
      ? llmHealth.message
      : status === LOCAL_MODE_LABEL
        ? "Answering from your device. No model connected."
        : llmHealth.message;
  const updateReady = update.phase === "ready";
  const versionText = updateReady
    ? "Update ready"
    : update.currentVersion
      ? `v${update.currentVersion}`
      : null;

  const askDialog = askOpen ? (
    <div className="bar__new-ask" role="dialog" aria-label="Stop the reply and start a new thread?">
      <p>A reply is still coming. Stop it and start a new thread?</p>
      <button
        type="button"
        ref={keepWritingRef}
        className="bar__new-choice"
        onClick={() => {
          setAskOpen(false);
          (open ? newThreadRef : homeRef).current?.focus();
        }}
      >
        Keep writing
      </button>
      <button
        type="button"
        className="bar__new-choice bar__new-choice--stop"
        onClick={() => {
          setAskOpen(false);
          onNew({ stop: true });
          onHome();
          onThreadSwitch?.();
          if (isMobile) {
            onClose();
          }
        }}
      >
        Stop and start
      </button>
    </div>
  ) : null;

  const homeButton = (
    <OdiHomeButton
      onClick={goHome}
      isOnHome={isOnHome}
      ariaHasPopup={streaming ? "dialog" : undefined}
      ariaExpanded={streaming ? askOpen : undefined}
      inputRef={homeRef}
    />
  );

  const drawerContent = (
    <>
      <div className="drawer__head">
        {homeButton}

        <button
          type="button"
          className="icon-button"
          aria-label="Hide navigation"
          title={`Hide navigation (${shortcutHint("toggle-left")})`}
          onClick={onClose}
        >
          <PanelLeftIcon size={17} />
        </button>
      </div>

      <div className="drawer__primary">
        <div className="bar__new-wrap drawer__new-wrap" ref={askRef} onKeyDown={onAskKeyDown}>
          <ThreadListPrimitive.New
            ref={newThreadRef}
            type="button"
            className="bar__new drawer__new"
            disabled={nothingToLeave}
            aria-label="Start a new thread"
            aria-describedby={nothingToLeave ? "bar-new-reason" : undefined}
            aria-haspopup={streaming ? "dialog" : undefined}
            aria-expanded={streaming ? askOpen : undefined}
            title={`New thread (${shortcutHint("new-thread")}). Your jobs, outcomes, and evidence stay.`}
            onClick={(event) => {
              if (streaming) {
                event.preventDefault();
                setAskOpen((current) => !current);
                return;
              }
              onThreadSwitch?.();
              if (isMobile) {
                onClose();
              }
            }}
          >
            <PlusIcon size={17} />
            <span>New thread</span>
          </ThreadListPrimitive.New>

          {nothingToLeave && (
            <span id="bar-new-reason" className="sr-only">
              This thread is already new.
            </span>
          )}

          {askDialog}
        </div>

        <button
          type="button"
          className="drawer__item"
          aria-label={
            unreadSignalCount > 0
              ? `What changed: ${unreadSignalCount} unread`
              : "What changed: no unread signals"
          }
          aria-current={activePanel === "catchup" ? "page" : undefined}
          title="What changed"
          onClick={() => runNavAction(() => openPanel("catchup"))}
        >
          <BellIcon size={16} />
          <span className="drawer__item-label">What changed</span>{" "}
          {unreadSignalCount > 0 && (
            <span className="bell-badge drawer__badge"> {unreadSignalCount}</span>
          )}
        </button>

        <button
          type="button"
          className="drawer__item"
          aria-current={setupOpen ? "page" : undefined}
          title="Tell me who you are and what you're working on"
          onClick={() => runNavAction(() => openSetup())}
        >
          <PencilIcon size={16} />
          <span className="drawer__item-label">
            {brief ? "Edit context" : "Start with you and your team"}
          </span>
        </button>

        <button
          type="button"
          className="drawer__item"
          title="Browse problem spaces"
          onClick={() => runNavAction(() => openSetup())}
        >
          <CompassIcon size={16} />
          <span className="drawer__item-label">Browse problem spaces</span>
        </button>

        <button
          type="button"
          className="drawer__item"
          disabled={!hasActiveComposer}
          aria-keyshortcuts="/"
          title="Open the command palette"
          onClick={() => {
            if (isMobile) {
              suppressReturnFocusRef.current = true;
            }
            if (startComposerCommand()) {
              if (isMobile) {
                onClose();
              }
            } else if (isMobile) {
              suppressReturnFocusRef.current = false;
            }
          }}
        >
          <SearchIcon size={16} />
          <span className="drawer__item-label">Commands</span>
        </button>
      </div>

      <div className="drawer__body">
        <WorkbenchRail
          variant="drawer"
          onSelect={isMobile ? () => runNavAction(() => {}) : undefined}
        />

        <section className="drawer__section drawer__history" aria-label="Conversations">
          <p className="drawer__heading">Conversations</p>
          {conversations.length > 0 ? (
            <div className="drawer__search">
              <SearchIcon size={13} />
              <input
                type="search"
                className="drawer__search-input"
                aria-label="Filter conversations"
                placeholder="Filter threads…"
                value={threadFilter}
                onChange={(event) => setThreadFilter(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Escape" && threadFilter) {
                    event.preventDefault();
                    event.stopPropagation();
                    setThreadFilter("");
                  }
                }}
              />
              {threadFilter ? (
                <button
                  type="button"
                  className="drawer__search-clear"
                  aria-label="Clear filter"
                  onClick={() => setThreadFilter("")}
                >
                  <CloseIcon size={12} />
                </button>
              ) : null}
            </div>
          ) : null}
          <div className="drawer__history-list">
            <ThreadListPrimitive.Root className="drawer__threads" aria-label="Recent conversations">
              {conversations.length === 0 ? (
                <p className="bar__history-empty">No conversations yet.</p>
              ) : filteredConversations.length === 0 ? (
                <p className="bar__history-empty">No matching conversations.</p>
              ) : (
                groupByDay(filteredConversations, (conversation) => conversation.updated_at).map((group) => (
                  // The group carries the day in its accessible name; the line
                  // above it is the same word made visible.
                  <div
                    key={group.section}
                    className="bar__history-group"
                    role="group"
                    aria-label={group.label}
                  >
                    <p className="bar__history-day">{group.label}</p>
                    {group.items.map((conversation) => {
                      const current = conversation.id === conversationId;
                      const label = conversation.title.trim() || "New conversation";
                      const confirming = confirmingDeleteId === conversation.id;
                      const renaming = renamingId === conversation.id;
                      const index = runtimeIndexById.get(conversation.id);
                      if (index === undefined && !renaming && !confirming) {
                        return null;
                      }
                      return (
                        <div className="bar__history-row" key={conversation.id}>
                          {renaming ? (
                            <input
                              type="text"
                              className="bar__history-rename"
                              aria-label={`Rename ${label}`}
                              maxLength={200}
                              value={renameDraft}
                              autoFocus
                              onChange={(event) => setRenameDraft(event.target.value)}
                              onKeyDown={(event) =>
                                onRenameKeyDown(event, conversation.id, conversation.title)
                              }
                              onBlur={() => void commitRename(conversation.id, conversation.title)}
                            />
                          ) : index !== undefined ? (
                            <ThreadListItemByIndexProvider index={index} archived={false}>
                              <ThreadListSidebarItem
                                title={label}
                                // A thread with no turns has nothing to count, so
                                // it says nothing rather than "0 turns".
                                meta={
                                  conversation.turn_count > 0 ? (
                                    <>
                                      <time dateTime={conversation.updated_at}>
                                        {formatRelativeTime(conversation.updated_at)}
                                      </time>
                                      {` · ${conversation.turn_count} ${
                                        conversation.turn_count === 1 ? "turn" : "turns"
                                      }`}
                                    </>
                                  ) : null
                                }
                                current={current}
                                triggerRef={current ? activeHistoryRef : undefined}
                                onSelect={() => {
                                  closeSetup?.();
                                  closeCustomize?.();
                                  closeStageView?.();
                                  onThreadSwitch?.();
                                  if (isMobile) {
                                    onClose();
                                  }
                                }}
                                actions={
                                  !renaming && !confirming ? (
                                    <>
                                      {/* One keyboard-navigable menu per row instead
                                          of two hand-built buttons; the rename
                                          editor and delete confirmation stay
                                          inline below. */}
                                      <ThreadListItemMorePrimitive.Root sharedFocusGroup>
                                        <ThreadListItemMorePrimitive.Trigger
                                          className="bar__history-rename-open"
                                          aria-label={`More actions for ${label}`}
                                          title={`More actions for ${label}`}
                                        >
                                          <MoreIcon size={14} />
                                        </ThreadListItemMorePrimitive.Trigger>
                                        <ThreadListItemMorePrimitive.Content
                                          className="drawer__popover"
                                          side="left"
                                          align="start"
                                          sideOffset={4}
                                        >
                                          <ThreadListItemMorePrimitive.Item
                                            className="drawer__popover-item"
                                            onSelect={() =>
                                              beginRename(conversation.id, conversation.title)
                                            }
                                          >
                                            <PencilIcon size={14} />
                                            <span className="drawer__popover-label">Rename</span>
                                          </ThreadListItemMorePrimitive.Item>
                                          <ThreadListItemMorePrimitive.Item
                                            className="drawer__popover-item"
                                            onSelect={() => beginDelete(conversation.id)}
                                          >
                                            <TrashIcon size={14} />
                                            <span className="drawer__popover-label">Delete</span>
                                          </ThreadListItemMorePrimitive.Item>
                                        </ThreadListItemMorePrimitive.Content>
                                      </ThreadListItemMorePrimitive.Root>
                                    </>
                                  ) : null
                                }
                              />
                            </ThreadListItemByIndexProvider>
                          ) : null}
                          {confirming ? (
                            <div
                              className="bar__history-confirm"
                              role="group"
                              aria-label={`Delete ${label}?`}
                            >
                              <p className="bar__history-confirm-text">
                                Delete &ldquo;{label}&rdquo;?{" "}
                                {conversation.turn_count > 0
                                  ? `Its ${conversation.turn_count} ${
                                      conversation.turn_count === 1 ? "turn goes" : "turns go"
                                    } with it.`
                                  : "This cannot be undone."}
                              </p>
                              <div className="bar__history-confirm-actions">
                                <button
                                  type="button"
                                  className="bar__history-confirm-keep"
                                  ref={keepThreadRef}
                                  onClick={cancelDelete}
                                >
                                  Keep it
                                </button>
                                <button
                                  type="button"
                                  className="bar__history-confirm-delete"
                                  disabled={deletingId === conversation.id}
                                  onClick={() => void confirmDelete(conversation.id)}
                                >
                                  Delete
                                </button>
                              </div>
                            </div>
                          ) : null}
                        </div>
                      );
                    })}
                  </div>
                ))
              )}
            </ThreadListPrimitive.Root>
          </div>
        </section>
      </div>

      <ProfileMenu onNavigate={isMobile ? onClose : undefined} />

      <footer className="drawer__foot">
        <button
          type="button"
          className="bar__health"
          onClick={() => runNavAction(() => openPanel("settings"))}
          aria-label={`Model status: ${status}. ${statusDetail}`}
          title={statusDetail}
        >
          <StatusDot
            tone={
              retryCountdown !== null || status === LOCAL_MODE_LABEL
                ? "warn"
                : status === "Connecting" || status === "Local"
                  ? "unknown"
                  : "ok"
            }
          />
          {status}
        </button>

        <div className="drawer__foot-actions">
          <button
            type="button"
            className={`icon-button drawer__foot-btn${activePanel === "settings" ? " is-active" : ""}`}
            aria-label="Open settings"
            aria-current={activePanel === "settings" ? "page" : undefined}
            title="Settings"
            onClick={() => runNavAction(() => openPanel("settings"))}
          >
            <SettingsIcon size={16} />
          </button>

          <DropdownMenuPrimitive.Root modal={false}>
            <DropdownMenuPrimitive.Trigger asChild>
              <button
                ref={studioMenuTriggerRef}
                type="button"
                className={`icon-button drawer__foot-btn${customizeOpen ? " is-active" : ""}`}
                aria-label={updateReady ? "Studio menu, update ready" : "Studio menu"}
                title={
                  updateReady
                    ? "Studio menu — update ready"
                    : update.currentVersion
                      ? `Studio menu (${versionLabel(update.currentVersion)})`
                      : "Studio menu"
                }
              >
                <MoreIcon size={16} />
                {updateReady && <span className="drawer__menu-dot" aria-hidden="true" />}
              </button>
            </DropdownMenuPrimitive.Trigger>
            <DropdownMenuPrimitive.Portal>
              <DropdownMenuPrimitive.Content
                className="drawer__popover"
                side="top"
                align="end"
                sideOffset={8}
              >
                <DropdownMenuPrimitive.Item
                  className="drawer__popover-item"
                  data-current={customizeOpen ? "true" : undefined}
                  onSelect={() => runNavAction(() => openCustomize())}
                >
                  <PlugIcon size={15} />
                  <span className="drawer__popover-label">Customize connectors</span>
                </DropdownMenuPrimitive.Item>

                <DropdownMenuPrimitive.Item
                  className="drawer__popover-item"
                  disabled={messages.length === 0}
                  onSelect={exportConversation}
                  aria-keyshortcuts="Control+Shift+E Meta+Shift+E"
                >
                  <FileIcon size={15} />
                  <span className="drawer__popover-label">Export → Markdown</span>
                  <span className="drawer__popover-kbd" aria-hidden="true">
                    {shortcutHint("export")}
                  </span>
                </DropdownMenuPrimitive.Item>

                <DropdownMenuPrimitive.Separator className="drawer__popover-sep" />

                {onShortcuts ? (
                  <DropdownMenuPrimitive.Item
                    className="drawer__popover-item"
                    onSelect={() => {
                      studioMenuTriggerRef.current?.focus();
                      runNavAction(onShortcuts);
                    }}
                  >
                    <SparkIcon size={15} />
                    <span className="drawer__popover-label">Keyboard shortcuts</span>
                    <span className="drawer__popover-kbd" aria-hidden="true">
                      {shortcutHint("shortcuts")}
                    </span>
                  </DropdownMenuPrimitive.Item>
                ) : null}

                {guidedTourEnabled && (
                  <DropdownMenuPrimitive.Item
                    className="drawer__popover-item"
                    onSelect={() => {
                      // Focus the trigger before the tour captures activeElement,
                      // because the menuitem unmounts as soon as the menu closes.
                      studioMenuTriggerRef.current?.focus();
                      runNavAction(startGuidedTour);
                    }}
                  >
                    <SparkIcon size={15} />
                    <span className="drawer__popover-label">Quick tour</span>
                  </DropdownMenuPrimitive.Item>
                )}

                {wizardEnabled && (
                  <DropdownMenuPrimitive.Item
                    className="drawer__popover-item"
                    onSelect={() => {
                      studioMenuTriggerRef.current?.focus();
                      runNavAction(openTour);
                    }}
                  >
                    <SparkIcon size={15} />
                    <span className="drawer__popover-label">Show me around</span>
                  </DropdownMenuPrimitive.Item>
                )}

                <DropdownMenuPrimitive.Item
                  className="drawer__popover-item"
                  onSelect={() => {
                    // Focus the trigger before the modal captures activeElement,
                    // because the menuitem unmounts as soon as the menu closes.
                    studioMenuTriggerRef.current?.focus();
                    runNavAction(onChangelog);
                  }}
                >
                  <SparkIcon size={15} />
                  <span className="drawer__popover-label">What&apos;s New</span>
                  {versionText && (
                    <span className={`drawer__popover-badge${updateReady ? " is-accent" : ""}`}>
                      {versionText}
                    </span>
                  )}
                </DropdownMenuPrimitive.Item>

                <DropdownMenuPrimitive.Item
                  className="drawer__popover-item"
                  onSelect={() => saveSettings({ ...settings, theme: nextTheme })}
                >
                  {theme === "dark" ? <SunIcon size={15} /> : <MoonIcon size={15} />}
                  <span className="drawer__popover-label">Switch to {nextTheme} theme</span>
                </DropdownMenuPrimitive.Item>
              </DropdownMenuPrimitive.Content>
            </DropdownMenuPrimitive.Portal>
          </DropdownMenuPrimitive.Root>
        </div>
      </footer>
    </>
  );

  if (isMobile) {
    return (
      <Sheet open={open} onOpenChange={(next) => !next && onClose()}>
        <SheetContent
          id="studio-left-drawer"
          className="drawer drawer--sheet z-[80] w-[min(300px,86vw)] max-w-[300px] sm:max-w-[300px] gap-0 bg-[var(--card)]"
          side="left"
          showCloseButton={false}
          aria-label="Studio navigation"
          onEscapeKeyDown={(event) => {
            if (askOpen) {
              event.preventDefault();
              setAskOpen(false);
              newThreadRef.current?.focus();
              return;
            }
            if (renamingId) {
              event.preventDefault();
              cancelRename();
              return;
            }
            if (confirmingDeleteId) {
              event.preventDefault();
              cancelDelete();
              return;
            }
            if (threadFilter) {
              event.preventDefault();
              setThreadFilter("");
            }
          }}
          onCloseAutoFocus={(event) => {
            if (
              suppressReturnFocusRef.current ||
              Boolean(document.querySelector('#studio-right-drawer, [role="dialog"]'))
            ) {
              suppressReturnFocusRef.current = false;
              event.preventDefault();
            }
          }}
        >
          <SheetTitle className="sr-only">Studio navigation</SheetTitle>
          {drawerContent}
        </SheetContent>
      </Sheet>
    );
  }

  if (!open) {
    // Collapsed desktop is a slim rail, not nothing: Home and the expand toggle
    // keep one place, so Home never moves when the drawer opens.
    return (
      <aside
        id="studio-left-drawer"
        className="drawer drawer--rail"
        role="complementary"
        aria-label="Studio navigation"
      >
        <div className="drawer__rail-item bar__new-wrap" ref={askRef} onKeyDown={onAskKeyDown}>
          {homeButton}
          {askDialog}
        </div>
        <button
          ref={toggleRef}
          type="button"
          className="icon-button"
          data-tour="nav-toggle"
          aria-label="Show navigation"
          aria-expanded={false}
          title="Show navigation"
          onClick={onOpen}
        >
          <PanelLeftIcon size={17} />
        </button>
      </aside>
    );
  }

  return (
    <aside
      id="studio-left-drawer"
      className="drawer"
      role="complementary"
      aria-label="Studio navigation"
    >
      {drawerContent}
    </aside>
  );
}
