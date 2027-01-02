/**
 * The thread composer.
 *
 * Bound to the assistant-ui composer runtime: attachments, send, and cancel are
 * the library's. The Studio's own additions — the slash palette, the connector
 * chips, and the model hint — sit on top of it and use the same markup as the
 * setup wizard's composer.
 */

import {
  AttachmentPrimitive,
  AuiIf,
  ComposerPrimitive,
  unstable_useTriggerPopoverAriaProps,
  useAui,
  useAuiEvent,
  useAuiState,
} from "@assistant-ui/react";
import { type ComponentPropsWithRef, useEffect, useId, useMemo, useRef, useState } from "react";

import {
  ATTACHMENT_ACCEPT,
  ATTACHMENT_READ_FAILURE,
  ATTACHMENT_STATE_LABEL,
  MAX_ATTACHMENT_CHARS,
  MAX_ATTACHMENTS,
  MAX_IMAGE_BYTES,
  attachmentRejection,
  attachmentState,
  type AttachmentState,
  formatFileSize,
  isImageLike,
  tooManyMessage,
} from "../../assistant/attachments";
import { dictationSupported } from "../../assistant/dictation";
import { recallAnnouncement, useComposerHistory } from "../../assistant/composerHistory";
import { isSlashCommand, type StudioCommand, STUDIO_COMMANDS } from "../../lib/commands";
import { buildPaletteItems } from "../../lib/palette";
import { addPaletteRecent, readPaletteRecents } from "../../lib/paletteRecents";
import { registerComposer } from "../../lib/composerFocus";
import { COMPACT_QUERY } from "../../lib/breakpoints";
import { buildJourneyState, suggestCompletion } from "../../lib/autocomplete";
import { useMediaQuery } from "../../lib/useMediaQuery";
import { useStudio } from "../../state/StudioContext";
import type { PaletteItem } from "../../lib/palette";
import { ArrowUpIcon, MicIcon, PaperclipIcon, StopIcon } from "../icons";
import {
  CommandPalette,
  ComposerHint,
  ConnectorChips,
  ContextChip,
  SuggestionPills,
  paletteOpenFor,
} from "./composerParts";
import { ComposerActions, ComposerBar } from "../../vendor/components/assistant/composer";
import { DraftRestoreBanner } from "./DraftRestoreBanner";
import { QueueLane } from "./QueueLane";
import { MentionPopover } from "./MentionPopover";
import { ModelPicker } from "./ModelPicker";
import { resolveComposerVisualState, selectComposerRuntimeState } from "./composerState";

const acceptedAttachmentTypes = ATTACHMENT_ACCEPT.split(",");
const acceptedTextExtensions = acceptedAttachmentTypes.filter((type) => type.startsWith("."));
const acceptedImageTypes = acceptedAttachmentTypes
  .filter((type) => type.startsWith("image/"))
  .map((type) => type.slice("image/".length).toUpperCase());
const ATTACHMENT_HELP = `Supported text files (${acceptedTextExtensions.join(", ")} and text/*), Word documents (.docx), PDFs (.pdf), and images (${acceptedImageTypes.join(", ")}). Images up to ${Math.floor(MAX_IMAGE_BYTES / (1024 * 1024))} MB; text files and PDFs up to ${MAX_ATTACHMENT_CHARS.toLocaleString("en-US")} characters, longer files are refused.`;

/** The local preview for an image before it is ever sent. */
function AttachmentThumb({ file }: { file?: File }) {
  const url = useMemo(() => {
    if (!file || !isImageLike(file.type) || typeof URL.createObjectURL !== "function") {
      return null;
    }
    return URL.createObjectURL(file);
  }, [file]);

  useEffect(() => {
    return () => {
      if (url) {
        URL.revokeObjectURL(url);
      }
    };
  }, [url]);

  if (!url) {
    return null;
  }
  return <img className="attachment-chip__thumb" src={url} alt="" />;
}

