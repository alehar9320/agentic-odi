/* eslint-disable react-refresh/only-export-components -- runtime module intentionally exports the provider alongside suggestions and helpers */

/**
 * The conversation runtime.
 *
 * assistant-ui renders the thread; this module is the only place that knows how
 * it talks to the Studio. One `useExternalStoreRuntime` call turns our message
 * store into a thread with sending, editing, regenerating, cancelling, branch
 * switching, attachments, and write approvals — every feature is switched on by
 * the presence of one handler, so the capability surface is readable in one
 * place.
 */

import type { ReactNode } from "react";
import { useEffect, useLayoutEffect, useMemo, useRef } from "react";

import {
  AssistantRuntimeProvider,
  useExternalStoreRuntime,
  type ExternalStoreThreadData,
  type ExternalStoreThreadListAdapter,
} from "@assistant-ui/react";

import { useStudio } from "../state/StudioContext";
import type { ChatMessage, ConversationSummary } from "../types";

const EMPTY_CONVERSATIONS: ConversationSummary[] = [];
import { createAttachmentAdapter, preparedAttachments } from "./attachments";
import { textOf, toThreadMessageLike } from "./convert";
import { createDictationAdapter } from "./dictation";
import { createFeedbackAdapter } from "./feedback";
import { textWithQuote, type ComposerQuote } from "./quote";
import { createSpeechAdapter } from "./speech";

export interface StudioSuggestion {
  title: string;
  label: string;
  prompt: string;
  /**
   * The shape of what a click produces, e.g. "A job map · steps · what is
   * still a guess". #317 renders it as the card's preview line; the copy lives
   * here so the card, the thread, and the test read one string.
   */
  artifact?: string;
}

/**
 * First-run starters.
 *
 * Each prompt opens with the material the person brings and only then asks for
 * help, so the first click produces work instead of another question. The count
 * in the notes card is the person's own example, never a finding of ours, and
 * every promise is answerable with the existing job, step, outcome, evidence,
 * and landscape tools. `starterCopy.test.ts` holds these rules.
 */
export const NOTES_PROMPT =
  "I have notes from customer calls. Read what I paste, pull out what people are trying to accomplish and where they get stuck, and point out what we still need to verify.";
export const CHURN_PROMPT =
  "I have a product and customers I want to understand better. Ask me who they are and what they're trying to accomplish, then walk through their steps to spot where they get stuck.";
export const ROADMAP_PROMPT =
  "I have a product idea I want to test before we build it. Walk through what it assumes about our customers, separate what's backed by evidence from what's still a guess, and tell me what to check first.";

/**
 * Returning-user starters.
 *
 * Still reachable once the canvas holds something, so their words are out of
 * scope for #316 and stay as they were.
 */
export const OPPORTUNITY_PROMPT =
  "I have an opportunity in mind. Ask me what it is, then help me sharpen it into something I can defend.";
export const FIND_PROMPT =
  "I need to find the next opportunity worth chasing. Help me look across what I know about my customers and find the gap that matters most.";
export const PRESSURE_TEST_PROMPT =
  "I have a bet I'm about to make. Pressure-test it with me: ask what it is, then tell me what would have to be true and what evidence I'm missing.";
export const CAPTURE_PROMPT =
  "I heard something from a customer that I want to make sense of. Ask me what they said, then help me turn it into something we can act on.";
export const FRAME_JOB_PROMPT =
  "Let's define who we're building for and what they're trying to accomplish.";

/** Starter prompts for the empty state, chosen from what the canvas holds. */
export function suggestionsFor(state: {
  jobCount: number;
  outcomeCount: number;
}): StudioSuggestion[] {
  // An empty stage offers three situations a person can recognise from their
  // own desk, in this order: the most common material first. A canvas with
  // data falls through to the returning-user swaps below.
  if (state.jobCount === 0 && state.outcomeCount === 0) {
    return [
      {
        title: "Sort through customer notes",
        label: "Paste call notes to spot patterns, priorities, and what you still need to learn.",
        prompt: NOTES_PROMPT,
        artifact: "Key patterns · top priorities · open questions",
      },
      {
        title: "Spot where customers get stuck",
        label: "Walk through what your customers do today and find the moments that slow them down.",
        prompt: CHURN_PROMPT,
        artifact: "Customer steps · biggest friction · what to explore next",
      },
      {
        title: "Test a product idea",
        label: "See which parts of your plan are backed by customers and which are still guesses.",
        prompt: ROADMAP_PROMPT,
        artifact: "Customer steps · backed needs · open guesses",
      },
    ];
  }

  return [
    {
      title: "Sharpen an opportunity",
      label: "Turn a hunch into something defensible",
      prompt: OPPORTUNITY_PROMPT,
    },
    state.outcomeCount > 0
      ? {
          title: "Pressure-test a bet",
          label: "Find what would have to be true",
          prompt: PRESSURE_TEST_PROMPT,
        }
      : {
          title: "Find the next opportunity",
          label: "Look across what you already know",
          prompt: FIND_PROMPT,
        },
    state.jobCount > 0
      ? {
          title: "Capture what you heard",
          label: "Turn a customer's words into an outcome",
          prompt: CAPTURE_PROMPT,
        }
      : {
          title: "Name the job",
          label: "Start from who it is for",
          prompt: FRAME_JOB_PROMPT,
        },
  ];
}

