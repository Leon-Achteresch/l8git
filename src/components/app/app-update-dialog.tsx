import { useEffect } from "react";
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";

import { Button } from "@/components/ui/button";
import {
  checkForAppUpdate,
  dismissAppUpdateDialog,
  installAppUpdate,
  restartToApplyAppUpdate,
  useAppUpdateStore,
} from "@/lib/app-updater";
import { cn } from "@/lib/utils";
import { useWorkspacePrefs } from "@/lib/workspace-prefs";

type Notice = ReturnType<typeof useAppUpdateStore.getState>;

function noticeText({ phase, version, currentVersion, errorMessage }: Notice, t: TFunction) {
  switch (phase) {
    case "idle":
      return { title: "", detail: "" };
    case "available":
      return { title: t("updates.titleAvailable", { version }), detail: "" };
    case "downloading":
      return { title: t("updates.titleDownloading", { version }), detail: "" };
    case "installing":
      return { title: t("updates.titleInstalling", { version }), detail: "" };
    case "installed":
      return { title: t("updates.titleInstalled", { version }), detail: t("updates.toastSubInstalled") };
    case "up-to-date":
      return {
        title: t("updates.titleUpToDate"),
        detail: currentVersion ? t("updates.descUpToDateVersion", { version: currentVersion }) : "",
      };
    case "unsupported":
      return { title: t("updates.titleUnsupported"), detail: "" };
    case "error":
      return { title: t("updates.titleError"), detail: errorMessage };
    default: {
      const exhaustiveCheck: never = phase;
      return exhaustiveCheck;
    }
  }
}

export function AppUpdateDialog() {
  const { t } = useTranslation();
  const notice = useAppUpdateStore();
  const focusLayout = useWorkspacePrefs((s) => s.shellLayout === "focus");
  const { open, phase, downloadedBytes, totalBytes } = notice;
  const busy = phase === "downloading" || phase === "installing";
  const percent = totalBytes > 0 ? Math.min(100, Math.round((downloadedBytes / totalBytes) * 100)) : undefined;
  const { title, detail } = noticeText(notice, t);

  useEffect(() => {
    if (!open || busy) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented) dismissAppUpdateDialog();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [busy, open]);

  if (!open || phase === "idle") return null;

  return (
    <div
      role="region"
      aria-label={title}
      data-transient
      className={cn(
        "fixed bottom-4 z-[200] w-80 max-w-[calc(100vw-2rem)] rounded-lg border border-border bg-popover p-3 text-popover-foreground shadow-lg",
        focusLayout ? "left-4" : "right-4",
      )}
    >
      <p className="text-sm font-medium">{title}</p>
      {detail && (
        <p className={cn("mt-0.5 text-xs break-words", phase === "error" ? "text-destructive" : "text-muted-foreground")}>
          {detail}
        </p>
      )}
      {busy ? (
        <progress className="mt-2 block h-1 w-full accent-primary" aria-label={title} max={100} value={percent} />
      ) : (
        <div className="mt-3 flex justify-end gap-2">
          <Button size="sm" variant="ghost" onClick={() => dismissAppUpdateDialog()}>
            {phase === "up-to-date" || phase === "unsupported" ? t("updates.close") : t("common.later")}
          </Button>
          {phase === "available" && (
            <Button size="sm" onClick={() => void installAppUpdate()}>{t("updates.toastInstallNow")}</Button>
          )}
          {phase === "installed" && (
            <Button size="sm" onClick={() => void restartToApplyAppUpdate()}>{t("updates.restartNow")}</Button>
          )}
          {phase === "error" && (
            <Button size="sm" onClick={() => void checkForAppUpdate({ manual: true })}>{t("common.retryCheck")}</Button>
          )}
        </div>
      )}
    </div>
  );
}