function AttachmentRow({ onRemove }: { onRemove?: () => void }) {
  const attachments = useAuiState((state) => state.composer.attachments);
  const aui = useAui();
  const statusRef = useRef<HTMLParagraphElement>(null);
  const previousStates = useRef(new Map<string, AttachmentState>());

  // A row's state word changes without focus moving, so a screen reader gets
  // the filename and result through this persistent polite region. Only a
  // transition out of Reading is announced, so a re-render does not repeat it.
  // The region's text is written directly so the announcement does not schedule
  // a React render of its own.
  useEffect(() => {
    const previous = previousStates.current;
    const next = new Map<string, AttachmentState>();
    const messages: string[] = [];
    for (const attachment of attachments) {
      const state = attachmentState(attachment.status);
      next.set(attachment.id, state);
      if (previous.get(attachment.id) !== "reading" || state === "reading") {
        continue;
      }
      const name = attachment.name || "File";
      if (state === "ready") {
        messages.push(`${name}: ${ATTACHMENT_STATE_LABEL.ready}`);
      } else if (state === "failed") {
        const reason =
          attachment.status.type === "incomplete" && attachment.status.message
            ? attachment.status.message
            : ATTACHMENT_READ_FAILURE;
        messages.push(`${name}: ${reason}`);
      } else if (state === "refused") {
        messages.push(`${name}: ${ATTACHMENT_STATE_LABEL.refused}`);
      }
    }
    previousStates.current = next;
    if (messages.length > 0 && statusRef.current) {
      statusRef.current.textContent = messages.join(" ");
    }
  }, [attachments]);

  if (attachments.length === 0) {
    return null;
  }

  // Retrying one file re-runs the same extraction the adapter already owns, for
  // that file only: the record is dropped and the file re-added, which leaves
  // every other row untouched. It is the only way back for a file whose bytes
  // were not readable when it was first dropped.
  async function retry(id: string, file: File | undefined) {
    if (!file) {
      return;
    }
    await aui.composer.attachment({ id }).remove();
    await aui.composer.addAttachment(file);
  }

  return (
    <div className="composer__attachments" role="list" aria-label="Attachments">
      <p className="attachment-count" aria-live="polite">
        {attachments.length} of {MAX_ATTACHMENTS} files
      </p>
      {/* `Attachments` scopes each chip to its own attachment, so `Root`,
          `Name` and `Remove` read and act on the right one; the state word, the
          refusal reason and the size ride inside `Root` as children. */}
      <ComposerPrimitive.Attachments>
        {({ attachment }) => {
          const status = attachment.status;
          const state = attachmentState(status);
          const retryable = state === "failed" || state === "refused";
          const failureMessage =
            status.type === "incomplete" && status.message
              ? status.message
              : ATTACHMENT_READ_FAILURE;
          const size = formatFileSize(attachment.file?.size ?? 0);
          return (
            <AttachmentPrimitive.Root
              className={`attachment-chip${retryable ? " attachment-chip--failed" : ""}`}
              role="listitem"
            >
              {isImageLike(attachment.contentType ?? "") ? (
                <AttachmentPrimitive.unstable_Thumb>
                  <AttachmentThumb file={attachment.file} />
                </AttachmentPrimitive.unstable_Thumb>
              ) : null}
              <span className="attachment-chip__meta">
                <span className="attachment-chip__name">
                  <AttachmentPrimitive.Name />
                </span>
                {size ? <span className="attachment-chip__size">{size}</span> : null}
                {retryable ? (
                  <span className="attachment-chip__failure">{failureMessage}</span>
                ) : null}
              </span>
              {/* The state word says what this file is doing without relying on
                  colour, so a refused or failed row is legible to a screen
                  reader and to anyone who cannot see the border change. */}
              <span className="attachment-chip__state" data-state={state}>
                {ATTACHMENT_STATE_LABEL[state]}
              </span>
              {retryable ? (
                <button
                  type="button"
                  className="attachment-chip__retry"
                  onClick={() => void retry(attachment.id, attachment.file)}
                >
                  Retry
                </button>
              ) : null}
              <AttachmentPrimitive.Remove
                className="attachment-chip__remove"
                aria-label={`Remove ${attachment.name}`}
                onClick={() => onRemove?.()}
              >
                ✕
              </AttachmentPrimitive.Remove>
            </AttachmentPrimitive.Root>
          );
        }}
      </ComposerPrimitive.Attachments>
      <p
        ref={statusRef}
        className="sr-only"
        role="status"
        aria-live="polite"
        aria-atomic="true"
      />
    </div>
  );
}