export function StudioRuntimeProvider({ children }: { children: ReactNode }) {
  const {
    messages,
    streaming,
    canvas,
    conversationId,
    conversations,
    openConversation,
    startNewThread,
    closePanel,
    closeStageView,
    closeSetup,
    closeCustomize,
    pushToast,
    sendMessage,
    regenerateFrom,
    editFrom,
    switchBranch,
    respondToApproval,
    stopStreaming,
    queue,
  } = useStudio();

  const attachments = useMemo(() => createAttachmentAdapter(), []);
  // The rating the person leaves is written to the local store; a refusal is
  // one quiet notice and never rolls the reply back. Closing over the current
  // conversationId (recreated when it changes) keeps the verdict on the right
  // thread without touching a ref during render.
  const feedback = useMemo(
    () =>
      createFeedbackAdapter({
        conversationId: () => conversationId,
        onError: (message) => pushToast("error", message),
      }),
    [conversationId, pushToast],
  );
  // Null where speech recognition is missing, so the composer shows no mic.
  const dictation = useMemo(() => createDictationAdapter(), []);
  // Null in a shell without Web Speech, so no Speak control is ever rendered
  // where it could only throw.
  const speech = useMemo(() => createSpeechAdapter(), []);
  const jobCount = canvas?.jobs.length ?? 0;
  const outcomeCount = canvas?.outcomes.length ?? 0;
  const suggestions = useMemo(
    () => suggestionsFor({ jobCount, outcomeCount }),
    [jobCount, outcomeCount],
  );
  const handlersRef = useRef({
    conversationId,
    openConversation,
    startNewThread,
    closePanel,
    closeStageView,
    closeSetup,
    closeCustomize,
    pushToast,
  });
  useLayoutEffect(() => {
    handlersRef.current = {
      conversationId,
      openConversation,
      startNewThread,
      closePanel,
      closeStageView,
      closeSetup,
      closeCustomize,
      pushToast,
    };
  });

  const threads = useMemo<readonly ExternalStoreThreadData<"regular">[]>(
    () =>
      (conversations ?? EMPTY_CONVERSATIONS).map((conversation) => ({
        status: "regular" as const,
        id: conversation.id,
        title: conversation.title.trim() || "New conversation",
      })),
    [conversations],
  );
  const threadList = useMemo<ExternalStoreThreadListAdapter>(
    () => ({
      threadId: conversationId ?? undefined,
      threads,
      onSwitchToNewThread: () => {
        const latest = handlersRef.current;
        latest.startNewThread?.();
        latest.closePanel?.();
        latest.closeSetup?.();
        latest.closeCustomize?.();
      },
      onSwitchToThread: async (id) => {
        const latest = handlersRef.current;
        latest.closeSetup?.();
        latest.closeCustomize?.();
        latest.closeStageView?.();
        if (id === latest.conversationId || !latest.openConversation) {
          return;
        }
        await latest.openConversation(id).catch(() =>
          latest.pushToast?.("error", "I couldn't open that conversation."),
        );
      },
    }),
    [conversationId, threads],
  );

  const runtime = useExternalStoreRuntime<ChatMessage>({
    isRunning: streaming,
    messages,
    convertMessage: toThreadMessageLike,
    suggestions,
    // #410: with a queue attached, a composer send during a run lands in the
    // lane instead of hitting a wall, and the lane drains in order.
    queue: queue ?? undefined,
    adapters: {
      attachments,
      threadList,
      feedback,
      ...(dictation ? { dictation } : {}),
      ...(speech ? { speech } : {}),
    },
    onNew: async (message) => {
      // assistant-ui attaches the composer quote as message metadata. The turn
      // carries it as a blockquote so the sidecar's stored text keeps it.
      const quote = (message.metadata?.custom as { quote?: ComposerQuote } | undefined)?.quote;
      await sendMessage(
        textWithQuote(textOf(message), quote),
        preparedAttachments(message.attachments),
      );
    },
    onEdit: async (message) => {
      await editFrom(message.sourceId, textOf(message), preparedAttachments(message.attachments));
    },
    onReload: async (parentId, config) => {
      await regenerateFrom(config.sourceId ?? parentId);
    },
    onCancel: async () => {
      stopStreaming();
    },
    ...(conversationId && openConversation
      ? {
          // Re-reading the thread must not cost a reply in flight:
          // `openConversation` aborts the run and replaces the transcript with
          // the sidecar's, so a reload waits until nothing is streaming.
          onRefetchThread: async () => {
            if (streaming) {
              return;
            }
            await openConversation(conversationId, { syncRoute: false });
          },
        }
      : {}),
    setMessages: (next) => {
      switchBranch([...next]);
    },
    onRespondToToolApproval: async ({ approvalId, approved, reason }) => {
      await respondToApproval(approvalId, approved, reason);
    },
  });

  useEffect(() => {
    attachments.setAttachmentIdsReader(
      () => runtime.thread.composer.getState().attachments.map((attachment) => attachment.id),
    );
    return () => {
      attachments.setAttachmentIdsReader(null);
    };
  }, [attachments, runtime]);

  return <AssistantRuntimeProvider runtime={runtime}>{children}</AssistantRuntimeProvider>;
}
