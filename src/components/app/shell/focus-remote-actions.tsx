import { ArrowDown, ArrowUp, ChevronDown, CloudDownload, Loader2, type LucideIcon } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { SpinIcon } from "@/components/motion/kit";
import {
  FetchOptions,
  PullOptions,
  PushOptions,
  usePushRemotes,
  usePushTitle,
  usePushWarning,
  useSpinnerDelay,
} from "@/components/repo/remote/remote-options";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { runRemoteAction, useRepoActions } from "@/lib/repo-actions";
import { useRepoStore } from "@/lib/repo-store";
import { cn } from "@/lib/utils";

const PART =
  "inline-flex h-7 items-center outline-none transition-colors hover:bg-foreground/[0.06] focus-visible:ring-2 focus-visible:ring-ring/60 aria-disabled:cursor-default aria-disabled:opacity-60 aria-disabled:hover:bg-transparent data-[state=open]:bg-foreground/[0.08]";

function RemoteSplitButton({
  icon: Icon,
  label,
  title,
  count,
  warn = false,
  running,
  blocked,
  onRun,
  onArm,
  children,
}: {
  icon: LucideIcon;
  label: string;
  title: string;
  count: number;
  warn?: boolean;
  running: boolean;
  blocked: boolean;
  onRun: () => void;
  onArm?: () => void;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  return (
    <div
      className={cn("flex shrink-0 items-center text-xs font-medium", count > 0 ? "text-foreground" : "text-muted-foreground")}
      onPointerEnter={onArm}
      onFocus={onArm}
      onContextMenu={(event) => {
        event.preventDefault();
        onArm?.();
        setOpen(true);
      }}
    >
      <button
        type="button"
        title={title}
        aria-label={title}
        aria-busy={running || undefined}
        aria-disabled={blocked || undefined}
        onClick={() => {
          if (!blocked) onRun();
        }}
        className={cn(PART, "relative gap-1.5 rounded-l-lg pl-2 pr-1.5")}
      >
        {running ? (
          <SpinIcon icon={Loader2} className="size-3.5 shrink-0" />
        ) : (
          <Icon className="size-3.5 shrink-0" strokeWidth={2} aria-hidden />
        )}
        <span>{label}</span>
        {count > 0 && <span className="font-semibold tabular-nums">{count > 99 ? "99+" : count}</span>}
        {warn && <span aria-hidden className="absolute left-4 top-1 size-1.5 rounded-full bg-git-modified" />}
      </button>
      <DropdownMenu open={open} onOpenChange={setOpen}>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            title={`${label}: ${t("toolbar.optionsAria")}`}
            aria-label={`${label}: ${t("toolbar.optionsAria")}`}
            className={cn(PART, "w-5 justify-center rounded-r-lg text-muted-foreground")}
          >
            <ChevronDown className="size-3" aria-hidden />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="min-w-56">
          {children}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}

export function FocusRemoteActions({ path }: { path: string }) {
  const { t } = useTranslation();
  const behind = useRepoStore((s) => s.upstreamSync[path]?.behind ?? 0);
  const ahead = useRepoStore((s) => s.upstreamSync[path]?.ahead ?? 0);
  const busy = useRepoActions((s) => s.busy[path]);
  const blocked = useSpinnerDelay(!!busy);
  const [armed, setArmed] = useState(false);
  const { remotes, remote } = usePushRemotes(path, armed);
  const pushTitle = usePushTitle(ahead, remotes.length > 1 ? remote : null);
  const pushWarning = usePushWarning();
  const readAtStart = useRef(useRepoStore.getState().upstreamSync[path] ? path : null);

  useEffect(() => {
    if (readAtStart.current !== path) void useRepoStore.getState().reloadStatus(path);
    readAtStart.current = null;
  }, [path]);

  return (
    <div className="flex shrink-0 items-center gap-0.5">
      <RemoteSplitButton
        icon={ArrowDown}
        label={t("toolbar.pullLabel")}
        title={behind > 0 ? t("toolbar.pullTitlePending", { count: behind }) : t("toolbar.pullTitle")}
        count={behind}
        running={blocked && busy !== "push"}
        blocked={blocked}
        onRun={() => void runRemoteAction(path, "pull")}
      >
        <DropdownMenuItem onSelect={() => void runRemoteAction(path, "fetch")}>
          <CloudDownload className="size-3.5" />
          {t("toolbar.fetchTitle")}
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <PullOptions />
        <DropdownMenuSeparator />
        <FetchOptions />
      </RemoteSplitButton>
      <RemoteSplitButton
        icon={ArrowUp}
        label={t("toolbar.pushLabel")}
        title={pushTitle}
        count={ahead}
        warn={pushWarning}
        running={blocked && busy === "push"}
        blocked={blocked}
        onRun={() => void runRemoteAction(path, "push", { withPushOptions: true })}
        onArm={() => setArmed(true)}
      >
        <PushOptions path={path} remotes={remotes} remote={remote} />
      </RemoteSplitButton>
    </div>
  );
}