function ComposerBody({
  onCommand,
  onSlashCommand,
  onFiles,
  placeholder,
  autoFocus = false,
  attachmentRefusal,
  onClearAttachmentRefusal,
}: {
  onCommand: (command: StudioCommand) => void;
  onSlashCommand?: (text: string) => boolean;
  onFiles: (files: File[]) => void;
  placeholder?: string;
  autoFocus?: boolean;
  attachmentRefusal: string | null;
  onClearAttachmentRefusal: () => void;
}) {
  const aui = useAui();
  const isCompact = useMediaQuery(COMPACT_QUERY);
  const { llmHealth, canvas, messages, activeTurnId } = useStudio();
  const triggerAria = unstable_useTriggerPopoverAriaProps();
  const mentionOpen = Boolean(triggerAria["aria-controls"]);
  const mentionHasMatch = Boolean(triggerAria["aria-activedescendant"]);
  const history = useComposerHistory();
  const [recall, setRecall] = useState("");
  // A page can mount more than one composer, so every id and description needs
  // to be unique per instance rather than a fixed string in the document.
  const attachmentHelpId = useId();
  const readBlockHelpId = useId();
  const inputId = useId();
  const paletteId = useId();
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const text = useAuiState((state) => state.composer.text);
  const running = useAuiState((state) => state.thread.isRunning);
  // A file whose bytes never became content has to be dealt with before the
  // turn goes out: sending anyway would hand the model a plausible name and
  // nothing behind it. A file still being read holds the turn back for the
  // same reason — the turn would carry the name and not the text.
  const readBlocked = useAuiState((state) =>
    state.composer.attachments.some((attachment) => {
      const fileState = attachmentState(attachment.status);
      return fileState === "reading" || fileState === "failed" || fileState === "refused";
    }),
  );
  const [highlight, setHighlight] = useState(0);
  // Remember which draft was dismissed, so typing again re-opens the palette
  // without an effect that writes state on every keystroke.
  const [dismissedFor, setDismissedFor] = useState<string | null>(null);
  const [ghostDismissedFor, setGhostDismissedFor] = useState<string | null>(null);
  // The draft the Commands shortcut replaced with `/`, so cancelling the palette
  // puts it back instead of eating what the person typed.
  const seededDraftRef = useRef<string | null>(null);

  const offline = llmHealth.healthy === false;
  const runtimeState = useAuiState((state) => selectComposerRuntimeState(state, activeTurnId));
  const visualState = resolveComposerVisualState(runtimeState, offline);
  const [recents, setRecents] = useState(() => readPaletteRecents());
  const paletteItems = useMemo(() => {
    if (!paletteOpenFor(text)) {
      return [];
    }
    const query = text.trim().replace(/^\//, "").toLowerCase();
    return buildPaletteItems(query, recents);
  }, [text, recents]);
  // Clearing the draft clears the dismissal, so retyping the same command
  // reopens the palette instead of staying closed for that exact text.
  const [prevText, setPrevText] = useState(text);
  if (text !== prevText) {
    setPrevText(text);
    if (text === "") {
      setDismissedFor(null);
      setGhostDismissedFor(null);
    }
  }
  const open = paletteOpenFor(text) && dismissedFor !== text;
  const activeIndex = Math.min(highlight, Math.max(paletteItems.length - 1, 0));
  const activeItem = paletteItems[activeIndex];
  const journey = useMemo(() => buildJourneyState(canvas), [canvas]);
  const suggestion =
    open || ghostDismissedFor === text ? null : suggestCompletion(text, journey);
  const inputEl =
    typeof document !== "undefined"
      ? (document.getElementById(inputId) as HTMLTextAreaElement | null)
      : null;
  const isWrapped =
    inputEl != null && inputEl.clientHeight > 0 && inputEl.scrollHeight > inputEl.clientHeight;
  const showGhost = Boolean(suggestion && text !== "" && !isWrapped);

  function choose(item: PaletteItem) {
    if (item.destination.kind === "panel") {
      addPaletteRecent(item.destination.panel);
      setRecents(readPaletteRecents());
    }
    seededDraftRef.current = null;
    aui.composer.setText("");
    setHighlight(0);
    setDismissedFor("");
    // Convert PaletteItem to StudioCommand for onCommand callback
    const command = STUDIO_COMMANDS.find((c) => c.id === item.id);
    if (command) {
      onCommand(command);
    } else {
      // Panel destination not in STUDIO_COMMANDS - construct minimal command
      const panelCommand = {
        id: item.id as StudioCommand["id"],
        name: `/${item.id}`,
        label: item.title,
        description: "Open panel",
        category: "Explore",
      } as StudioCommand;
      onCommand(panelCommand);
    }
  }

  // The runtime owns the textarea, so the shell's shortcuts reach it through
  // the id this composer already gives its input and label.
  useEffect(
    () =>
      registerComposer({
        focus: () => document.getElementById(inputId)?.focus(),
        startCommand: () => {
          // An unsent draft is remembered, not thrown away: `/` seeds the palette
          // and Escape restores the text (#1182).
          seededDraftRef.current = text === "" ? null : text;
          aui.composer.setText("/");
          setHighlight(0);
          setDismissedFor("");
          document.getElementById(inputId)?.focus();
        },
      }),
    [aui, inputId, text],
  );

  function onKeyDown(event: React.KeyboardEvent<HTMLTextAreaElement>) {
    // An input method owns the keyboard while it composes: choosing a Japanese,
    // Chinese, or Korean candidate must never run a command, move the palette,
    // recall history, or send. `keyCode === 229` covers WebKit shells that leave
    // `isComposing` unset on the keydown that commits the candidate.
    if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) {
      return;
    }

    if (mentionOpen && (mentionHasMatch || event.key === "Escape")) {
      return;
    }

    if (open) {
      if (event.nativeEvent.isComposing || event.keyCode === 229) {
        return;
      }
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        if (!paletteItems.length) {
          return;
        }
        const delta = event.key === "ArrowDown" ? 1 : -1;
        setHighlight((index) => (index + delta + paletteItems.length) % paletteItems.length);
        return;
      }
      if ((event.key === "Enter" || event.key === "Tab") && activeItem) {
        event.preventDefault();
        choose(activeItem);
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        const draft = seededDraftRef.current;
        if (draft !== null && text === "/") {
          seededDraftRef.current = null;
          aui.composer.setText(draft);
          return;
        }
        setDismissedFor(text);
        return;
      }
    }

    if (
      event.key === "Tab" &&
      !event.shiftKey &&
      !event.ctrlKey &&
      !event.metaKey &&
      !event.altKey &&
      suggestion
    ) {
      const target = event.currentTarget;
      const atEnd =
        text === "" ||
        (target.selectionStart === text.length && target.selectionEnd === text.length);
      if (atEnd) {
        event.preventDefault();
        aui.composer.setText(suggestion.fullText);
        setGhostDismissedFor(null);
        setRecall("Inserted suggestion");
        return;
      }
    }

    if (event.key === "Escape" && suggestion) {
      event.preventDefault();
      setGhostDismissedFor(text);
      return;
    }

    // A command typed straight through — palette closed or never opened — is
    // still a command, and must never be sent to the model as prose.
    if (
      event.key === "Enter" &&
      !event.shiftKey &&
      !event.nativeEvent.isComposing &&
      isSlashCommand(text) &&
      onSlashCommand
    ) {
      event.preventDefault();
      aui.composer.setText("");
      setDismissedFor("");
      onSlashCommand(text);
      return;
    }

    // Enter is a send, not a race (#410): while a turn runs the follow-up
    // joins the queue lane instead of interrupting the live answer.
    if (
      event.key === "Enter" &&
      !event.shiftKey &&
      !event.nativeEvent.isComposing &&
      text.trim() !== ""
    ) {
      event.preventDefault();
      if (!readBlocked) {
        aui.composer.send({ steer: false });
      }
      return;
    }

    // The palette owns the arrows while it is open; history must not fight it.
    if (open || event.defaultPrevented) {
      return;
    }

    const empty = text.trim() === "";
    history.onKeyDown(event);
    // The hook prevents the default only when it actually recalled a message.
    // Announcing here keeps it to one status change per recall, never per key.
    if (event.key === "ArrowUp" && empty && event.defaultPrevented) {
      setRecall(recallAnnouncement(aui.composer.getState().text));
    }
  }

  return (
    <>
      <p className="sr-only" role="status">
        {recall}
      </p>
      <CommandPalette
        id={paletteId}
        open={open}
        items={paletteItems}
        activeIndex={activeIndex}
        onHover={setHighlight}
        onChoose={choose}
        onClose={() => {
          setDismissedFor(text);
          (inputRef.current ?? document.getElementById(inputId))?.focus();
        }}
      />
      {text !== "" ? <MentionPopover /> : null}
      <ConnectorChips />
      <ContextChip />
      <DraftRestoreBanner />
      <QueueLane />
      <AttachmentRow onRemove={onClearAttachmentRefusal} />
      {attachmentRefusal && (
        <p className="attachment-refusal" role="status" aria-live="polite">
          {attachmentRefusal}
        </p>
      )}
      {/* The live transcript is recognition output, not a draft: it is marked
          as interim and the primitive replaces it with the final sentence. */}
      <AuiIf condition={(state) => state.composer.dictation != null}>
        <p className="composer__dictation">
          <span className="composer__dictation-label">Listening</span>
          <ComposerPrimitive.DictationTranscript />
        </p>
      </AuiIf>
      {/* The runtime renders this container only while a quote is set, so the
          strip cannot promise a quote that is not there. */}
      <ComposerPrimitive.Quote className="composer__quote">
        <ComposerPrimitive.QuoteText className="composer__quote-text" />
        <ComposerPrimitive.QuoteDismiss
          className="composer__quote-dismiss"
          aria-label="Remove quote"
        >
          ✕
        </ComposerPrimitive.QuoteDismiss>
      </ComposerPrimitive.Quote>
      <ComposerBar
        className="composer__shell"
        data-tour="composer"
        data-streaming={running ? "true" : undefined}
        data-state={visualState}
      >
        <label className="sr-only" htmlFor={inputId}>
          Message the studio
        </label>
        <div className="composer__input-wrap">
          {showGhost && suggestion ? (
            <div className="composer__ghost" aria-hidden="true">
              <span className="composer__ghost-prefix">{text}</span>
              <span className="composer__ghost-suffix">{suggestion.suffix}</span>
              <kbd className="composer__ghost-tab">Tab</kbd>
            </div>
          ) : null}
          <ComposerPrimitive.Input
            id={inputId}
            ref={inputRef}
            className="composer__input"
            rows={1}
            autoFocus={autoFocus}
            placeholder={
              placeholder ??
              (suggestion && text === ""
                ? suggestion.fullText
                : offline
                  ? "Model offline — type / for commands, or capture what you know…"
                  : "Ask anything, or paste notes from a customer…")
            }
            aria-autocomplete="list"
            aria-haspopup="listbox"
            aria-controls={open ? paletteId : undefined}
            // The library's trigger-popover ARIA is empty when closed and
            // names the popover listbox and active option when open.
            {...triggerAria}
            onKeyDown={onKeyDown}
            // This composer owns pasting: the library's built-in handler would
            // preventDefault whenever the clipboard carries a file, which is the
            // one case that must keep its text. Disabling it avoids a double
            // attach and leaves the decision below.
            addAttachmentOnPaste={false}
            onPaste={(event) => {
              // A screenshot on the clipboard is a file, not text: attach it
              // rather than letting the browser paste a placeholder name. But a
              // clipboard can carry both — a screenshot and the paragraph that
              // explains it — and swallowing the text is a silent loss. When text
              // is present, attach the files and leave the paste unprevented so
              // the browser inserts the text at the caret.
              const files = Array.from(event.clipboardData?.files ?? []);
              if (files.length === 0) {
                return;
              }
              const text = event.clipboardData?.getData?.("text/plain") ?? "";
              if (text !== "") {
                // Mixed payload: let the browser insert the text at the caret,
                // and attach the files alongside it.
                onFiles(files);
                return;
              }
              event.preventDefault();
              onFiles(files);
            }}
          />
        </div>
        <ComposerActions className="composer__actions">
          {!isCompact ? <ModelPicker /> : null}
          {/* No microphone where recognition is unavailable, and no second
              voice system: this is the documented dictation seam. */}
          {dictationSupported() ? (
            <>
              <AuiIf condition={(state) => state.composer.dictation == null}>
                <ComposerPrimitive.Dictate
                  className="composer__attach composer__mic"
                  aria-label="Dictate a message"
                >
                  <MicIcon size={16} />
                </ComposerPrimitive.Dictate>
              </AuiIf>
              <AuiIf condition={(state) => state.composer.dictation != null}>
                <ComposerPrimitive.StopDictation
                  className="composer__attach composer__mic is-listening"
                  aria-label="Stop dictating"
                >
                  <StopIcon size={14} />
                </ComposerPrimitive.StopDictation>
              </AuiIf>
            </>
          ) : null}
          <ComposerPrimitive.AddAttachment
            className="composer__attach"
            aria-label="Attach a file"
            aria-describedby={attachmentHelpId}
            title={ATTACHMENT_HELP}
          >
            <PaperclipIcon size={16} />
          </ComposerPrimitive.AddAttachment>
          <span id={attachmentHelpId} className="sr-only">
            {ATTACHMENT_HELP}
          </span>
          {running ? (
            <ComposerPrimitive.Cancel
              className="composer__send composer__send--stop"
              aria-label="Stop generating"
            >
              <StopIcon size={16} />
            </ComposerPrimitive.Cancel>
          ) : (
            <ComposerPrimitive.Send
              className="composer__send"
              aria-label="Send message"
              aria-keyshortcuts="Enter"
              aria-describedby={readBlocked ? readBlockHelpId : undefined}
              disabled={readBlocked}
            >
              <ArrowUpIcon size={18} />
            </ComposerPrimitive.Send>
          )}
        </ComposerActions>
        {/* A disabled control is announced as unavailable and nothing more, so
            the reason rides beside it as a description rather than a tooltip
            nobody on the tab path can reach. */}
        {readBlocked ? (
          <p id={readBlockHelpId} className="sr-only" role="status">
            Send is held back until every attached file is ready.
          </p>
        ) : null}
      </ComposerBar>
      <ComposerHint
        minimal={messages.length === 0 && text.trim() === ""}
      />
      <SuggestionPills />
    </>
  );
}

