import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";

import { PRODUCT_NAME, versionLabel } from "../../lib/brand";
import { conversationToMarkdown, downloadMarkdown, exportFilename } from "../../lib/export";
import { isEndpointConfiguredForSettings, endpointReachability, isPrivateHost } from "../../lib/modelEndpoint";
import { formatRelativeTime, groupByDay } from "../../lib/relativeTime";
import { resolveTheme } from "../../lib/theme";
import { formatRetryCountdown } from "../../state/probeBreaker";
import { startComposerCommand } from "../../lib/composerFocus";
import { useMediaQuery } from "../../lib/useMediaQuery";
import { fetchChangelog } from "../../api/studioApi";
import { dialogOpen } from "../../lib/composerFocus";
import {
  CHANGELOG_READ_EVENT,
  readReleaseVersions,
  unreadReleases,
} from "../../lib/changelogRead";
import { useReducedMotion } from "../../lib/useReducedMotion";
import type { ChangelogRelease } from "../../types";
import { useStudio } from "../../state/StudioContext";
import { useUpdateSnapshot } from "../../updater";
import {
  BellIcon,
  ExportIcon,
  HistoryIcon,
  MoonIcon,
  PencilIcon,
  PlugIcon,
  PlusIcon,
  SearchIcon,
  SettingsIcon,
  SunIcon,
  TrashIcon,
} from "../icons";
import { OdiMascot } from "../OdiMascot";
import { CapabilityPopover } from "../capabilities/CapabilityPopover";
import { StatusDot } from "../status/StatusDot";

/**
 * The only persistent chrome: where you are, how to start again, whether the
 * studio can hear you, and the way out to settings. No navigation lives here —
 * the artifacts above the conversation carry that.
 */
