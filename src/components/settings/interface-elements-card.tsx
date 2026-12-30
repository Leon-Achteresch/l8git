import { useTranslation } from "react-i18next";

import { SettingGroup, SettingSegments, SettingSwitch } from "@/components/settings/setting-row";
import { useTerminalStore } from "@/lib/terminal-store";
import { useUiVisibilityPrefs } from "@/lib/ui-visibility-prefs";
import { useWorkspacePrefs } from "@/lib/workspace-prefs";

export function InterfaceElementsCard() {
  const { t } = useTranslation();
  const showAgentDock = useUiVisibilityPrefs((s) => s.showAgentDock);
  const setShowAgentDock = useUiVisibilityPrefs((s) => s.setShowAgentDock);
  const focusLayout = useWorkspacePrefs((s) => s.shellLayout === "focus");
  const position = useTerminalStore((s) => s.position);
  const setPosition = useTerminalStore((s) => s.setPosition);

  return (
    <SettingGroup title={t("settings.interfaceElementsTitle")}>
      {!focusLayout && (
        <SettingSwitch label={t("settings.dockLabel")} hint={t("settings.dockHint")} checked={showAgentDock} onChange={setShowAgentDock} />
      )}
      <SettingSegments
        label={t("settings.terminalPositionLabel")}
        value={position}
        onChange={setPosition}
        options={[
          { value: "bottom", label: t("settings.terminalPositionBottom") },
          { value: "right", label: t("settings.terminalPositionRight") },
        ]}
      />
    </SettingGroup>
  );
}
