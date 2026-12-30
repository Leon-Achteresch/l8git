import { useTranslation } from "react-i18next";

import { SettingGroup, SettingSelect, SettingSegments } from "@/components/settings/setting-row";
import { useSidebarPrefs } from "@/lib/sidebar-prefs";
import { SHELL_LAYOUTS, useWorkspacePrefs } from "@/lib/workspace-prefs";

export function LayoutPrefsCard() {
  const { t } = useTranslation();
  const shellLayout = useWorkspacePrefs((s) => s.shellLayout);
  const setShellLayout = useWorkspacePrefs((s) => s.setShellLayout);
  const density = useWorkspacePrefs((s) => s.uiDensity);
  const setDensity = useWorkspacePrefs((s) => s.setUiDensity);

  return (
    <SettingGroup title={t("audit.layout")}>
      <SettingSelect
        label={t("shellLayout.title")}
        hint={t(`shellLayout.layouts.${shellLayout}.desc`)}
        value={shellLayout}
        onChange={setShellLayout}
        options={SHELL_LAYOUTS.map((id) => ({ value: id, label: t(`shellLayout.layouts.${id}.name`) }))}
      />
      <SettingSegments
        label={t("audit.density")}
        value={density}
        onChange={(next) => {
          setDensity(next);
          useSidebarPrefs.getState().setTabSize(next === "compact" ? "compact" : "normal");
        }}
        options={[
          { value: "comfortable", label: t("audit.comfortable") },
          { value: "compact", label: t("audit.compact") },
        ]}
      />
    </SettingGroup>
  );
}
