import {
  Menu,
  MenuContent,
  MenuItem,
  MenuItemIcon,
  MenuSeparator,
  MenuTrigger,
} from "@ui-sdk/react/menu";

import { useStudio } from "../../state/StudioContext";
import type { WorkspacePanelId } from "../../types";
import { ChevronDownIcon } from "../icons";
import { SETTINGS_PANEL, WORKSPACE_PANELS, findPanel } from "../workspace/panels";

export function ViewsMenu() {
  const { activePanel, openPanel } = useStudio();
  const activeLabel = activePanel ? findPanel(activePanel).label : "Views";

  return (
    <Menu onAction={(value) => openPanel(value as WorkspacePanelId)}>
      <MenuTrigger className={`views-menu__trigger${activePanel ? " is-active" : ""}`}>
        <span>{activeLabel}</span>
        <ChevronDownIcon size={14} />
      </MenuTrigger>
      <MenuContent className="views-menu__content" align="end" sideOffset={6}>
        {WORKSPACE_PANELS.map((panel) => (
          <MenuItem
            key={panel.id}
            value={panel.id}
            className="views-menu__item"
            data-active={activePanel === panel.id ? "" : undefined}
            aria-current={activePanel === panel.id ? "true" : undefined}
          >
            <MenuItemIcon className="views-menu__icon">{panel.icon}</MenuItemIcon>
            <span>{panel.label}</span>
          </MenuItem>
        ))}
        <MenuSeparator className="views-menu__separator" />
        <MenuItem
          key={SETTINGS_PANEL.id}
          value={SETTINGS_PANEL.id}
          className="views-menu__item"
          data-active={activePanel === SETTINGS_PANEL.id ? "" : undefined}
          aria-current={activePanel === SETTINGS_PANEL.id ? "true" : undefined}
        >
          <MenuItemIcon className="views-menu__icon">{SETTINGS_PANEL.icon}</MenuItemIcon>
          <span>{SETTINGS_PANEL.label}</span>
        </MenuItem>
      </MenuContent>
    </Menu>
  );
}
