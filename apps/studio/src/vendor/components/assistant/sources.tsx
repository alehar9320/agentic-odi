// vendored: https://r.assistant-ui.com/sources.json — MIT — retrieved 2026-11-26 — local edits: dropped duckDuckGoFaviconUrl for local-first privacy, replaced shadcn Badge and unstyled Tailwind color classes with Studio source-chip classes, dropped lucide-react FileTextIcon dependency, preserved filename/title tooltip support, and replaced useCallback ref mutation with assignRef for React Compiler lint
import {
  forwardRef,
  memo,
  useState,
  type ComponentProps,
  type ForwardedRef,
} from "react";
import { cva, type VariantProps } from "class-variance-authority";
import type { SourceMessagePartComponent } from "@assistant-ui/react";
import { cn } from "@/lib/utils";
import { hostOf, safeHref } from "@/utils/href";

const sourceVariants = cva("source-chip", {
  variants: {
    variant: {
      outline: "",
      secondary: "",
      muted: "",
      ghost: "",
    },
    size: {
      sm: "source-chip--sm",
      default: "",
      lg: "source-chip--lg",
    },
  },
  defaultVariants: {
    variant: "outline",
    size: "default",
  },
});

function assignRef(ref: ForwardedRef<HTMLSpanElement>, el: HTMLImageElement | null) {
  if (typeof ref === "function") {
    return ref(el);
  }
  if (ref) {
    ref.current = el;
  }
}

const SourceIcon = forwardRef<
  HTMLSpanElement,
  ComponentProps<"span"> & {
    url: string;
    faviconUrl?: ((domain: string) => string) | undefined;
  }
>(function SourceIcon({ url, className, faviconUrl, ...props }, ref) {
  const domain = hostOf(url);
  const src =
    domain === undefined || faviconUrl === undefined ? undefined : faviconUrl(domain);
  const [errorSrc, setErrorSrc] = useState<string | undefined>(undefined);
  const hasError = src === undefined || errorSrc === src;
  const imageRef = (el: HTMLImageElement | null) => {
    if (el?.complete && el.naturalWidth === 0) setErrorSrc(src);
    return assignRef(ref, el);
  };

  if (hasError) {
    return (
      <span
        ref={ref}
        aria-hidden
        data-slot="source-icon-fallback"
        className={cn("source-chip__icon", className)}
        {...props}
      >
        {domain?.charAt(0).toUpperCase() || "?"}
      </span>
    );
  }

  return (
    <picture className="contents">
      <img
        data-slot="source-icon"
        src={src}
        alt=""
        className={cn("source-chip__icon", className)}
        onError={() => setErrorSrc(src)}
        {...(props as ComponentProps<"img">)}
        ref={imageRef}
      />
    </picture>
  );
});

function SourceTitle({ className, ...props }: ComponentProps<"span">) {
  return (
    <span
      data-slot="source-title"
      className={cn("source-chip__title", className)}
      {...props}
    />
  );
}

export type SourceProps = ComponentProps<"a"> & VariantProps<typeof sourceVariants>;

function Source({
  className,
  variant,
  size,
  target = "_blank",
  rel = "noopener noreferrer",
  ...props
}: SourceProps) {
  return (
    <a
      data-slot="source"
      className={cn(sourceVariants({ variant, size }), "source-chip--link", className)}
      target={target}
      rel={rel}
      {...props}
    />
  );
}

const SourcesImpl: SourceMessagePartComponent = (part) => {
  const title = typeof part.title === "string" ? part.title : undefined;
  const filename =
    "filename" in part && typeof part.filename === "string" ? part.filename : undefined;
  if (part.sourceType === "url" && typeof part.url === "string" && part.url) {
    const href = safeHref(part.url);
    const domain = hostOf(part.url);
    const displayTitle = title || domain || part.url;
    const content = (
      <>
        <SourceIcon url={part.url} />
        <SourceTitle>{displayTitle}</SourceTitle>
      </>
    );

    return href ? (
      <Source href={href} title={part.url}>
        {content}
      </Source>
    ) : (
      <span
        data-slot="source"
        className={cn(sourceVariants(), "source-chip--blocked")}
        title={displayTitle}
      >
        {content}
      </span>
    );
  }

  if (part.sourceType === "document") {
    const displayTitle = title || filename || "Source";
    return (
      <span
        data-slot="source"
        className={cn(sourceVariants())}
        title={filename ?? displayTitle}
      >
        <span className="source-chip__label">Source</span>
        <SourceTitle>{displayTitle}</SourceTitle>
      </span>
    );
  }

  return null;
};

const Sources = memo(SourcesImpl) as unknown as SourceMessagePartComponent & {
  Root: typeof Source;
  Icon: typeof SourceIcon;
  Title: typeof SourceTitle;
};

Sources.displayName = "Sources";
Sources.Root = Source;
Sources.Icon = SourceIcon;
Sources.Title = SourceTitle;

export { Sources, Source, SourceIcon, SourceTitle, sourceVariants };
