import {
  Menu,
  MenuContent,
  MenuItem,
  MenuSeparator,
  MenuTrigger,
} from "@ui-sdk/react/menu";

import { versionLabel } from "../../lib/brand";
import { reloadForUpdate, useAppUpdate } from "../../lib/swUpdate";
import { useStudio } from "../../state/StudioContext";
import {
  indicatorView,
  useUpdateServiceOptional,
  useUpdateSnapshotOptional,
} from "../../updater";
import type { UpdateSnapshot } from "../../updater/types";
import { BellIcon } from "../icons";

export type UpdateIndicatorModel =
  | { source: "desktop"; kind: "ready"; version: string; pendingInstall: boolean }
  | { source: "desktop"; kind: "installing"; version: string }
  | { source: "desktop"; kind: "error"; version: string; error: string | null }
  | { source: "web"; kind: "ready" };

export function selectUpdateIndicator(
  desktop: UpdateSnapshot | null,
  webReady: boolean,
): UpdateIndicatorModel | null {
  const desktopView = desktop ? indicatorView(desktop) : null;
  if (desktopView) {
    if (desktopView.kind === "ready") {
      return {
        source: "desktop",
        kind: "ready",
        version: desktopView.version,
        pendingInstall: desktopView.pendingInstall,
      };
    }
    if (desktopView.kind === "installing") {
      return {
        source: "desktop",
        kind: "installing",
        version: desktopView.version,
      };
    }
    return {
      source: "desktop",
      kind: "error",
      version: desktopView.version,
      error: desktopView.error,
    };
  }
  if (webReady) {
    return { source: "web", kind: "ready" };
  }
  return null;
}

export function UpdateIndicator() {
  const { openPanel } = useStudio();
  const appUpdate = useAppUpdate();
  const desktopSnapshot = useUpdateSnapshotOptional();
  const updateService = useUpdateServiceOptional();

  const model = selectUpdateIndicator(desktopSnapshot, appUpdate.ready);
  if (!model) {
    return null;
  }

  const triggerLabel =
    model.source === "web"
      ? "Update available"
      : model.kind === "installing"
        ? "Installing update"
        : model.kind === "error"
          ? "Update needs attention"
          : `Update available (${versionLabel(model.version)})`;

  const headerTitle =
    model.source === "web"
      ? "Update ready"
      : model.kind === "installing"
        ? `Installing ${versionLabel(model.version)}`
        : model.kind === "error"
          ? "Update didn't finish"
          : `${versionLabel(model.version)} ready`;

  const headerDetail =
    model.source === "web"
      ? "Refresh to load the latest version."
      : model.kind === "installing"
        ? "One moment."
        : model.kind === "error"
          ? model.error ?? "Try again in a moment."
          : model.pendingInstall
            ? "Updating closes and reopens Studio."
            : "Restart to apply, or it updates on next launch.";

  function handleAction(value: string) {
    if (value === "apply") {
      if (model?.source === "web") {
        reloadForUpdate();
      } else {
        void updateService?.installAndRestart();
      }
    } else if (value === "retry") {
      void updateService?.retry();
    } else if (value === "settings") {
      openPanel("settings");
    }
  }

  return (
    <Menu onAction={handleAction}>
      <MenuTrigger
        className="icon-button update-indicator__trigger"
        aria-label={triggerLabel}
        title={triggerLabel}
      >
        <BellIcon size={16} />
        <span
          className={`update-indicator__dot${model.kind === "error" ? " is-error" : ""}`}
          aria-hidden="true"
        />
      </MenuTrigger>
      <MenuContent
        className="views-menu__content update-indicator__content"
        align="end"
        sideOffset={6}
      >
        <div className="update-indicator__header">
          <p className="update-indicator__title">{headerTitle}</p>
          <p className="update-indicator__detail">{headerDetail}</p>
        </div>

        {model.source === "web" && (
          <MenuItem value="apply" className="views-menu__item">
            Refresh now
          </MenuItem>
        )}

        {model.source === "desktop" && model.kind === "ready" && (
          <>
            <MenuItem value="apply" className="views-menu__item">
              {model.pendingInstall ? "Update & restart" : "Restart now"}
            </MenuItem>
            <MenuSeparator className="views-menu__separator" />
            <MenuItem value="settings" className="views-menu__item">
              Update settings
            </MenuItem>
          </>
        )}

        {model.source === "desktop" && model.kind === "installing" && (
          <MenuItem value="installing" className="views-menu__item" disabled>
            Installing…
          </MenuItem>
        )}

        {model.source === "desktop" && model.kind === "error" && (
          <>
            <MenuItem value="retry" className="views-menu__item">
              Try again
            </MenuItem>
            <MenuItem value="settings" className="views-menu__item">
              Update settings
            </MenuItem>
          </>
        )}
      </MenuContent>
    </Menu>
  );
}
