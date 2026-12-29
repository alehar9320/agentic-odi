import { createElement } from "react";
import type { ComponentPropsWithoutRef, ElementType, JSX, ReactNode } from "react";
import {
  memoizeMarkdownComponents,
  useIsMarkdownCodeBlock,
  type MarkdownTextPrimitiveProps,
} from "@assistant-ui/react-markdown";
import ReactMarkdown, { type Components, type ExtraProps } from "react-markdown";
import remarkGfm from "remark-gfm";

import { hideMarkers } from "../../assistant/claims";
import { isSafeHref } from "../../lib/safeHref";
import { CodeHeader } from "../../vendor/components/assistant/code-header";

/**
 * Markdown rendering, owned by `react-markdown` + `remark-gfm`.
 *
 * This replaced a hand-written 169-line subset (#394). The product's class
 * vocabulary lives in one shared map so prose, reasoning, brief, setup, and
 * intro surfaces read the same. Raw HTML stays inert: `react-markdown` turns a
 * raw node into text, and the link override refuses unsafe protocols.
 */

type TagProps<Tag extends keyof JSX.IntrinsicElements> = ComponentPropsWithoutRef<Tag> &
  ExtraProps;

/**
 * One element of the class vocabulary. `node` is react-markdown's hast node:
 * it carries the source position, not an attribute, so it is dropped before
 * the props reach the DOM.
 */
function mdElement<Tag extends keyof JSX.IntrinsicElements>(Tag: Tag, className: string) {
  return function MdElement({ node, ...props }: TagProps<Tag>) {
    void node;
    return createElement(Tag as ElementType, { className, ...props });
  };
}

function MarkdownLink({ node, href, children, ...rest }: TagProps<"a">) {
  void node;
  const safe = isSafeHref(href);
  if (!safe) {
    return <span>{children}</span>;
  }
  return (
    <a href={href} target="_blank" rel="noreferrer noopener" {...rest}>
      {children}
    </a>
  );
}

/** GFM tables are wrapped so a wide table scrolls instead of widening a reply. */
function MarkdownTable({ node, children, ...rest }: TagProps<"table">) {
  void node;
  return (
    <div className="md-table-wrap">
      <table className="md-table" {...rest}>
        {children}
      </table>
    </div>
  );
}

/** Distinguishes inline `code` from fenced code blocks inside `MarkdownTextPrimitive`. */
function MarkdownCode({ node, className, ...props }: TagProps<"code">) {
  void node;
  const isCodeBlock = useIsMarkdownCodeBlock();
  const variant = isCodeBlock ? "md-code md-code--block" : "md-code md-code--inline";
  return <code className={className ? `${variant} ${className}` : variant} {...props} />;
}

const baseComponents = {
  p: mdElement("p", "md-paragraph"),
  h1: mdElement("h1", "md-heading"),
  h2: mdElement("h2", "md-heading"),
  h3: mdElement("h3", "md-heading"),
  h4: mdElement("h4", "md-heading"),
  h5: mdElement("h5", "md-heading"),
  h6: mdElement("h6", "md-heading"),
  ul: mdElement("ul", "md-list"),
  ol: mdElement("ol", "md-list"),
  pre: mdElement("pre", "md-pre"),
  blockquote: mdElement("blockquote", "md-quote"),
  hr: mdElement("hr", "md-rule"),
  table: MarkdownTable,
  a: MarkdownLink,
};

/** The one class vocabulary every markdown surface renders through. */
export const mdComponents: Components = {
  ...baseComponents,
  code: mdElement("code", "md-code"),
};

/**
 * Memoized component map for `MarkdownTextPrimitive`, adding `CodeHeader` and
 * inline-vs-block code separation so streaming prose does not re-parse settled
 * blocks.
 */
export const mdPrimitiveComponents: NonNullable<MarkdownTextPrimitiveProps["components"]> =
  memoizeMarkdownComponents({
    ...baseComponents,
    code: MarkdownCode,
    CodeHeader,
  });

export const mdRemarkPlugins = [remarkGfm];

/**
 * A standalone string of markdown. `hideMarkers` is applied here so no caller
 * has to remember it: a claim marker is syntax, never prose.
 */
/** The markdown a mid-line segment can carry without breaking its flow. */
const INLINE_ELEMENTS = ["p", "strong", "em", "del", "code", "a", "br", "span", "img"];

export function InlineMarkdown({ text }: { text: string }): ReactNode {
  const clean = hideMarkers(text);
  // Multi-line segments around a mention may carry lists, headings, or
  // separate paragraphs; render them as block markdown so structure survives.
  if (clean.includes("\n")) {
    return <Markdown source={clean} />;
  }
  const leadingSpace = clean.match(/^[ \t]+/)?.[0] ?? "";
  const trailingSpace = clean.match(/[ \t]+$/)?.[0] ?? "";
  const trimmed = clean.trim();
  if (!trimmed) {
    return clean;
  }
  // One segment of a larger line: a paragraph is unwrapped so the caller's
  // text keeps its own flow while surrounding spaces stay intact next to chips.
  return (
    <>
      {leadingSpace}
      <ReactMarkdown
        remarkPlugins={mdRemarkPlugins}
        components={{ ...mdComponents, p: ({ children }) => <>{children}</> }}
        allowedElements={INLINE_ELEMENTS}
        unwrapDisallowed
      >
        {trimmed}
      </ReactMarkdown>
      {trailingSpace}
    </>
  );
}

export function Markdown({ source }: { source: string }): ReactNode {
  // An empty part is not a paragraph. Rendering one leaves an empty paragraph
  // in the transcript, which reads as a blank reply.
  if (!source.trim()) {
    return null;
  }
  return (
    <div className="md">
      <ReactMarkdown remarkPlugins={mdRemarkPlugins} components={mdComponents}>
        {hideMarkers(source)}
      </ReactMarkdown>
    </div>
  );
}
