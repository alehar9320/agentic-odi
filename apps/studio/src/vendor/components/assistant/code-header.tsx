// vendored: https://r.assistant-ui.com/markdown-text.json — MIT — retrieved 2026-11-26 from the assistant-ui registry — local edits: extracted only the CodeHeader component because Markdown.tsx owns the remaining markdown elements; replaced TooltipIconButton with a plain button using lucide-react icons and @/hooks/use-copy-to-clipboard; replaced shadcn/tw-animate-css classes with Studio md-code-header classes so it styles via theme.css; scoped the copied confirmation to the code value that was copied so a streaming block can still be copied again once more tokens arrive.

import type { CodeHeaderProps } from "@assistant-ui/react-markdown";
import { CheckIcon, CopyIcon } from "lucide-react";
import { type FC, useState } from "react";

import { useCopyToClipboard } from "@/hooks/use-copy-to-clipboard";

/**
 * Header rendered above fenced code blocks by `MarkdownTextPrimitive`, showing
 * the fence language and a one-click copy button with copied confirmation.
 */
export const CodeHeader: FC<CodeHeaderProps> = ({ language, code }) => {
  const { isCopied, copyToClipboard } = useCopyToClipboard();
  const [copiedCode, setCopiedCode] = useState<string | null>(null);

  // A streaming block keeps growing, so the confirmation only covers the exact
  // text that was copied. `isCopied` owns the three-second window; comparing
  // the value keeps a grown block copyable straight away.
  const hasCopiedCurrentCode = isCopied && copiedCode === code;

  const onCopy = () => {
    if (!code || hasCopiedCurrentCode) {
      return;
    }
    setCopiedCode(code);
    copyToClipboard(code);
  };

  return (
    <div className="md-code-header" data-aui-quote-selectable="false">
      <span className="md-code-header__lang">{language || "code"}</span>
      <button
        type="button"
        className="md-code-header__copy"
        aria-label={hasCopiedCurrentCode ? "Code copied" : "Copy code"}
        onClick={onCopy}
      >
        {hasCopiedCurrentCode ? (
          <CheckIcon size={13} aria-hidden="true" />
        ) : (
          <CopyIcon size={13} aria-hidden="true" />
        )}
        <span>{hasCopiedCurrentCode ? "Copied" : "Copy"}</span>
      </button>
    </div>
  );
};
