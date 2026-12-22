import { capabilityGroup, type Capability } from "../../bff/capabilities/registry";
import { describeCapabilities, type CapabilityWord } from "../../lib/capabilityWording";
import { Dialog } from "../../vendor/components/ui/dialog";
import { StatusDot, type StatusTone } from "../status/StatusDot";

function toneFor(word: CapabilityWord): StatusTone {
  if (word === "Works here") return "ok";
  if (word === "Needs the local service") return "warn";
  if (word === "Needs a model") return "busy";
  return "unknown";
}

interface CapabilityPopoverProps {
  capabilities: Capability[];
  checkedAt: string | null;
  isOpen: boolean;
  onClose: () => void;
  onOpenSettings: () => void;
  onStartLocalService: () => void;
  onRecheck: () => void;
}

/**
 * The answer behind the bar's quiet control. The shared Dialog primitive owns
 * the focus trap, Escape, the close button, and returning focus to the pill, so
 * this component only renders the capability rows and the footer actions.
 */
export function CapabilityPopover({
  capabilities,
  checkedAt,
  isOpen,
  onClose,
  onOpenSettings,
  onStartLocalService,
  onRecheck,
}: CapabilityPopoverProps) {
  const rows = describeCapabilities(capabilities);
  // A sidecar that answered is a sidecar that is running; only offer to start
  // one when the probes say it is not there. An empty list is "not checked
  // yet", which is not the same as "down" — offer Settings either way.
  const sidecarDown =
    capabilities.length > 0 &&
    capabilities.some(
      (capability) =>
        capabilityGroup(capability.id) === "sidecar" && capability.status === "unavailable",
    );

  function openSettings() {
    onClose();
    onOpenSettings();
  }

  function startLocalService() {
    onClose();
    onStartLocalService();
  }

  return (
    <Dialog
      open={isOpen}
      onOpenChange={(next) => {
        if (!next) {
          onClose();
        }
      }}
      title="What works here"
      footer={
        <>
          {sidecarDown ? (
            <button
              type="button"
              className="capability-popover__action"
              onClick={startLocalService}
            >
              Start the local service
            </button>
          ) : (
            <button
              type="button"
              className="capability-popover__action capability-popover__action--ghost"
              onClick={onRecheck}
            >
              Recheck
            </button>
          )}
          <button
            type="button"
            className="capability-popover__action capability-popover__action--ghost"
            onClick={openSettings}
          >
            Open Settings
          </button>
        </>
      }
    >
      <p className="capability-popover__subtitle">
        {checkedAt ? "Checked just now." : "Not checked yet — nothing below is a guess."}
      </p>
      <div className="capability-popover__body">
        {rows.length === 0 ? (
          <p className="capability-popover__empty">
            Nothing has been checked yet. Open Settings to run the probes.
          </p>
        ) : (
          <ul className="capability-popover__list">
            {rows.map((row) => (
              <li key={row.id} className="capability-popover__row">
                <div className="capability-popover__word">
                  <StatusDot tone={toneFor(row.word)} />
                  <span className="capability-popover__label">{row.label}</span>
                </div>
                <p className="capability-popover__description">{row.description}</p>
                <p className="capability-popover__state">{row.word}</p>
                {row.reason ? (
                  <p className="capability-popover__reason">{row.reason}</p>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </div>
    </Dialog>
  );
}
