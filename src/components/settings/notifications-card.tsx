import { SettingGroup, SettingRow, SettingSwitch } from "@/components/settings/setting-row";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { useGithubWorkspace } from "@/lib/github-expansion/store";
import {
  NOTIFICATION_KINDS,
  ensureNotificationPermission,
  refreshNotificationPermission,
  useNotificationPermission,
  useNotificationPrefs,
  type NotificationKind,
} from "@/lib/notifications";
import { useEffect } from "react";
import { useTranslation } from "react-i18next";

const KIND_LABELS: Record<NotificationKind, { label: string; hint: string }> = {
  ciFailed: { label: "notifications.kindCiFailedLabel", hint: "notifications.kindCiFailedHint" },
  reviewRequested: {
    label: "notifications.kindReviewRequestedLabel",
    hint: "notifications.kindReviewRequestedHint",
  },
  agentTurn: {
    label: "notifications.kindAgentTurnLabel",
    hint: "notifications.kindAgentTurnHint",
  },
  remoteOpDone: {
    label: "notifications.kindRemoteOpDoneLabel",
    hint: "notifications.kindRemoteOpDoneHint",
  },
  checkReminder: {
    label: "notifications.kindCheckReminderLabel",
    hint: "notifications.kindCheckReminderHint",
  },
};

export function NotificationsCard() {
  const { t } = useTranslation();
  const enabled = useNotificationPrefs((s) => s.enabled);
  const kinds = useNotificationPrefs((s) => s.kinds);
  const setEnabled = useNotificationPrefs((s) => s.setEnabled);
  const setKind = useNotificationPrefs((s) => s.setKind);
  const permission = useNotificationPermission((s) => s.status);

  useEffect(() => {
    void refreshNotificationPermission();
  }, []);

  const permissionText =
    permission === "granted"
      ? t("notifications.permissionGranted")
      : permission === "denied"
        ? t("notifications.permissionDenied")
        : t("notifications.permissionUnknown");

  return (
    <>
      <SettingGroup>
        <SettingSwitch
          label={t("notifications.enableLabel")}
          hint={t("notifications.enableHint")}
          checked={enabled}
          onChange={(next) => {
            setEnabled(next);
            if (next) void ensureNotificationPermission();
          }}
        />
        <SettingRow label={t("notifications.permissionLabel")} hint={permissionText}>
          {permission !== "granted" && (
            <Button type="button" variant="outline" size="sm" onClick={() => void ensureNotificationPermission()}>
              {t("notifications.permissionRequest")}
            </Button>
          )}
        </SettingRow>
      </SettingGroup>
      <SettingGroup>
        {NOTIFICATION_KINDS.map((kind) => (
          <SettingSwitch
            key={kind}
            label={t(KIND_LABELS[kind].label)}
            hint={t(KIND_LABELS[kind].hint)}
            checked={kinds[kind]}
            disabled={!enabled}
            onChange={(next) => setKind(kind, next)}
          />
        ))}
        <QuietHoursRow />
      </SettingGroup>
    </>
  );
}

const toTime = (m: number) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
const fromTime = (v: string) => {
  const [h, m] = v.split(":").map(Number);
  return Number.isInteger(h) && Number.isInteger(m) ? h * 60 + m : null;
};

function QuietHoursRow() {
  const { t } = useTranslation();
  const quiet = useGithubWorkspace((s) => s.quietHours);
  const set = useGithubWorkspace((s) => s.setQuietHours);
  return (
    <SettingRow label={t("notifications.quietLabel")} hint={t("notifications.quietHint")}>
      <div className="flex items-center gap-2 text-xs">
        <input type="time" aria-label={t("notifications.quietFrom")} value={toTime(quiet.startMinute)} disabled={!quiet.enabled}
          onChange={(e) => { const m = fromTime(e.target.value); if (m !== null) set({ ...quiet, startMinute: m }); }}
          className="h-7 rounded-md border border-input bg-transparent px-1.5" />
        <span>–</span>
        <input type="time" aria-label={t("notifications.quietTo")} value={toTime(quiet.endMinute)} disabled={!quiet.enabled}
          onChange={(e) => { const m = fromTime(e.target.value); if (m !== null) set({ ...quiet, endMinute: m }); }}
          className="h-7 rounded-md border border-input bg-transparent px-1.5" />
        <Switch checked={quiet.enabled} onCheckedChange={(enabled) => set({ ...quiet, enabled })} aria-label={t("notifications.quietLabel")} />
      </div>
    </SettingRow>
  );
}
