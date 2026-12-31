/**
 * The transcript.
 *
 * assistant-ui owns the message list, the message parts, and the branch picker;
 * this file decides what each of those looks like in the Studio. Everything it
 * renders comes from one place — `assistant/convert.ts` — so a new part type is
 * added in exactly two files.
 */

import {
  createContext,
  lazy,
  Suspense,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import {
  ActionBarMorePrimitive,
  ActionBarPrimitive,
  AttachmentPrimitive,
  AuiIf,
  BranchPickerPrimitive,
  ComposerPrimitive,
  MessagePrimitive,
  ThreadPrimitive,
  useAui,
  useAuiState,
} from "@assistant-ui/react";

import { formatFileSize, preparedAttachmentById } from "../../assistant/attachments";
import { CLAIMS_PART, SURFACE_PART } from "../../assistant/convert";
import { announce } from "../../lib/announce";
import {
  AssistantAvatar,
  ClaimsPart,
  FilePart,
  ReasoningPart,
  SourcePart,
  SurfacePart,
  TextPart,
  ToolPart,
  TypingPart,
} from "../../assistant/parts";
import { downloadMarkdown, messageFilename, messageToMarkdown } from "../../lib/export";
import { InlineMarkdown } from "./Markdown";
import { MENTION_DIRECTIVE_FORMATTER } from "../../assistant/mentions";
import { formatDayHeading, formatTurnTime, startsNewDay } from "../../lib/relativeTime";
import { COPY_CONFIRMATION_MS } from "../../lib/useCopyConfirmation";
import { useStudio } from "../../state/StudioContext";
import { useCanvasState } from "../../state/canvas/CanvasContext";
import { DEFAULT_USER_PROFILE } from "../../lib/profile";
import { UserAvatar } from "../profile/UserAvatar";
import type { ChatMessage, StudioError } from "../../types";
import { UiActionContext } from "../../ui/actions";
import { FailurePanel } from "../FailurePanel";
import { CheckIcon, CopyIcon, DownloadIcon, MoreIcon, SpeakerIcon } from "../icons";
import { Markdown } from "./Markdown";
import { PendingCalls } from "./PendingCalls";
import { ScoreBasisCard } from "./ScoreBasisCard";
import { StallNotice } from "./StallNotice";
import { WorkBlock } from "./WorkBlock";
import { workGrouping } from "./workGrouping";

const PHASE_LABEL: Record<string, string> = {
  health_check: "Waking the model",
  mcp_tools: "Opening your studio tools",
  model: "Thinking",
};

function phaseLabel(phase: string | null): string {
  if (!phase) {
    return "Thinking";
  }
  return PHASE_LABEL[phase] ?? "Thinking";
}

/**
 * Where each turn sits in the studio's own list, so a message can read its own
 * timestamp and the one before it. The runtime draws the turns but keeps no
 * clock of its own; the model that does is the one the transcript came from.
 */
const TranscriptClockContext = createContext<{
  order: Map<string, number>;
  messages: ChatMessage[];
} | null>(null);

interface MessageStamp {
  iso: string;
  clock: string;
  previousIso?: string;
}

function useMessageStamp(): MessageStamp | null {
  const transcript = useContext(TranscriptClockContext);
  const id = useAuiState((state) => state.message.id);
  const index = transcript?.order.get(id);
  if (!transcript || index === undefined) {
    return null;
  }
  const iso = transcript.messages[index]?.createdAt;
  if (!iso) {
    return null;
  }
  // Recent turns read as a summary ("14m ago"); older ones as a wall clock.
  return {
    iso,
    clock: formatTurnTime(iso),
    previousIso: transcript.messages[index - 1]?.createdAt,
  };
}

/**
 * The line between two calendar days: Today and Yesterday are said in words,
 * anything older is dated. Only drawn where the day actually changes.
 */
function DayDivider() {
  const stamp = useMessageStamp();
  if (!stamp || !startsNewDay(stamp.iso, stamp.previousIso)) {
    return null;
  }
  const heading = formatDayHeading(stamp.iso);
  return (
    <div className="conversation__day" role="separator" aria-label={heading}>
      {heading}
    </div>
  );
}

function AssistantMessage() {
  const {
    messages,
    thinkingPhase,
    offlineReplyFor,
    sendMessage,
    dismissFailedTurn,
    resumeTurn,
    capabilities,
  } = useStudio();
  const aui = useAui();
  const id = useAuiState((state) => state.message.id);
  const stamp = useMessageStamp();
  const running = useAuiState((state) => state.message.status?.type === "running");
  const copied = useAuiState((state) => state.message.isCopied);
  // The clipboard write belongs to the library; `isCopied` flips only after it
  // succeeds, so the sentence is spoken after the fact, never on the click.
  const announcedCopy = useRef(false);
  useEffect(() => {
    if (copied && !announcedCopy.current) {
      announce("Reply copied");
    }
    announcedCopy.current = copied;
  }, [copied]);
  const parts = useAuiState((state) => state.message.parts);
  const hasText = useAuiState((state) =>
    state.message.content.some((part) => part.type === "text" && part.text.trim().length > 0),
  );
  const groupBy = useMemo(() => workGrouping(parts), [parts]);
  const error = useAuiState(
    (state) => state.message.metadata.custom?.error as StudioError | undefined,
  );
  const retryText = useAuiState(
    (state) => state.message.metadata.custom?.retryText as string | undefined,
  );
  const rating = useAuiState((state) => state.message.metadata.submittedFeedback?.type);
  // Only a turn the sidecar can rejoin carries this, and Resume also requires
  // the sidecar to advertise `chat-resume` (#424).
  const resumeFrom = useAuiState(
    (state) => state.message.metadata.custom?.resumeFrom as string | undefined,
  );
  const canResume =
    Boolean(resumeFrom) &&
    (capabilities ?? []).some(
      (capability) => capability.id === "chat-resume" && capability.status === "available",
    );

  return (
    <>
      <DayDivider />
      {/* `aria-busy` keeps a screen reader from announcing every streamed token;
          it reads the reply once the turn settles. The primitive owns the
          wrapper — hover state and the top anchor come from it — and renders
          the same `article` the turn had before. */}
      <MessagePrimitive.Root
        className="message message--assistant"
        data-message-id={id}
        aria-busy={running}
        render={<article />}
      >
      <AssistantAvatar />
      <div className="message__body">
        {/* Named on the reply it describes, never on every reply on screen, and
            said once instead of warned about in a strip above the work. */}
        {offlineReplyFor === id ? (
          <span className="message__tag" aria-label="This reply came from the built-in assistant">
            Built-in assistant
          </span>
        ) : null}

        {/* One row for the work a turn did, and the answer on its own. The
            grouping is ours rather than `ChainOfThoughtPrimitive` because that
            primitive gathers every adjacent tool call into the group, including
            a write that is still asking — and a question is not history. */}
        <MessagePrimitive.GroupedParts groupBy={groupBy} indicator="never">
          {({ part, children }) => {
            switch (part.type) {
              case "group-work":
                return (
                  <WorkBlock
                    calls={part.indices.filter((index) => parts[index]?.type === "tool-call").length}
                    running={running}
                  >
                    {children}
                  </WorkBlock>
                );
              case "text":
                return <TextPart />;
              case "reasoning":
                return <ReasoningPart />;
              case "source":
                return <SourcePart />;
              case "file":
                return <FilePart />;
              case "data":
                return part.name === SURFACE_PART ? (
                  <SurfacePart />
                ) : part.name === CLAIMS_PART ? (
                  <ClaimsPart />
                ) : null;
              case "tool-call":
                return <ToolPart {...part} />;
              default:
                return null;
            }
          }}
        </MessagePrimitive.GroupedParts>

        {running && !hasText ? <TypingPart label={phaseLabel(thinkingPhase)} /> : null}
        {running && hasText ? <span className="caret" aria-hidden="true" /> : null}

        {/* Silence is not failure: a long tool call gets one honest line, and
            a dropped run falls through to the failure panel instead. */}
        <StallNotice />

        {error ? (
          <FailurePanel
            error={error}
            retryText={retryText}
            onResume={canResume ? () => void resumeTurn(id) : undefined}
            onRetry={canResume ? undefined : (text) => void sendMessage(text)}
            onDelete={() => dismissFailedTurn(id)}
          />
        ) : null}

        <AuiIf condition={(state) => state.message.branchCount > 1}>
          {/* The group carries the name. Putting an aria-label on the position
              text instead would replace "2 of 2" for screen readers with the
              label, hiding the one thing the control exists to state. */}
          <BranchPickerPrimitive.Root
            className="branch-picker"
            role="group"
            aria-label="Reply alternatives"
          >
            <BranchPickerPrimitive.Previous
              className="branch-picker__step"
              aria-label="Previous alternative"
            >
              ‹
            </BranchPickerPrimitive.Previous>
            <span className="branch-picker__label">
              Alternative <BranchPickerPrimitive.Number /> of <BranchPickerPrimitive.Count />
            </span>
            <BranchPickerPrimitive.Next
              className="branch-picker__step"
              aria-label="Next alternative"
            >
              ›
            </BranchPickerPrimitive.Next>
          </BranchPickerPrimitive.Root>
        </AuiIf>

        {!running ? (
          // The exact time rides with the actions: visible on hover or focus,
          // and spoken as part of the group's name for touch and for readers
          // who never see a hover at all.
          <ActionBarPrimitive.Root
            className="message__actions"
            role="group"
            aria-label={stamp ? `Reply actions, ${stamp.clock}` : "Reply actions"}
            hideWhenRunning
          >
            {stamp ? (
              <time className="message__time" dateTime={stamp.iso}>
                {stamp.clock}
              </time>
            ) : null}
            <ActionBarPrimitive.Copy
              className="quiet-action"
              copiedDuration={COPY_CONFIRMATION_MS}
              aria-label={copied ? "Reply copied" : "Copy reply"}
            >
              {copied ? <CheckIcon size={14} /> : <CopyIcon size={14} />}
              {copied ? "Copied" : "Copy"}
            </ActionBarPrimitive.Copy>
            {/* Speech is a per-reply action, never a mode: the control is
                absent where the shell has no speech API, and only one reply
                speaks at a time because the runtime owns the utterance. */}
            <AuiIf
              condition={(state) =>
                state.message.speech == null &&
                state.message.content.some(
                  (part) => part.type === "text" && part.text.trim().length > 0,
                )
              }
            >
              <ActionBarPrimitive.Speak className="quiet-action" aria-label="Read aloud">
                <SpeakerIcon size={14} />
                Read aloud
              </ActionBarPrimitive.Speak>
            </AuiIf>
            <AuiIf condition={(state) => state.message.speech != null}>
              <ActionBarPrimitive.StopSpeaking className="quiet-action" aria-label="Stop reading">
                Stop reading
              </ActionBarPrimitive.StopSpeaking>
            </AuiIf>
            <AuiIf condition={(state) => state.message.speech != null}>
              <p className="sr-only" role="status">
                Reading this reply aloud.
              </p>
            </AuiIf>
            <ActionBarPrimitive.Reload className="quiet-action" aria-label="Regenerate reply">
              Regenerate
            </ActionBarPrimitive.Reload>
            {/* One verdict per reply, restored across a reload. The accessible
                name follows the stored verdict, so a reader hears the state
                rather than a control that looks the same either way. */}
            <ActionBarPrimitive.FeedbackPositive
              className="quiet-action"
              aria-label={
                rating === "positive" ? "Rated helpful" : "Rate this answer helpful"
              }
            >
              Helpful
            </ActionBarPrimitive.FeedbackPositive>
            <ActionBarPrimitive.FeedbackNegative
              className="quiet-action"
              aria-label={
                rating === "negative"
                  ? "Rated not helpful"
                  : "Rate this answer not helpful"
              }
            >
              Not helpful
            </ActionBarPrimitive.FeedbackNegative>
            <ActionBarMorePrimitive.Root>
              <ActionBarMorePrimitive.Trigger
                className="quiet-action"
                aria-label="More reply actions"
              >
                <MoreIcon size={14} />
              </ActionBarMorePrimitive.Trigger>
              <ActionBarMorePrimitive.Content className="message__more-menu" align="end">
                {/* The export is ours rather than the primitive's: an ODI
                    reply's claims and surfaces are `data` parts, and
                    `ActionBarPrimitive.ExportMarkdown` disables itself when no
                    part is text — the shape most replies arrive in. */}
                <ActionBarMorePrimitive.Item asChild>
                  <button
                    type="button"
                    className="message__more-item"
                    onClick={() => {
                      const match = messages.find((message) => message.id === id);
                      downloadMarkdown(
                        messageToMarkdown(
                          match ?? {
                            id,
                            parentId: null,
                            role: "assistant",
                            content: aui.message.getCopyText() ?? "",
                          },
                        ),
                        messageFilename(),
                      );
                    }}
                  >
                    <DownloadIcon size={14} />
                    Export Markdown
                  </button>
                </ActionBarMorePrimitive.Item>
              </ActionBarMorePrimitive.Content>
            </ActionBarMorePrimitive.Root>
          </ActionBarPrimitive.Root>
        ) : null}
      </div>
      </MessagePrimitive.Root>
    </>
  );
}

const UserMentionText = lazy(async () => {
  const { DirectiveTextPart } = await import(
    "../../vendor/components/assistant/directive-text"
  );
  // A chip sits inside the message, not in place of it: the text around it
  // still renders as markdown, and an id the canvas does not hold stays text.
  const MentionText = ({ text, known }: { text: string; known: readonly string[] }) => (
    <DirectiveTextPart
      text={text}
      formatter={MENTION_DIRECTIVE_FORMATTER}
      renderText={InlineMarkdown}
      isMention={(segment) => known.includes(segment.id)}
    />
  );
  return { default: MentionText };
});

/** Every record id the active canvas holds, so `@nothing` stays plain text. */
function useCanvasRecordIds(): string[] {
  const { canvas } = useCanvasState();
  return useMemo(
    () =>
      [
        ...(canvas?.jobs ?? []),
        ...(canvas?.steps ?? []),
        ...(canvas?.outcomes ?? []),
        ...(canvas?.evidence ?? []),
      ]
        .map((row) => row.id)
        .filter((id): id is string => Boolean(id)),
    [canvas],
  );
}

function UserTextPart() {
  const text = useAuiState((state) => (state.part.type === "text" ? state.part.text : ""));
  const known = useCanvasRecordIds();
  const hasMention = useMemo(
    () =>
      MENTION_DIRECTIVE_FORMATTER.parse(text).some(
        (seg) => seg.kind === "mention" && known.includes(seg.id),
      ),
    [text, known],
  );
  return hasMention ? (
    <Suspense fallback={<TextPart />}>
      <UserMentionText text={text} known={known} />
    </Suspense>
  ) : (
    <TextPart />
  );
}

function UserMessage() {
  const { displayName = "", userProfile = DEFAULT_USER_PROFILE } = useStudio();
  const messageId = useAuiState((state) => state.message.id);
  const copied = useAuiState((state) => state.message.isCopied);
  const announcedCopy = useRef(false);
  useEffect(() => {
    if (copied && !announcedCopy.current) {
      announce("Message copied");
    }
    announcedCopy.current = copied;
  }, [copied]);
  const stamp = useMessageStamp();
  // One name source: the same `displayName` the greeting and settings use.
  // Nobody has named themselves yet, so the turn says "You" rather than
  // inventing a person (#737).
  const name = displayName.trim() || "You";

  // A pasted document is a message, not the screen. The bubble starts clamped at
  // eight lines; when the text fits, the clamp and its control disappear. Copy
  // still reads the turn, so the whole message is what gets copied (#696).
  const [clamped, setClamped] = useState(true);
  const [expanded, setExpanded] = useState(false);
  const bubbleRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const bubble = bubbleRef.current;
    if (!bubble) {
      return;
    }
    setClamped(bubble.scrollHeight > bubble.clientHeight + 1);
  }, []);

  return (
    <>
      <DayDivider />
      <MessagePrimitive.Root
        className="message message--user"
        data-message-id={messageId}
        render={<article />}
      >
      <div className="message__column message__column--user">
      <p className="message__byline">{name}</p>
      <div
        ref={bubbleRef}
        className={`message__bubble${clamped && !expanded ? " is-clamped" : ""}`}
      >
        <MessagePrimitive.Parts components={{ Text: UserTextPart }} />
      </div>
      {clamped && (
        <button
          type="button"
          className="quiet-action message__more"
          aria-expanded={expanded}
          onClick={() => setExpanded((value) => !value)}
        >
          {expanded ? "Show less" : "Show more"}
        </button>
      )}
      <MessagePrimitive.Attachments>
        {({ attachment }) => {
          // The turn owns the id; the prepared copy (if this session still has
          // it) supplies the preview and size the composer showed.
          const ready = attachment.content
            ?.map((part) => (part.type === "file" ? preparedAttachmentById(part.data) : null))
            .find((candidate) => candidate !== null);
          const size = ready ? formatFileSize(ready.size) : "";

          return (
            <AttachmentPrimitive.Root className="attachment-chip" data-aui-quote-selectable="false">
              {ready?.dataUrl ? (
                <AttachmentPrimitive.unstable_Thumb>
                  <img className="attachment-chip__thumb" src={ready.dataUrl} alt="" />
                </AttachmentPrimitive.unstable_Thumb>
              ) : null}
              <span className="attachment-chip__meta">
                <span className="attachment-chip__name">
                  <AttachmentPrimitive.Name />
                </span>
                {size ? <span className="attachment-chip__size">{size}</span> : null}
              </span>
            </AttachmentPrimitive.Root>
          );
        }}
      </MessagePrimitive.Attachments>
      <ActionBarPrimitive.Root
        className="message__actions message__actions--user"
        role="group"
        aria-label={stamp ? `Message actions, ${stamp.clock}` : "Message actions"}
      >
        {stamp ? (
          <time className="message__time" dateTime={stamp.iso}>
            {stamp.clock}
          </time>
        ) : null}
        <ActionBarPrimitive.Edit className="quiet-action" aria-label="Edit message">
          Edit
        </ActionBarPrimitive.Edit>
        <ActionBarPrimitive.Copy
          className="quiet-action"
          aria-label={copied ? "Message copied" : "Copy message"}
        >
          {copied ? "Copied" : "Copy"}
        </ActionBarPrimitive.Copy>
      </ActionBarPrimitive.Root>
      </div>
      <UserAvatar
        displayName={displayName}
        avatarDataUrl={userProfile.avatarDataUrl}
        tone={userProfile.avatarTone}
        size="sm"
        className="message__avatar message__avatar--user"
        decorative
      />
      </MessagePrimitive.Root>
    </>
  );
}

