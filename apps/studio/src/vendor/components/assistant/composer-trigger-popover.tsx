// vendored: https://r.assistant-ui.com/composer-trigger-popover.json — MIT — retrieved 2026-11-27 — local edits: replaced shadcn/Tailwind popover utility classes and lucide-react icons with Studio .aui-composer-trigger-popover classes and inline glyphs, and removed render-time ref warning so React Compiler ESLint stays clean
import { memo, type ComponentPropsWithoutRef, type FC } from "react";
import {
  ComposerPrimitive,
  defaultDirectiveFormatter,
  type DirectiveFormatter,
  type TriggerItem,
} from "@assistant-ui/react";
import { cn } from "@/lib/utils";

type IconComponent = FC<{ className?: string }>;

type DirectiveBehaviorProps = {
  formatter?: DirectiveFormatter | undefined;
  onInserted?: ((item: TriggerItem) => void) | undefined;
};

type ActionBehaviorProps = {
  formatter?: DirectiveFormatter | undefined;
  onExecute: (item: TriggerItem) => void;
  removeOnExecute?: boolean | undefined;
};

type ComposerTriggerPopoverBaseProps = Omit<
  ComponentPropsWithoutRef<typeof ComposerPrimitive.TriggerPopover>,
  "children"
> & {
  iconMap?: Record<string, IconComponent>;
  fallbackIcon?: IconComponent;
  backLabel?: string;
  emptyCategoriesLabel?: string;
  emptyItemsLabel?: string;
  loadingLabel?: string;
};

type ComposerTriggerPopoverProps = ComposerTriggerPopoverBaseProps &
  (
    | {
        directive: DirectiveBehaviorProps;
        action?: never;
      }
    | {
        action: ActionBehaviorProps;
        directive?: never;
      }
  );

const DefaultTriggerIcon: IconComponent = ({ className }) => (
  <span className={cn("aui-trigger-glyph", className)} aria-hidden="true">
    @
  </span>
);

function resolveIcon(
  iconKey: string | undefined,
  iconMap: Record<string, IconComponent> | undefined,
  fallback: IconComponent,
): IconComponent {
  if (iconKey && iconMap?.[iconKey]) return iconMap[iconKey]!;
  return fallback;
}

const Categories: FC<{
  iconMap: Record<string, IconComponent> | undefined;
  fallbackIcon: IconComponent;
  emptyLabel: string;
}> = ({ iconMap, fallbackIcon, emptyLabel }) => (
  <ComposerPrimitive.TriggerPopoverCategories>
    {(categories) => (
      <div
        data-slot="composer-trigger-popover-categories"
        className="aui-trigger-categories"
      >
        {categories.map((cat) => {
          const Icon = resolveIcon(cat.id, iconMap, fallbackIcon);
          return (
            <ComposerPrimitive.TriggerPopoverCategoryItem
              key={cat.id}
              categoryId={cat.id}
              className="aui-trigger-category"
            >
              <span className="aui-trigger-item__title">
                <Icon className="aui-trigger-item__icon" />
                {cat.label}
              </span>
              <span aria-hidden="true">›</span>
            </ComposerPrimitive.TriggerPopoverCategoryItem>
          );
        })}
        {categories.length === 0 && (
          <div className="aui-trigger-empty">{emptyLabel}</div>
        )}
      </div>
    )}
  </ComposerPrimitive.TriggerPopoverCategories>
);

const Items: FC<{
  iconMap: Record<string, IconComponent> | undefined;
  fallbackIcon: IconComponent;
  backLabel: string;
  emptyLabel: string;
  loadingLabel: string;
  isLoading: boolean;
}> = ({ iconMap, fallbackIcon, backLabel, emptyLabel, loadingLabel, isLoading }) => (
  <ComposerPrimitive.TriggerPopoverItems>
    {(items) => (
      <div data-slot="composer-trigger-popover-items" className="aui-trigger-items">
        <ComposerPrimitive.TriggerPopoverBack className="aui-trigger-back">
          <span aria-hidden="true">‹</span>
          {backLabel}
        </ComposerPrimitive.TriggerPopoverBack>

        <div className="aui-trigger-list">
          {items.map((item, index) => {
            const iconKey =
              typeof item.metadata?.icon === "string"
                ? item.metadata.icon
                : undefined;
            const Icon = resolveIcon(iconKey, iconMap, fallbackIcon);
            return (
              <ComposerPrimitive.TriggerPopoverItem
                key={item.id}
                item={item}
                index={index}
                className="aui-trigger-item"
              >
                <span className="aui-trigger-item__title">
                  <Icon className="aui-trigger-item__icon" />
                  <span>{item.label}</span>
                  <span className="aui-trigger-item__id">{item.id}</span>
                </span>
                {item.description && (
                  <span className="aui-trigger-item__desc">{item.description}</span>
                )}
              </ComposerPrimitive.TriggerPopoverItem>
            );
          })}
          {items.length === 0 && (
            <div className="aui-trigger-empty">
              {isLoading ? loadingLabel : emptyLabel}
            </div>
          )}
        </div>
      </div>
    )}
  </ComposerPrimitive.TriggerPopoverItems>
);

const ComposerTriggerPopoverImpl: FC<ComposerTriggerPopoverProps> = ({
  iconMap,
  fallbackIcon = DefaultTriggerIcon,
  backLabel = "Back",
  emptyCategoriesLabel = "No items available",
  emptyItemsLabel = "No matching items",
  loadingLabel = "Loading…",
  isLoading = false,
  className,
  directive,
  action,
  ...props
}) => (
  <ComposerPrimitive.TriggerPopover
    data-slot="composer-trigger-popover"
    className={cn("aui-composer-trigger-popover", className)}
    isLoading={isLoading}
    {...props}
  >
    {directive ? (
      <ComposerPrimitive.TriggerPopover.Directive
        formatter={directive.formatter ?? defaultDirectiveFormatter}
        onInserted={directive.onInserted}
      />
    ) : action ? (
      <ComposerPrimitive.TriggerPopover.Action
        formatter={action.formatter ?? defaultDirectiveFormatter}
        onExecute={action.onExecute}
        removeOnExecute={action.removeOnExecute}
      />
    ) : null}
    <Categories
      iconMap={iconMap}
      fallbackIcon={fallbackIcon}
      emptyLabel={emptyCategoriesLabel}
    />
    <Items
      iconMap={iconMap}
      fallbackIcon={fallbackIcon}
      backLabel={backLabel}
      emptyLabel={emptyItemsLabel}
      loadingLabel={loadingLabel}
      isLoading={isLoading}
    />
  </ComposerPrimitive.TriggerPopover>
);
ComposerTriggerPopoverImpl.displayName = "ComposerTriggerPopover";

export const ComposerTriggerPopover = memo(
  ComposerTriggerPopoverImpl,
) as FC<ComposerTriggerPopoverProps>;
