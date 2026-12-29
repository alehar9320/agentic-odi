import { useCanvasMentionAdapter } from "../../assistant/mentions";
import { useCanvasState } from "../../state/canvas/CanvasContext";
import { ComposerTriggerPopover } from "../../vendor/components/assistant/composer-trigger-popover";

/** The `@` record picker, loaded with the popover only once the composer has text. */
export function MentionPopover() {
  const { canvas } = useCanvasState();
  const mention = useCanvasMentionAdapter(canvas);
  return (
    <ComposerTriggerPopover
      char="@"
      aria-label="Mention a studio record"
      emptyItemsLabel="No matching records"
      {...mention}
    />
  );
}
