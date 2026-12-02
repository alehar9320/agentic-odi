// vendored: https://r.assistant-ui.com/elements-conversation-search.json — MIT — retrieved 2026-11-30 — local edits: replaced shadcn/Tailwind surface utilities with Studio .aui-conversation-search classes and added optional messageId/onClose plus Enter/Escape keyboard navigation while preserving SearchHit and ConversationSearch props
"use client";

import type { ComponentProps } from "react";
import { ChevronDownIcon, ChevronUpIcon, SearchIcon, XIcon } from "lucide-react";
import { cn } from "@/lib/utils";

export interface SearchHit {
  id: string;
  messageId?: string;
  before: string;
  match: string;
  after: string;
  position: number;
}

export function ConversationSearch({
  query,
  hits,
  activeIndex,
  onQueryChange,
  onStep,
  onClose,
  autoFocus,
  className,
  ...props
}: Omit<
  ComponentProps<"div">,
  "children" | "query" | "hits" | "activeIndex" | "onQueryChange" | "onStep" | "onClose" | "autoFocus"
> & {
  query: string;
  hits: readonly SearchHit[];
  activeIndex: number;
  onQueryChange?: (query: string) => void;
  onStep?: (delta: number) => void;
  onClose?: () => void;
  autoFocus?: boolean;
}) {
  const index =
    hits.length === 0
      ? -1
      : Math.min(Math.max(activeIndex, 0), hits.length - 1);
  const active = index === -1 ? undefined : hits[index];

  return (
    <div
      data-slot="conversation-search"
      className={cn("aui-conversation-search", className)}
      {...props}
    >
      <div className="aui-conversation-search__main">
        <div className="aui-conversation-search__bar">
          <SearchIcon className="aui-conversation-search__search-icon" aria-hidden="true" />
          <input
            type="search"
            value={query}
            autoFocus={autoFocus}
            onChange={(event) => onQueryChange?.(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                onStep?.(event.shiftKey ? -1 : 1);
              } else if (event.key === "Escape") {
                event.preventDefault();
                onClose?.();
              }
            }}
            placeholder="Find in conversation"
            aria-label="Find in conversation"
            className="aui-conversation-search__input"
          />
          <span className="aui-conversation-search__count" aria-live="polite">
            {hits.length === 0 ? "0" : `${index + 1}/${hits.length}`}
          </span>
          {onStep && (
            <>
              <button
                type="button"
                aria-label="Previous match"
                disabled={hits.length === 0}
                onClick={() => onStep(-1)}
                className="aui-conversation-search__btn"
              >
                <ChevronUpIcon className="aui-conversation-search__icon" aria-hidden="true" />
              </button>
              <button
                type="button"
                aria-label="Next match"
                disabled={hits.length === 0}
                onClick={() => onStep(1)}
                className="aui-conversation-search__btn"
              >
                <ChevronDownIcon className="aui-conversation-search__icon" aria-hidden="true" />
              </button>
            </>
          )}
          {onClose && (
            <button
              type="button"
              aria-label="Close conversation search"
              onClick={onClose}
              className="aui-conversation-search__btn"
            >
              <XIcon className="aui-conversation-search__icon" aria-hidden="true" />
            </button>
          )}
        </div>

        {active && (
          <div className="aui-conversation-search__preview">
            <span className="aui-conversation-search__context">{active.before}</span>
            <mark className="aui-conversation-search__match">{active.match}</mark>
            <span className="aui-conversation-search__context">{active.after}</span>
          </div>
        )}
      </div>

      <div className="aui-conversation-search__rail" aria-hidden="true">
        {hits.map((hit, i) => (
          <span
            key={hit.id}
            className={cn(
              "aui-conversation-search__tick",
              i === index && "is-active",
            )}
            style={{ top: `${hit.position}%` }}
          />
        ))}
      </div>
    </div>
  );
}
