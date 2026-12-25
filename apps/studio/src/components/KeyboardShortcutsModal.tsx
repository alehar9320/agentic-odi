import { Dialog } from "@/components/ui/dialog";
import { DESKTOP_SHORTCUTS, formatShortcutKeys, isMacPlatform, type ShortcutCategory } from "../lib/shortcuts";

const CATEGORIES: ShortcutCategory[] = ["Navigation", "Conversation", "Workspace"];

interface KeyboardShortcutsModalProps {
  isOpen: boolean;
  onClose: () => void;
}

export function KeyboardShortcutsModal({ isOpen, onClose }: KeyboardShortcutsModalProps) {
  const isMac = isMacPlatform();

  return (
    <Dialog
      open={isOpen}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      title="Keyboard shortcuts"
      footer={
        <button type="button" className="studio-button" onClick={onClose}>
          Done
        </button>
      }
    >
      <p className="shortcuts-modal__description">Navigate Agentic ODI without leaving the keyboard.</p>
      <div className="shortcuts-modal__content">
        {CATEGORIES.map((category) => {
          const categoryShortcuts = DESKTOP_SHORTCUTS.filter((s) => s.category === category);
          if (categoryShortcuts.length === 0) return null;
          const headingId = `shortcut-group-${category.toLowerCase()}`;

          return (
            <section key={category} className="shortcuts-modal__group" aria-labelledby={headingId}>
              <h3 id={headingId} className="shortcuts-modal__heading">
                {category}
              </h3>
              <ul className="shortcuts-modal__list">
                {categoryShortcuts.map((shortcut) => {
                  const formattedKeys = formatShortcutKeys(shortcut.keys, isMac);
                  return (
                    <li key={shortcut.id} className="shortcuts-modal__row">
                      <span className="shortcuts-modal__label">{shortcut.label}</span>
                      <span className="shortcuts-modal__keys">
                        {formattedKeys.map((key, idx) => (
                          <kbd key={idx} className="shortcuts-modal__kbd">
                            {key}
                          </kbd>
                        ))}
                      </span>
                    </li>
                  );
                })}
              </ul>
            </section>
          );
        })}
      </div>
    </Dialog>
  );
}
