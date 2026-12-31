/**
 * The one mapping between the Studio's message model and assistant-ui's.
 *
 * Kept in one place and pure, so the thread can be tested without a runtime and
 * the runtime can be swapped without touching the transcript. Anything the
 * conversion does not understand is dropped rather than rendered as raw JSON:
 * an unknown part must never reach the screen as machine text.
 */

import type { ReadonlyJSONObject } from "assistant-stream/utils";
import type { ThreadMessage, ThreadMessageLike } from "@assistant-ui/react";

import type { ChatAttachment, ChatMessage, ChatPart, Claim, StudioError } from "../types";
import type { UiNode } from "../ui/protocol";

/** The name our generated-surface parts travel under. */
export const SURFACE_PART = "odi-surface";

/** Assistant prose that carries a claim per sentence. */
export const CLAIMS_PART = "odi-claims";

type LikePart = Exclude<ThreadMessageLike["content"], string>[number];

const TOOL_RESULT: Record<string, Record<string, unknown>> = {
  ok: { status: "ok" },
  error: { status: "error", isError: true },
  declined: { status: "declined" },
};

/** Whether a value is a plain object of tool arguments worth showing. */
export function isArguments(raw: unknown): raw is Record<string, unknown> {
  return raw !== null && typeof raw === "object" && !Array.isArray(raw);
}

function toPart(part: ChatPart): LikePart | null {
  switch (part.kind) {
    case "text":
      return { type: "text", text: part.text };

    case "reasoning":
      return { type: "reasoning", text: part.text };

    case "ui":
      return { type: "data", name: SURFACE_PART, id: part.id, data: part.node };

    case "source":
      return {
        type: "source",
        sourceType: "document",
        id: part.id,
        title: part.title,
        mediaType: part.mediaType,
        ...(part.filename ? { filename: part.filename } : {}),
      };

    case "claims":
      return {
        type: "data",
        name: CLAIMS_PART,
        data: { content: part.content, claims: part.claims },
      };

    case "tool": {
      const approval = part.approval;
      if (approval) {
        // A pending write is a question, not a result: the runtime keeps the
        // message in `requires-action` until the user answers.
        return {
          type: "tool-call",
          toolCallId: part.id,
          toolName: part.name,
          // The model's arguments are the arguments of the call itself, so they
          // travel on `args` — the field the runtime already keeps — rather than
          // on the approval, which carries only the question. `approval.arguments`
          // is `Record<string, unknown>` while assistant-ui's `args` expects a
          // `ReadonlyJSONObject`, so the JSON object is asserted to that shape.
          args: (approval.arguments ?? {}) as ReadonlyJSONObject,
          argsText: JSON.stringify(approval.arguments ?? {}),
          approval: { id: approval.id, prompt: approval.prompt },
        };
      }
      return {
        type: "tool-call",
        toolCallId: part.id,
        toolName: part.name,
        args: {},
        argsText: "{}",
        result: {
          ...(TOOL_RESULT[part.status] ?? {}),
          preview: part.preview ?? "",
          ...(part.error ? { error: part.error } : {}),
          ...(part.durationMs !== undefined ? { durationMs: part.durationMs } : {}),
        },
        isError: part.status === "error",
      };
    }

    default:
      return null;
  }
}

function attachmentParts(attachments: ChatAttachment[]) {
  return attachments.map((attachment) => ({
    id: attachment.id,
    type: attachment.contentType.startsWith("image/") ? ("image" as const) : ("document" as const),
    name: attachment.name,
    contentType: attachment.contentType,
    status: { type: "complete" as const },
    content: [
      {
        type: "file" as const,
        data: attachment.id,
        mimeType: attachment.contentType,
        filename: attachment.name,
      },
    ],
  }));
}

/**
 * A Studio turn as the runtime renders it.
 *
 * `content` stays the concatenated prose so history replays byte-identically;
 * `parts` is what the thread shows.
 */
export function toThreadMessageLike(message: ChatMessage): ThreadMessageLike {
  if (message.role === "notice") {
    return {
      id: message.id,
      role: "system",
      content: [{ type: "text", text: message.content }],
    };
  }

  const parts = (message.parts ?? []).flatMap((part) => {
    const converted = toPart(part);
    return converted ? [converted] : [];
  });

  const content: readonly LikePart[] =
    parts.length > 0
      ? parts
      : message.content
        ? [{ type: "text", text: message.content }]
        : [];

  const failed = message.error !== undefined;

  return {
    id: message.id,
    role: message.role,
    content,
    ...(message.role === "user" && message.attachments?.length
      ? { attachments: attachmentParts(message.attachments) }
      : {}),
    ...(failed
      ? {
          status: {
            type: "incomplete" as const,
            reason: "error" as const,
            error: message.error as never,
          },
        }
      : {}),
    ...(failed ||
    message.retryText ||
    message.rating ||
    message.resumeFrom ||
    message.createdAt
      ? {
          metadata: {
            ...(message.rating
              ? { submittedFeedback: { type: message.rating } }
              : {}),
            custom: {
              ...(message.error ? { error: message.error } : {}),
              ...(message.retryText ? { retryText: message.retryText } : {}),
              ...(message.resumeFrom ? { resumeFrom: message.resumeFrom } : {}),
              // The moment travels with the message so a branch switch or an
              // edit, which round-trip through the runtime, does not lose the
              // clock the transcript reads (#737).
              ...(message.createdAt ? { createdAt: message.createdAt } : {}),
            },
          },
        }
      : {}),
  };
}