function SystemMessage() {
  const messageId = useAuiState((state) => state.message.id);
  return (
    <>
      <DayDivider />
      <MessagePrimitive.Root
        className="message message--notice"
        data-message-id={messageId}
        render={<article />}
      >
        <MessagePrimitive.Parts components={{ Text: TextPart }} />
      </MessagePrimitive.Root>
    </>
  );
}

/** Editing a message in place: same verb, same place, no second surface. */
function EditComposer() {
  return (
    <ComposerPrimitive.Root className="composer composer--edit">
      <ComposerPrimitive.Input
        className="composer__input"
        submitMode="enter"
        aria-label="Edit message"
      />
      <div className="composer__actions">
        <ComposerPrimitive.Cancel className="quiet-action">Cancel</ComposerPrimitive.Cancel>
        <ComposerPrimitive.Send className="composer__send composer__send--text" aria-label="Save edit">
          Save
        </ComposerPrimitive.Send>
      </div>
    </ComposerPrimitive.Root>
  );
}

export function Conversation() {
  const { sendMessage, streaming, thinkingPhase, messages, openDetail } = useStudio();

  // Only the newest reply is announcement-worthy. Keeping it out of the log
  // means a reader can move through history without every delta replaying it.
  const latestReply = useMemo(() => {
    for (let index = messages.length - 1; index >= 0; index -= 1) {
      const message = messages[index];
      if (message.role !== "assistant") {
        continue;
      }
      const prose = (message.parts ?? [])
        .flatMap((part) => (part.kind === "text" ? [part.text] : []))
        .join(" ");
      return prose || message.content;
    }
    return "";
  }, [messages]);

  // The clock the transcript reads from, kept beside the turn list it describes.
  const clock = useMemo(
    () => ({
      order: new Map(messages.map((message, index) => [message.id, index])),
      messages,
    }),
    [messages],
  );

  return (
    <UiActionContext.Provider
      value={{
        onIntent: (intent) => void sendMessage(intent),
        onDetail: (target) => openDetail(target.panel, target.subject),
        busy: streaming,
      }}
    >
      {/* The phase lives outside the log: the streaming reply is `aria-busy`,
          and a status message inside it would not be announced until the
          answer finished — the one moment it is no longer useful. The region
          holds the newest reply while it streams, then settles on it. */}
      <p className="sr-only" role="status" aria-live="polite" aria-busy={streaming}>
        {streaming ? phaseLabel(thinkingPhase) : latestReply}
      </p>
      <TranscriptClockContext.Provider value={clock}>
        <div className="conversation" role="log" aria-label="Conversation">
          <ThreadPrimitive.Messages
            components={{
              UserMessage,
              AssistantMessage,
              SystemMessage,
              EditComposer,
            }}
          />
          {/* The calls still in flight, below the last message: the transcript
              is the record of what happened, and this is the one place that
              answers what has not happened yet. */}
          <PendingCalls />
          <ScoreBasisCard />
        </div>
      </TranscriptClockContext.Provider>
    </UiActionContext.Provider>
  );
}

export { Markdown };
