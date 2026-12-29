import { useState } from "react";
import { Popover } from "radix-ui";

import { browserLlmRouter } from "../../bff/chat/localRouter";
import { useLocalLlmRouter } from "../../hooks/useLocalLlmRouter";
import { useStudio } from "../../state/StudioContext";

function SignalBars({ level }: { level: 1 | 2 | 3 }) {
  return (
    <svg
      className="local-ai-bars"
      width="12"
      height="10"
      viewBox="0 0 12 10"
      fill="none"
      aria-hidden="true"
    >
      <rect
        x="1"
        y="6"
        width="2"
        height="3"
        rx="0.5"
        fill="currentColor"
        opacity={level >= 1 ? 1 : 0.25}
      />
      <rect
        x="5"
        y="3.5"
        width="2"
        height="5.5"
        rx="0.5"
        fill="currentColor"
        opacity={level >= 2 ? 1 : 0.25}
      />
      <rect
        x="9"
        y="1"
        width="2"
        height="8"
        rx="0.5"
        fill="currentColor"
        opacity={level >= 3 ? 1 : 0.25}
      />
    </svg>
  );
}

export function LocalIntelligenceStatus() {
  const { openPanel } = useStudio();
  const snap = useLocalLlmRouter();
  const [popoverOpen, setPopoverOpen] = useState(false);
  // Mount the popover on its first open and keep it mounted afterwards: the
  // Radix root owns the trigger ref, so unmounting it on close hands focus
  // nowhere. Before the first open there is no focus to restore, and an
  // always-mounted root re-attaches its anchor on every health-poll commit,
  // which costs the composer a second render it does not budget for (#502).
  const [popoverMounted, setPopoverMounted] = useState(false);

  const isDownloading = snap.warmup.phase === "downloading";
  const pct = Math.round(snap.warmup.progress * 100);
  const triggerText = isDownloading
    ? `${snap.shortLabel} · Warming AI ${pct}%`
    : snap.shortLabel;
  const triggerClass = `composer__status local-ai-pill${snap.level === 1 ? " is-offline" : ""}`;

  if (!popoverMounted) {
    return (
      <button
        type="button"
        className={triggerClass}
        aria-live="polite"
        aria-haspopup="dialog"
        aria-expanded={false}
        onClick={() => {
          setPopoverMounted(true);
          setPopoverOpen(true);
          void browserLlmRouter.probeIdle?.();
        }}
      >
        <SignalBars level={snap.level} />
        <span>{triggerText}</span>
      </button>
    );
  }

  return (
    <Popover.Root
      open={popoverOpen}
      onOpenChange={(open) => {
        setPopoverOpen(open);
        if (open) {
          void browserLlmRouter.probeIdle?.();
        }
      }}
    >
      <Popover.Trigger asChild>
        <button type="button" className={triggerClass} aria-live="polite">
          <SignalBars level={snap.level} />
          <span>{triggerText}</span>
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          className="local-ai-popover"
          side="top"
          align="end"
          sideOffset={8}
        >
          <div className="local-ai-popover__head">
            <SignalBars level={snap.level} />
            <strong>{snap.shortLabel}</strong>
          </div>
          <p className="local-ai-popover__copy">{snap.expectation}</p>

          {isDownloading ? (
            <div className="local-ai-popover__progress">
              <div
                className="local-ai-popover__bar"
                role="progressbar"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={pct}
              >
                <div
                  className="local-ai-popover__bar-fill"
                  style={{ width: `${pct}%` }}
                />
              </div>
              <button
                type="button"
                className="quiet-action"
                onClick={() => browserLlmRouter.setAutoWarmup(false)}
              >
                Pause
              </button>
            </div>
          ) : null}

          {snap.blockReason === "save-data" && snap.level === 1 ? (
            <p className="local-ai-popover__note">
              Data Saver is active, so on-device AI won’t download automatically.
            </p>
          ) : null}

          {snap.warmup.detail && snap.warmup.phase === "unavailable" ? (
            <p className="local-ai-popover__note">{snap.warmup.detail}</p>
          ) : null}

          <div className="local-ai-popover__actions">
            {snap.level === 1 && snap.canWarmStarter && !isDownloading ? (
              <button
                type="button"
                className="quiet-action"
                onClick={() => void browserLlmRouter.warmStarter()}
              >
                Warm up on-device AI (~220 MB)
              </button>
            ) : null}
            {snap.level === 2 &&
            snap.activeTier === "webgpu-starter" &&
            snap.canUpgradeStandard &&
            !isDownloading ? (
              <button
                type="button"
                className="quiet-action"
                onClick={() => void browserLlmRouter.upgradeToStandard()}
              >
                Upgrade to On-device AI+ (~380 MB)
              </button>
            ) : null}
            <button
              type="button"
              className="quiet-action"
              onClick={() => {
                setPopoverOpen(false);
                openPanel("settings");
              }}
            >
              Connect API provider…
            </button>
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