function ComposerDropSurface({
  "data-dragging": dragging,
  children,
  ...rest
}: ComponentPropsWithRef<typeof ComposerPrimitive.Root> & {
  "data-dragging"?: string;
}) {
  return (
    <ComposerPrimitive.Root {...rest} className="composer" data-dragging={dragging}>
      {dragging === "true" ? <p className="composer__drop-hint">Drop to attach</p> : null}
      <div className="composer__drop-overlay" aria-hidden="true">
        <span>Drop files to attach</span>
      </div>
      {children}
    </ComposerPrimitive.Root>
  );
}

export function ThreadComposer(props: {
  onCommand: (command: StudioCommand) => void;
  onSlashCommand?: (text: string) => boolean;
  placeholder?: string;
  autoFocus?: boolean;
}) {
  const aui = useAui();
  const { pushToast } = useStudio();
  const attachments = useAuiState((state) => state.composer.attachments);
  // A refusal names the refused file and the limit and stays on screen until the
  // person makes room, so a screen reader can reach it (a toast alone expires).
  const [refusal, setRefusal] = useState<string | null>(null);
  // Synchronous pre-drop validation reports filename- and .doc-specific refusals
  // immediately; suppress the matching async runtime error event so neither
  // batch toasts twice.
  const suppressedErrorsRef = useRef(0);

  useAuiEvent("composer.attachmentAddError", (event) => {
    if (event.attachmentId !== undefined) {
      return;
    }
    if (suppressedErrorsRef.current > 0) {
      suppressedErrorsRef.current -= 1;
      return;
    }
    const message =
      event.reason === "not-accepted"
        ? "Unsupported file type. Attach text, Markdown, CSV, JSON, PDF, Word (.docx), or an image (PNG, JPEG, WebP, GIF)."
        : event.message;
    pushToast("error", message);
    if (message.includes("attachment limit")) {
      setRefusal(message);
    }
  });

  function validateAttachmentBatch(
    files: File[],
    { suppressErrors }: { suppressErrors: boolean },
  ): File[] {
    const accepted: File[] = [];
    let limitHit = false;
    for (const file of files) {
      const rejection = attachmentRejection(file);
      if (rejection) {
        pushToast("error", rejection);
        if (suppressErrors) {
          suppressedErrorsRef.current += 1;
        }
        continue;
      }
      if (attachments.length + accepted.length >= MAX_ATTACHMENTS) {
        const message = tooManyMessage(file.name);
        pushToast("error", message);
        setRefusal(message);
        if (suppressErrors) {
          suppressedErrorsRef.current += 1;
        }
        limitHit = true;
        continue;
      }
      accepted.push(file);
    }
    if (accepted.length > 0 && !limitHit) {
      setRefusal(null);
    }
    return accepted;
  }

  function attachFiles(files: File[]) {
    for (const file of validateAttachmentBatch(files, { suppressErrors: false })) {
      void aui.composer.addAttachment(file).catch(() => {});
    }
  }

  function handlePreDrop(event: React.DragEvent<HTMLElement>) {
    if (!Array.from(event.dataTransfer?.types ?? []).includes("Files")) {
      return;
    }
    const thread = aui.thread.getState();
    if (thread.isDisabled || !thread.capabilities.attachments) {
      return;
    }
    validateAttachmentBatch(Array.from(event.dataTransfer?.files ?? []), { suppressErrors: true });
  }

  return (
    <ComposerPrimitive.TriggerPopoverRoot>
      <ComposerPrimitive.AttachmentDropzone asChild onDropCapture={handlePreDrop}>
        <ComposerDropSurface>
          <ComposerBody
            {...props}
            onFiles={attachFiles}
            attachmentRefusal={refusal}
            onClearAttachmentRefusal={() => setRefusal(null)}
          />
        </ComposerDropSurface>
      </ComposerPrimitive.AttachmentDropzone>
    </ComposerPrimitive.TriggerPopoverRoot>
  );
}
