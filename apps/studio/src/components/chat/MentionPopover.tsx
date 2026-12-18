import { useCanvasMentionAdapter } from "../../assistant/mentions";
import { useStudio } from "../../state/StudioContext";
import { ComposerTriggerPopover } from "../../vendor/components/assistant/composer-trigger-popover";

/** The `@` record picker, loaded with the popover only once the composer has text. */
export function MentionPopover() {
  const { canvas } = useStudio();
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
