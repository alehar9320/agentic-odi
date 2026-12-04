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
  useAui,
  useAuiState,
} from "@assistant-ui/react";
import { useEffect, useId, useMemo, useRef, useState } from "react";

import {
  ATTACHMENT_ACCEPT,
  ATTACHMENT_READ_FAILURE,
  ATTACHMENT_STATE_LABEL,
  MAX_ATTACHMENT_CHARS,
  MAX_ATTACHMENTS,
  MAX_IMAGE_BYTES,
  attachmentRejection,
  attachmentState,
  formatFileSize,
  isImageLike,
  tooManyMessage,
} from "../../assistant/attachments";
import { dictationSupported } from "../../assistant/dictation";
import { recallAnnouncement, useComposerHistory } from "../../assistant/composerHistory";
import { isSlashCommand, type StudioCommand, STUDIO_COMMANDS } from "../../lib/commands";
import { buildPaletteItems } from "../../lib/palette";
import { readPaletteRecents } from "../../lib/paletteRecents";
import { registerComposer } from "../../lib/composerFocus";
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
import { DraftRestoreBanner } from "./DraftRestoreBanner";
import { QueueLane } from "./QueueLane";
import { ModelPicker } from "./ModelPicker";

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
          const size = retryable ? "" : formatFileSize(attachment.file?.size ?? 0);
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
                {retryable ? (
                  <span className="attachment-chip__failure">{failureMessage}</span>
                ) : size ? (
                  <span className="attachment-chip__size">{size}</span>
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
  const { llmHealth } = useStudio();
  const history = useComposerHistory();
  const [recall, setRecall] = useState("");
  // A page can mount more than one composer, so every id and description needs
  // to be unique per instance rather than a fixed string in the document.
  const attachmentHelpId = useId();
  const readBlockHelpId = useId();
  const inputId = useId();
  const paletteId = useId();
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

  const offline = llmHealth.healthy === false;
  const recents = useMemo(() => readPaletteRecents(), []);
  const paletteItems = useMemo(() => {
    if (!paletteOpenFor(text)) {
      return [];
    }
    const query = text.trim().replace(/^\//, "").toLowerCase();
    return buildPaletteItems(query, recents);
  }, [text, recents]);
  const open = paletteOpenFor(text) && dismissedFor !== text;
  const activeIndex = Math.min(highlight, Math.max(paletteItems.length - 1, 0));
  const activeItem = paletteItems[activeIndex];

  function choose(item: PaletteItem) {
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
          aui.composer.setText("/");
          setHighlight(0);
          setDismissedFor("");
          document.getElementById(inputId)?.focus();
        },
      }),
    [aui, inputId],
  );

  function onKeyDown(event: React.KeyboardEvent<HTMLTextAreaElement>) {
    // An input method owns the keyboard while it composes: choosing a Japanese,
    // Chinese, or Korean candidate must never run a command, move the palette,
    // recall history, or send. `keyCode === 229` covers WebKit shells that leave
    // `isComposing` unset on the keydown that commits the candidate.
    if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) {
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
        setDismissedFor(text);
        return;
      }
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
      <SuggestionPills />
      <CommandPalette
        id={paletteId}
        open={open}
        items={paletteItems}
        activeIndex={activeIndex}
        onHover={setHighlight}
        onChoose={choose}
      />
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
      <div className="composer__shell">
        <label className="sr-only" htmlFor={inputId}>
          Message the studio
        </label>
        <ComposerPrimitive.Input
          id={inputId}
          className="composer__input"
          rows={1}
          autoFocus={autoFocus}
          placeholder={
            placeholder ??
            (offline
              ? "Model offline — type / for commands, or capture what you know…"
              : "What do you want to make happen?")
          }
          aria-autocomplete="list"
          aria-haspopup="listbox"
          aria-controls={open ? paletteId : undefined}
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
        <div className="composer__actions">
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
              aria-describedby={readBlocked ? readBlockHelpId : undefined}
              disabled={readBlocked}
            >
              <ArrowUpIcon size={18} />
            </ComposerPrimitive.Send>
          )}
        </div>
        {/* A disabled control is announced as unavailable and nothing more, so
            the reason rides beside it as a description rather than a tooltip
            nobody on the tab path can reach. */}
        {readBlocked ? (
          <p id={readBlockHelpId} className="sr-only" role="status">
            Send is held back until every attached file is read.
          </p>
        ) : null}
      </div>
      <ComposerHint trailing={<ModelPicker />} />
    </>
  );
}

function hasFiles(event: React.DragEvent<HTMLElement>): boolean {
  return Array.from(event.dataTransfer?.types ?? []).includes("Files");
}

export function ThreadComposer(props: {
  onCommand: (command: StudioCommand) => void;
  onSlashCommand?: (text: string) => boolean;
  placeholder?: string;
  autoFocus?: boolean;
}) {
  const aui = useAui();
  const { pushToast } = useStudio();
  const [dragging, setDragging] = useState(false);
  // dragenter/dragleave fire for every child; count depth so moving over the
  // textarea does not flicker the drop state off and on.
  const dragDepth = useRef(0);
  const attachments = useAuiState((state) => state.composer.attachments);
  // A refusal names the refused file and the limit and stays on screen until the
  // person makes room, so a screen reader can reach it (a toast alone expires).
  const [refusal, setRefusal] = useState<string | null>(null);

  function attachFiles(files: File[]) {
    let accepted = 0;
    for (const file of files) {
      const rejection = attachmentRejection(file);
      if (rejection) {
        pushToast("error", rejection);
        continue;
      }
      if (attachments.length + accepted >= MAX_ATTACHMENTS) {
        const message = tooManyMessage(file.name);
        pushToast("error", message);
        setRefusal(message);
        continue;
      }
      void aui.composer.addAttachment(file);
      accepted += 1;
      setRefusal(null);
    }
  }

  return (
    <ComposerPrimitive.Root
      className={`composer${dragging ? " is-dragging" : ""}`}
      onDragEnter={(event) => {
        if (!hasFiles(event)) {
          return;
        }
        event.preventDefault();
        dragDepth.current += 1;
        setDragging(true);
      }}
      onDragOver={(event) => {
        if (!hasFiles(event)) {
          return;
        }
        // Without this the browser opens the dropped file instead.
        event.preventDefault();
      }}
      onDragLeave={() => {
        // Leave events often carry no types, so this only ever removes depth we
        // added on a file drag.
        dragDepth.current = Math.max(dragDepth.current - 1, 0);
        if (dragDepth.current === 0) {
          setDragging(false);
        }
      }}
      onDrop={(event) => {
        if (!hasFiles(event)) {
          return;
        }
        event.preventDefault();
        dragDepth.current = 0;
        setDragging(false);
        attachFiles(Array.from(event.dataTransfer.files));
      }}
    >
      {dragging ? <p className="composer__drop-hint">Drop to attach</p> : null}
      <ComposerBody
        {...props}
        onFiles={attachFiles}
        attachmentRefusal={refusal}
        onClearAttachmentRefusal={() => setRefusal(null)}
      />
    </ComposerPrimitive.Root>
  );
}
