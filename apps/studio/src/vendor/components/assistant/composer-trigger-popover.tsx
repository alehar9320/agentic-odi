// vendored: https://r.assistant-ui.com/composer-trigger-popover.json — MIT — retrieved 2026-11-27 — local edits: kept only the directive popover with flat items and an @ glyph; dropped categories, back, loading, action mode and icon map; replaced shadcn/Tailwind utility classes with Studio .aui-composer-trigger-popover classes
import { memo, type ComponentPropsWithoutRef, type FC } from "react";
import {
  ComposerPrimitive,
  type DirectiveFormatter,
  type TriggerItem,
} from "@assistant-ui/react";

const DefaultTriggerIcon: FC = () => (
  <span className="aui-trigger-glyph" aria-hidden="true">
    @
  </span>
);

const Items: FC<{ emptyLabel: string }> = ({ emptyLabel }) => (
  <ComposerPrimitive.TriggerPopoverItems>
    {(items) => (
      <div data-slot="composer-trigger-popover-items" className="aui-trigger-items">
        <div className="aui-trigger-list">
          {items.map((item, index) => (
            <ComposerPrimitive.TriggerPopoverItem
              key={item.id}
              item={item}
              index={index}
              className="aui-trigger-item"
            >
              <span className="aui-trigger-item__title">
                <DefaultTriggerIcon />
                <span>{item.label}</span>
                <span className="aui-trigger-item__id">{item.id}</span>
              </span>
              {item.description && (
                <span className="aui-trigger-item__desc">{item.description}</span>
              )}
            </ComposerPrimitive.TriggerPopoverItem>
          ))}
          {items.length === 0 && <div className="aui-trigger-empty">{emptyLabel}</div>}
        </div>
      </div>
    )}
  </ComposerPrimitive.TriggerPopoverItems>
);

type ComposerTriggerPopoverProps = Omit<
  ComponentPropsWithoutRef<typeof ComposerPrimitive.TriggerPopover>,
  "children"
> & {
  directive: {
    formatter: DirectiveFormatter;
    onInserted?: (item: TriggerItem) => void;
  };
  emptyItemsLabel?: string;
};

const ComposerTriggerPopoverImpl: FC<ComposerTriggerPopoverProps> = ({
  emptyItemsLabel = "No matching items",
  directive,
  ...props
}) => (
  <ComposerPrimitive.TriggerPopover
    data-slot="composer-trigger-popover"
    className="aui-composer-trigger-popover"
    {...props}
  >
    <ComposerPrimitive.TriggerPopover.Directive
      formatter={directive.formatter}
      onInserted={directive.onInserted}
    />
    <Items emptyLabel={emptyItemsLabel} />
  </ComposerPrimitive.TriggerPopover>
);
ComposerTriggerPopoverImpl.displayName = "ComposerTriggerPopover";

export const ComposerTriggerPopover = memo(
  ComposerTriggerPopoverImpl,
) as FC<ComposerTriggerPopoverProps>;
