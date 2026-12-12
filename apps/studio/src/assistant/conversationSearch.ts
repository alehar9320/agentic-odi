/**
 * Pure search over the active conversation's messages for ConversationSearch.
 *
 * Scans user, assistant, and notice text in transcript order, extracts short
 * around-the-match context snippets, and maps hit positions across 0..100 for
 * the match rail.
 */

import type { ChatMessage } from "../types";
import type { SearchHit } from "../vendor/components/assistant/conversation-search";

export const MAX_SEARCH_HITS = 200;
const CONTEXT_RADIUS = 36;

function extractMessageText(message: ChatMessage): string {
  if (message.content) {
    return message.content;
  }
  if (!message.parts?.length) {
    return "";
  }
  const chunks: string[] = [];
  for (const part of message.parts) {
    if (part.kind === "text") {
      chunks.push(part.text);
    } else if (part.kind === "claims") {
      chunks.push(part.content);
    }
  }
  return chunks.join("\n");
}

function snippetBefore(text: string, index: number): string {
  const start = Math.max(0, index - CONTEXT_RADIUS);
  const raw = text.slice(start, index).replace(/\s+/g, " ");
  return start > 0 ? `…${raw}` : raw;
}

function snippetAfter(text: string, end: number): string {
  const stop = Math.min(text.length, end + CONTEXT_RADIUS);
  const raw = text.slice(end, stop).replace(/\s+/g, " ");
  return stop < text.length ? `${raw}…` : raw;
}

/** Finds case-insensitive matches across `messages`, capped at `MAX_SEARCH_HITS`. */
export function searchMessages(messages: readonly ChatMessage[], query: string): SearchHit[] {
  const needle = query.trim();
  if (!needle) {
    return [];
  }
  const lowerNeedle = needle.toLowerCase();
  const entries = messages.map((message) => ({
    id: message.id,
    text: extractMessageText(message),
  }));
  const totalChars = entries.reduce((sum, entry) => sum + entry.text.length, 0);
  const span = Math.max(totalChars - 1, 1);

  const hits: SearchHit[] = [];
  let charCursor = 0;

  for (const entry of entries) {
    const lowerText = entry.text.toLowerCase();
    let searchFrom = 0;
    let perMessageCount = 0;

    while (hits.length < MAX_SEARCH_HITS) {
      const idx = lowerText.indexOf(lowerNeedle, searchFrom);
      if (idx === -1) {
        break;
      }
      const end = idx + needle.length;
      const globalOffset = charCursor + idx;
      const position = Math.min(100, Math.max(0, Math.round((globalOffset / span) * 100)));
      hits.push({
        id: `${entry.id}:${perMessageCount}`,
        messageId: entry.id,
        before: snippetBefore(entry.text, idx),
        match: entry.text.slice(idx, end),
        after: snippetAfter(entry.text, end),
        position,
      });
      perMessageCount += 1;
      searchFrom = idx + Math.max(needle.length, 1);
    }

    charCursor += entry.text.length;
    if (hits.length >= MAX_SEARCH_HITS) {
      break;
    }
  }

  return hits;
}

/** Advances the highlighted match index modulo `count`, returning -1 when empty. */
export function stepMatchIndex(current: number, delta: number, count: number): number {
  if (count <= 0) {
    return -1;
  }
  const normalized = current < 0 || current >= count ? 0 : current;
  return (((normalized + delta) % count) + count) % count;
}