export function StudioBar({
  onHome,
  onNew,
  onChangelog,
}: {
  onHome: () => void;
  onNew: (options?: { stop?: boolean }) => void;
  onChangelog: () => void;
}) {
  const {
    conversationId,
    conversations,
    deleteConversation,
    renameConversation,
    llmHealth,
    probeRetry,
    messages,
    openConversation,
    refreshConversations,
    sidecarReachable,
    streaming,
    unreadSignalCount,
    openPanel,
    activePanel,
    customizeOpen,
    setupOpen,
    openCustomize,
    pushToast,
    saveSettings,
    settings,
  } = useStudio();
  const update = useUpdateSnapshot();
  const theme = resolveTheme(settings.theme);
  const nextTheme = theme === "dark" ? "light" : "dark";
  const [historyOpen, setHistoryOpen] = useState(false);
  // Unread release notes: null until the fetch answers. A failed fetch leaves it
  // null and shows no dot, so a sidecar that is down is never mistaken for news.
  const [unreadReleasesCount, setUnreadReleasesCount] = useState<number | null>(null);
  // The row that has been asked to confirm its own deletion, and the row whose
  // delete is in flight. Both are ids, not indexes: the list re-reads after a
  // delete and an index would point at the wrong row.
  const [confirmingDeleteId, setConfirmingDeleteId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  // The row being renamed and its draft. An id, not an index: the list re-reads
  // after the rename and an index would point at the wrong row.
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  // Escape cancels and Enter commits, and either unmounts the input — which can
  // fire one last blur. Two refs settle the row exactly once: `abandoned` when
  // Escape threw the draft away, `settled` once a commit has been sent.
  const renameAbandonedRef = useRef(false);
  const renameSettledRef = useRef(false);
  const keepThreadRef = useRef<HTMLButtonElement>(null);
  const wide = useMediaQuery("(min-width: 720px)");
  const reduceMotion = useReducedMotion();
  const [askOpen, setAskOpen] = useState(false);
  const askRef = useRef<HTMLDivElement>(null);
  const keepWritingRef = useRef<HTMLButtonElement>(null);
  const historyRef = useRef<HTMLDivElement>(null);
  const activeHistoryRef = useRef<HTMLButtonElement>(null);
  // An empty transcript is only nothing to lose when nothing is on screen to
  // leave: the plus is the documented way out of the first-run setup, and a
  // disabled control there would strand the person in it.
  const nothingToLeave =
    messages.length === 0 && !streaming && !setupOpen && !customizeOpen && activePanel === null;

  // The dot means "there is something you have not read". It is fetched once on
  // mount and cleared when the modal says the releases were marked read; a failed
  // fetch leaves it null, and null draws nothing.
  useEffect(() => {
    let mounted = true;
    // A read that lands while the fetch is still in flight wins: the bar cannot
    // re-read storage that the acknowledgement may have failed to write.
    let acknowledged = false;
    const show = (releases: ChangelogRelease[] | null) => {
      if (mounted && !acknowledged) {
        setUnreadReleasesCount(
          releases ? unreadReleases(releases, readReleaseVersions()).length : null,
        );
      }
    };
    function onRead() {
      if (mounted) {
        acknowledged = true;
        setUnreadReleasesCount(0);
      }
    }
    fetchChangelog()
      .then((data) => show(data.releases))
      .catch(() => show(null));
    window.addEventListener(CHANGELOG_READ_EVENT, onRead);
    return () => {
      mounted = false;
      window.removeEventListener(CHANGELOG_READ_EVENT, onRead);
    };
  }, []);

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

  function startThread() {
    if (streaming) {
      setAskOpen((open) => !open);
      return;
    }
    onNew();
  }

  function goHome() {
    if (streaming) {
      setAskOpen((open) => !open);
      return;
    }
    onHome();
    onNew();
  }

  function onAskKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
    if (event.key !== "Escape" || !askOpen) {
      return;
    }
    // Stop the keystroke before the shell's global Escape hears it: closing the
    // ask is not the same as cancelling the reply still streaming behind it.
    event.stopPropagation();
    setAskOpen(false);
  }

  // The history list is read when it opens, not polled: a thread created by a
  // turn is added to the list by the turn itself.
  useEffect(() => {
    if (!historyOpen) {
      return;
    }
    function onPointerDown(event: MouseEvent) {
      if (historyRef.current && !historyRef.current.contains(event.target as Node)) {
        setHistoryOpen(false);
      }
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setHistoryOpen(false);
        setConfirmingDeleteId(null);
      }
    }
    window.addEventListener("mousedown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("mousedown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [historyOpen]);
  // The confirmation opens with focus on the choice that changes nothing, so an
  // accidental Enter keeps the thread. #696's rule: a destructive ask is never
  // answered by the key that opened it.
  useEffect(() => {
    if (confirmingDeleteId) {
      keepThreadRef.current?.focus();
    }
  }, [confirmingDeleteId]);
  // Opening the list lands on the thread already on screen: with forty in the
  // list the one being read can be well below the fold, and hunting for it is
  // work the app can do. Reduced motion gets the jump instead of the glide.
  useEffect(() => {
    if (!historyOpen) {
      return;
    }
    const active = activeHistoryRef.current;
    if (active && typeof active.scrollIntoView === "function") {
      active.scrollIntoView({ block: "nearest", behavior: reduceMotion ? "auto" : "smooth" });
    }
  }, [historyOpen, reduceMotion]);

  function toggleHistory() {
    setHistoryOpen((open) => {
      if (!open) {
        void refreshConversations();
      }
      return !open;
    });
  }

  function selectConversation(id: string) {
    setHistoryOpen(false);
    if (id !== conversationId) {
      void openConversation(id).catch(() =>
        pushToast("error", "I couldn't open that conversation."),
      );
    }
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
    await renameConversation(id, next);
  }

  function onRenameKeyDown(event: ReactKeyboardEvent<HTMLInputElement>, id: string, currentTitle: string) {
    if (event.key === "Enter") {
      event.preventDefault();
      void commitRename(id, currentTitle);
    } else if (event.key === "Escape") {
      // Escape cancels the edit, not the whole menu: the keystroke must not
      // reach the window listener that closes the history list.
      event.preventDefault();
      event.stopPropagation();
      cancelRename();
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
    const removed = await deleteConversation(id);
    setDeletingId(null);
    setConfirmingDeleteId(null);
    if (removed && id === conversationId) {
      setHistoryOpen(false);
    }
  }

  const exportConversation = useCallback(() => {
    const exportedAt = new Date();
    downloadMarkdown(conversationToMarkdown(messages, exportedAt), exportFilename(exportedAt));
    pushToast("success", "Conversation exported as Markdown.");
  }, [messages, pushToast]);

  // One action is a button, not a menu (#695 D20): Export is the icon beside
  // Settings, and ⌘⇧E / Ctrl+Shift+E is the same action. With nothing to export
  // the shortcut is inert, and a dialog owns its own keys.
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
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
  const status =
    retryCountdown !== null
      ? retryCountdown
      : llmHealth.healthy === true
        ? "Live"
        : llmHealth.healthy === false
          ? "Local mode"
          : endpointConfigured || sidecarReachable === true
            ? "Connecting"
            : "Local";
  const statusDetail = deviceOnly
    ? "local endpoint, not reachable from this page"
    : status === "Local" ? "Answering from your device. No model connected." : llmHealth.message;
  const updateReady = update.phase === "ready";
  const versionText = updateReady
    ? "Update ready"
    : update.currentVersion
      ? `v${update.currentVersion}`
      : null;

  return (
    <header className="bar">
      <div className="bar__left">
        <button
          type="button"
          className="brand brand--home"
          onClick={goHome}
          aria-label={`${PRODUCT_NAME}, go to home`}
          aria-haspopup={streaming ? "dialog" : undefined}
          aria-expanded={streaming ? askOpen : undefined}
          title="Home"
        >
          <span className="brand__mark" aria-hidden="true">
            <OdiMascot size={32} />
          </span>
          <span className="brand__wordmark">{PRODUCT_NAME}</span>
        </button>
      </div>

      <div className="bar__right">
        <button
          type="button"
          className="studio-pill pill-customize"
          onClick={() => openCustomize()}
          aria-label="Customize connectors"
          title="Customize connectors"
        >
          <PlugIcon size={15} />
          Customize
        </button>

        <button
          type="button"
          className="studio-pill pill-changelog"
          onClick={onChangelog}
          aria-label={
            unreadReleasesCount
              ? "Open What's New changelog, new release notes"
              : "Open What's New changelog"
          }
        >
          ✨ What's New
          {unreadReleasesCount ? (
            <>
              <span className="changelog-dot" aria-hidden="true" />
              <span className="sr-only">new release notes</span>
            </>
          ) : null}
        </button>

        <div className="bar__new-wrap" ref={askRef} onKeyDown={onAskKeyDown}>
          <button
            type="button"
            className="bar__new"
            onClick={startThread}
            disabled={nothingToLeave}
            aria-label="Start a new thread"
            aria-describedby={nothingToLeave ? "bar-new-reason" : undefined}
            aria-haspopup={streaming ? "dialog" : undefined}
            aria-expanded={streaming ? askOpen : undefined}
            title="New thread. Your jobs, outcomes, and evidence stay."
          >
            <PlusIcon size={17} />
            {wide && <span>New thread</span>}
          </button>

          {nothingToLeave && (
            <span id="bar-new-reason" className="sr-only">
              This thread is already new.
            </span>
          )}

          {askOpen && (
            <div className="bar__new-ask" role="dialog" aria-label="Stop the reply and start a new thread?">
              <p>A reply is still coming. Stop it and start a new thread?</p>
              <button
                type="button"
                ref={keepWritingRef}
                className="bar__new-choice"
                onClick={() => setAskOpen(false)}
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
                }}
              >
                Stop and start
              </button>
            </div>
          )}
        </div>
        <button
          type="button"
          className="icon-button bar__palette"
          aria-label="Open command palette"
          title="Commands (⌘K)"
          onClick={startComposerCommand}
        >
          <SearchIcon size={17} />
        </button>
        <div className="bar__menu" ref={historyRef}>
          <button
            type="button"
            className="icon-button"
            aria-label="Conversation history"
            title="Conversation history"
            aria-haspopup="menu"
            aria-expanded={historyOpen}
            onClick={toggleHistory}
          >
            <HistoryIcon size={17} />
          </button>
          {historyOpen && (
            <div
              className="bar__menu-list bar__history"
              role="menu"
              aria-label="Recent conversations"
            >
              {conversations.length === 0 ? (
                <p className="bar__history-empty">No conversations yet.</p>
              ) : (
                groupByDay(conversations, (conversation) => conversation.updated_at).map((group) => (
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
                          ) : (
                            <button
                              ref={current ? activeHistoryRef : undefined}
                              type="button"
                              role="menuitem"
                              className="bar__menu-item bar__history-item"
                              aria-current={current ? "true" : undefined}
                              onClick={() => selectConversation(conversation.id)}
                            >
                              <span className="bar__history-title">{label}</span>
                              {/* A thread with no turns has nothing to count, so
                                  it says nothing rather than "0 turns". */}
                              {conversation.turn_count > 0 ? (
                                <span className="bar__history-meta">
                                  {formatRelativeTime(conversation.updated_at)} ·{" "}
                                  {conversation.turn_count}{" "}
                                  {conversation.turn_count === 1 ? "turn" : "turns"}
                                </span>
                              ) : null}
                            </button>
                          )}
                          {!renaming && !confirming ? (
                            <button
                              type="button"
                              className="bar__history-rename-open"
                              aria-label={`Rename ${label}`}
                              title={`Rename ${label}`}
                              onClick={() => beginRename(conversation.id, conversation.title)}
                            >
                              <PencilIcon size={14} />
                            </button>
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
                          ) : renaming ? null : (
                            <button
                              type="button"
                              className="bar__history-delete"
                              aria-label={`Delete ${label}`}
                              title={`Delete ${label}`}
                              onClick={() => beginDelete(conversation.id)}
                            >
                              <TrashIcon size={14} />
                            </button>
                          )}
                        </div>
                      );
                    })}
                  </div>
                ))
              )}
            </div>
          )}
        </div>


        <button
          type="button"
          className="icon-button"
          aria-label={`Switch to ${nextTheme} theme`}
          title={`Switch to ${nextTheme} theme`}
          onClick={() => saveSettings({ ...settings, theme: nextTheme })}
        >
          {theme === "dark" ? <SunIcon size={17} /> : <MoonIcon size={17} />}
        </button>

        <button
          type="button"
          className="icon-button bar__bell"
          aria-label={
            unreadSignalCount > 0
              ? `What changed: ${unreadSignalCount} unread`
              : "What changed: no unread signals"
          }
          title="What changed"
          onClick={() => openPanel("catchup")}
        >
          <BellIcon size={17} />
          {unreadSignalCount > 0 && <span className="bell-badge">{unreadSignalCount}</span>}
        </button>

        <CapabilityPopover />

        <button
          type="button"
          className="bar__health"
          onClick={() => openPanel("settings")}
          aria-label={`Model status: ${status}. ${statusDetail}`}
          title={statusDetail}
        >
          <StatusDot
            tone={
              retryCountdown !== null || status === "Local mode"
                ? "warn"
                : status === "Connecting"
                  ? "unknown"
                  : "ok"
            }
          />
          {status}
        </button>

        {versionText && (
          <button
            type="button"
            className={`bar__version${updateReady ? " is-accent" : ""}`}
            onClick={() => openPanel("settings")}
            title={
              update.currentVersion
                ? `${versionLabel(update.currentVersion)}, open software update settings`
                : "Open software update settings"
            }
          >
            {versionText}
          </button>
        )}

        <button
          type="button"
          className="icon-button"
          aria-label="Open settings"
          title="Settings"
          onClick={() => openPanel("settings")}
        >
          <SettingsIcon size={17} />
        </button>

        <button
          type="button"
          className="icon-button"
          aria-label="Export as Markdown"
          title="Export as Markdown (⌘⇧E / Ctrl+Shift+E)"
          onClick={exportConversation}
          disabled={messages.length === 0}
        >
          <ExportIcon size={17} />
        </button>
      </div>

      {/* The bell's label carries the current count; this announces changes. */}
      <p className="sr-only" role="status" aria-live="polite">
        {unreadSignalCount > 0
          ? `${unreadSignalCount} new ${unreadSignalCount === 1 ? "notification" : "notifications"}`
          : ""}
      </p>
    </header>
  );
}
