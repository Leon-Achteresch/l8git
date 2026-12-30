import { useTranslation } from "react-i18next";

import { SettingGroup, SettingRow, SettingSwitch } from "@/components/settings/setting-row";
import { Slider } from "@/components/ui/slider";
import { MAX_STALE_DAYS, MIN_STALE_DAYS } from "@/lib/branch-cleanup";
import { useBranchCleanupPrefs } from "@/lib/branch-cleanup-prefs";

export function BranchCleanupCard() {
  const { t } = useTranslation();
  const staleDays = useBranchCleanupPrefs((s) => s.staleDays);
  const setStaleDays = useBranchCleanupPrefs((s) => s.setStaleDays);
  const hintOnRepoOpen = useBranchCleanupPrefs((s) => s.hintOnRepoOpen);
  const setHintOnRepoOpen = useBranchCleanupPrefs((s) => s.setHintOnRepoOpen);

  return (
    <SettingGroup title={t("branchCleanup.settingsTitle")}>
      <SettingRow label={t("branchCleanup.staleDaysLabel")} hint={t("branchCleanup.staleDaysHint")} labelId="stale-days">
        <Slider
          aria-labelledby="stale-days"
          min={MIN_STALE_DAYS}
          max={MAX_STALE_DAYS}
          step={1}
          value={[staleDays]}
          onValueChange={([value]: number[]) => setStaleDays(value)}
          className="w-32"
        />
        <span className="w-16 text-right text-xs tabular-nums text-muted-foreground">
          {t("branchCleanup.daysValue", { count: staleDays })}
        </span>
      </SettingRow>
      <SettingSwitch
        label={t("branchCleanup.hintLabel")}
        hint={t("branchCleanup.hintHint")}
        checked={hintOnRepoOpen}
        onChange={setHintOnRepoOpen}
      />
    </SettingGroup>
  );
}
