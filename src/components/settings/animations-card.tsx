import { useTranslation } from "react-i18next";

import { SettingGroup, SettingSwitch } from "@/components/settings/setting-row";
import { useAnimationPrefs } from "@/lib/animation-prefs";

export function AnimationsCard() {
  const { t } = useTranslation();
  const enabled = useAnimationPrefs((s) => s.animationsEnabled);
  const setEnabled = useAnimationPrefs((s) => s.setAnimationsEnabled);

  return (
    <SettingGroup>
      <SettingSwitch label={t("animations.enableLabel")} hint={t("animations.enableHint")} checked={enabled} onChange={setEnabled} />
    </SettingGroup>
  );
}