function readCustom(message: ThreadMessage): Record<string, unknown> {
  return (message.metadata?.custom ?? {}) as Record<string, unknown>;
}

/**
 * The inverse: a runtime message back in the Studio's own model.
 *
 * The runtime hands a branch switch back as the originals it was given, so this
 * is only needed when a message arrives from somewhere else — an import, or a
 * future remote thread.
 */
export function toChatMessage(
  message: ThreadMessage,
  parentId: string | null = null,
): ChatMessage {
  const text = message.content
    .filter((part) => part.type === "text")
    .map((part) => (part as unknown as { text: string }).text)
    .join("");

  const custom = readCustom(message);
  const parts: ChatPart[] = [];

  for (const part of message.content) {
    switch (part.type) {
      case "text":
        parts.push({ kind: "text", text: part.text });
        break;

      case "reasoning":
        parts.push({ kind: "reasoning", text: part.text });
        break;

      case "source":
        parts.push({
          kind: "source",
          id: part.id,
          title: part.sourceType === "url" ? (part.title ?? part.url) : part.title,
          mediaType: part.sourceType === "document" ? part.mediaType : "text/html",
          ...(part.sourceType === "document" && part.filename
            ? { filename: part.filename }
            : {}),
        });
        break;

      case "tool-call": {
        const result = part.result as
          | {
              status?: string;
              preview?: string;
              error?: StudioError;
              durationMs?: number;
            }
          | undefined;
        const approval = part.approval;
        const awaiting = approval !== undefined && approval.approved === undefined && !part.result;
        parts.push({
          kind: "tool",
          id: part.toolCallId,
          name: part.toolName,
          status: awaiting
            ? "running"
            : part.isError || result?.error
              ? "error"
              : result?.status === "declined"
                ? "declined"
                : "ok",
          ...(result?.preview ? { preview: result.preview } : {}),
          ...(result?.error ? { error: result.error } : {}),
          ...(result?.durationMs !== undefined ? { durationMs: result.durationMs } : {}),
          ...(awaiting
            ? {
                approval: {
                  id: approval.id,
                  prompt: approval.prompt ?? "",
                  ...(isArguments(part.args) && Object.keys(part.args).length
                    ? { arguments: part.args }
                    : {}),
                },
              }
            : {}),
        });
        break;
      }

      case "data":
        if (part.name === SURFACE_PART) {
          parts.push({
            kind: "ui",
            id: part.id ?? `ui-${parts.length}`,
            node: part.data as UiNode,
          });
        } else if (part.name === CLAIMS_PART) {
          const data = part.data as { content?: string; claims?: Claim[] } | undefined;
          if (data?.claims?.length) {
            parts.push({
              kind: "claims",
              content: data.content ?? data.claims.map((claim) => claim.text).join(" "),
              claims: data.claims,
            });
          }
        }
        break;

      default:
        break;
    }
  }

  const attachments: ChatAttachment[] | undefined = message.attachments?.length
    ? message.attachments.map((attachment) => ({
        id: attachment.id,
        name: attachment.name,
        contentType: attachment.contentType ?? "application/octet-stream",
        size: 0,
      }))
    : undefined;

  const role = message.role === "system" ? "notice" : message.role;

  return {
    id: message.id,
    parentId,
    role,
    content: text,
    ...(parts.length ? { parts } : {}),
    ...(attachments ? { attachments } : {}),
    ...(custom.error ? { error: custom.error as StudioError } : {}),
    ...(custom.retryText ? { retryText: String(custom.retryText) } : {}),
    ...(custom.resumeFrom ? { resumeFrom: String(custom.resumeFrom) } : {}),
    ...(custom.createdAt ? { createdAt: String(custom.createdAt) } : {}),
  };
}

/** The readable text of one appended message, for the Studio's send path. */
export function textOf(message: { content: string | readonly { type: string }[] }): string {
  if (typeof message.content === "string") {
    return message.content.trim();
  }
  return message.content
    .filter((part) => part.type === "text")
    .map((part) => (part as unknown as { text: string }).text)
    .join("\n")
    .trim();
}
// refresh
