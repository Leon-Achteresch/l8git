import { deferredDialog } from "@/components/ui/deferred-dialog";
import {
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
} from "@/components/ui/context-menu";
import { toastError } from "@/lib/error-toast";
import type { Branch } from "@/lib/repo-store";
import { useRepoStore } from "@/lib/repo-store";
import { useBranchFocusStore } from "@/lib/use-branch-hotkeys";
import { useUiStore } from "@/lib/ui-store";
import {
  ArrowDown,
  Check,
  GitBranch,
  GitMerge,
  GitPullRequest,
  Layers,
  Sparkles,
  Trash2,
} from "lucide-react";
import { memo, useCallback } from "react";
import { useTranslation } from "react-i18next";
import { useRowT } from "@/lib/i18n";

export const BranchRebaseDialog = deferredDialog(() =>
  import("../rebase/rebase-dialog").then((m) => m.RebaseDialog),
);
export const BranchMergeDialog = deferredDialog(() =>
  import("./merge-dialog").then((m) => m.MergeDialog),
);
export const BranchRemoteCheckoutDialog = deferredDialog(() =>
  import("./remote-checkout-dialog").then((m) => m.RemoteCheckoutDialog),
);
export const BranchRemoteDeleteConfirmDialog = deferredDialog(() =>
  import("./remote-delete-confirm-dialog").then((m) => m.RemoteDeleteConfirmDialog),
);

export type CheckoutDraft = { remoteRef: string; defaultLocalName: string };

export function defaultLocalFromRemote(remoteRef: string) {
  const slash = remoteRef.indexOf("/");
  return slash >= 0 ? remoteRef.slice(slash + 1) : remoteRef;
}

function splitRemote(name: string): { prefix: string; rest: string } {
  const i = name.indexOf("/");
  if (i < 0) return { prefix: "", rest: name };
  return { prefix: name.slice(0, i), rest: name.slice(i + 1) };
}

const ROW_BASE_CLASS =
  "group/row relative flex min-w-0 max-w-full cursor-pointer items-center gap-2 rounded-xl py-1.5 pl-2 pr-1.5 text-[0.8125rem] outline-none transition-[background-color,box-shadow,color,transform] duration-200 ease-[cubic-bezier(0.32,0.72,0,1)] focus-visible:ring-1 focus-visible:ring-ring";
const ROW_CURRENT_CLASS = `${ROW_BASE_CLASS} bg-background font-medium text-foreground shadow-[0_1px_2px_rgb(54_44_24/0.08),0_0_0_1px_rgb(54_44_24/0.05)] dark:bg-white/10 dark:shadow-none`;
const ROW_INACTIVE_CLASS = `${ROW_BASE_CLASS} text-muted-foreground hover:bg-foreground/[0.04] hover:text-foreground`;
const COMPACT_ROW_CLASS =
  "group/row relative flex h-7 min-w-0 max-w-full cursor-pointer items-center gap-1.5 rounded-md px-2 text-[0.8125rem] text-foreground outline-none hover:bg-foreground/[0.04] focus-visible:ring-1 focus-visible:ring-ring";

function BranchRowInner({
  path,
  branch,
  laneColor,
  hideGroupPrefix,
  compact = false,
}: {
  path: string;
  branch: Branch;
  laneColor: string;
  hideGroupPrefix: boolean;
  compact?: boolean;
}) {
  const t = useRowT();
  const upstreamGone = !branch.is_remote && branch.upstream_status === "gone";

  const performCheckout = useCallback(() => {
    if (!path || branch.is_current) return;
    const { checkoutBranch } = useRepoStore.getState();
    void (async () => {
      try {
        if (branch.is_remote) {
          const local = defaultLocalFromRemote(branch.name).trim() || "branch";
          await checkoutBranch(path, local, { fromRemote: branch.name });
        } else {
          await checkoutBranch(path, branch.name);
        }
      } catch (e) {
        toastError(String(e));
      }
    })();
  }, [path, branch]);

  const { prefix: remotePrefix, rest: remoteRest } = branch.is_remote
    ? splitRemote(branch.name)
    : { prefix: "", rest: branch.name };
  const refPath = branch.is_remote ? remoteRest : branch.name;
  const slash = refPath.indexOf("/");
  const displayName =
    hideGroupPrefix && slash > 0 ? refPath.slice(slash + 1) : refPath;

  return (
    // Explicit role: in long lists the row sits inside a presentational chunk.
    <li
      role="listitem"
      tabIndex={compact ? -1 : 0}
      data-branch-name={branch.name}
      onFocus={() => useBranchFocusStore.getState().focusBranch(path, branch.name)}
      onBlur={() => useBranchFocusStore.getState().blurBranch(path, branch.name)}
      onClick={(e) => {
        if (e.button !== 0) return;
        useBranchFocusStore.getState().focusBranch(path, branch.name);
        useUiStore.getState().focusCommitFromBranchTip(path, branch.tip);
      }}
      onDoubleClick={(e) => {
        e.preventDefault();
        performCheckout();
      }}
      title={branch.name}
      className={compact ? COMPACT_ROW_CLASS : branch.is_current ? ROW_CURRENT_CLASS : ROW_INACTIVE_CLASS}
    >
      <span className={compact ? "flex size-3.5 shrink-0 items-center justify-center" : "relative z-0 flex size-4 shrink-0 items-center justify-center"}>
        {branch.is_current ? (
          <Check
            className="h-3.5 w-3.5 text-foreground"
            aria-label={t("branch.currentBranchAria")}
          />
        ) : compact ? null : (
          <span
            aria-hidden
            className="size-1.5 rounded-full opacity-80"
            style={{ backgroundColor: laneColor }}
          />
        )}
      </span>

      {!compact && branch.behind != null && branch.behind > 0 && (
        <span className="flex shrink-0 items-center gap-px rounded bg-git-removed/10 px-1 py-0.5 text-[0.625rem] font-semibold text-git-removed dark:bg-git-removed/10 dark:text-git-removed">
          <ArrowDown className="size-3" aria-hidden />
          {branch.behind}
        </span>
      )}

      <span className="flex min-w-0 flex-1 items-baseline gap-1">
        {branch.is_remote && remotePrefix && (
          <span className={compact ? "shrink-0 text-[0.6875rem] text-muted-foreground" : "shrink-0 text-[0.625rem] font-medium text-muted-foreground/55"}>
            {remotePrefix}
          </span>
        )}
        <span
          className={
            compact
              ? branch.is_current
                ? "min-w-0 flex-1 truncate font-semibold"
                : "min-w-0 flex-1 truncate"
              : branch.is_current
              ? "min-w-0 flex-1 truncate font-mono text-[0.75rem] text-foreground"
              : "min-w-0 flex-1 truncate font-mono text-[0.75rem] text-foreground/90"
          }
        >
          {displayName}
        </span>
      </span>
      {compact && branch.behind != null && branch.behind > 0 && (
        <span className="flex shrink-0 items-center text-[0.6875rem] tabular-nums text-muted-foreground" title={t("toolbar.behindCount", { count: branch.behind })}>
          <ArrowDown className="size-3" aria-hidden />
          {branch.behind}
        </span>
      )}
      {upstreamGone && (
        <span className="max-w-[55%] shrink-0 break-words text-right text-[0.625rem] leading-tight text-git-modified">
          {t("branch.upstreamMissingLocally")}
        </span>
      )}
    </li>
  );
}

/** Shared context menu content mounted once per BranchSection when a row is right-clicked. */
export function BranchRowMenuContent({
  path,
  branch,
  onExplain,
  onMerge,
  onRebase,
  onRemoteCheckout,
  onRemoteDelete,
  onDelete,
  onCloseAutoFocus,
}: {
  path: string;
  branch: Branch;
  onExplain: (branch: Branch) => void;
  onMerge: (branch: Branch) => void;
  onRebase: (branch: Branch) => void;
  onRemoteCheckout: (branch: Branch) => void;
  onRemoteDelete: (branch: Branch) => void;
  onDelete?: (b: Branch, force: boolean) => void;
  onCloseAutoFocus?: (event: Event) => void;
}) {
  const { t } = useTranslation();
  const showRemoteCheckout = branch.is_remote && !branch.is_current;
  const showRemoteDelete = branch.is_remote && !branch.is_current;
  const showLocalSwitch = !branch.is_remote && !branch.is_current;
  const showDelete = !!onDelete && !branch.is_remote;
  const hasLegacyItems =
    showLocalSwitch ||
    showRemoteCheckout ||
    showRemoteDelete ||
    !!(showDelete && onDelete);

  return (
    <ContextMenuContent
      onCloseAutoFocus={onCloseAutoFocus}
      onContextMenu={(event) => event.preventDefault()}
    >
      <ContextMenuItem onSelect={() => window.requestAnimationFrame(() => onExplain(branch))}>
        <Sparkles className="h-3.5 w-3.5 text-primary" />
        {t("branch.menuExplainBranch")}
      </ContextMenuItem>
      <ContextMenuSeparator />
      <ContextMenuItem
        onSelect={() =>
          window.requestAnimationFrame(() =>
            useUiStore.getState().requestPrCreate(path, branch.name),
          )
        }
      >
        <GitPullRequest className="h-3.5 w-3.5" />
        {t("branch.createPullRequest")}
      </ContextMenuItem>
      {hasLegacyItems ? <ContextMenuSeparator /> : null}
      {showLocalSwitch ? (
        <>
          <ContextMenuItem
            onSelect={() => {
              void (async () => {
                try {
                  await useRepoStore.getState().checkoutBranch(path, branch.name);
                } catch (e) {
                  toastError(String(e));
                }
              })();
            }}
          >
            <GitBranch className="h-3.5 w-3.5" />
            {t("branch.menuCheckout")}
          </ContextMenuItem>
          <ContextMenuItem onSelect={() => window.requestAnimationFrame(() => onMerge(branch))}>
            <GitMerge className="h-3.5 w-3.5" />
            {t("branch.menuMergeIntoCurrent")}
          </ContextMenuItem>
        </>
      ) : null}
      {!branch.is_current ? (
        <ContextMenuItem onSelect={() => window.requestAnimationFrame(() => onRebase(branch))}>
          <Layers className="h-3.5 w-3.5" />
          {t("branch.menuRebaseOnto")}
        </ContextMenuItem>
      ) : null}
      {showRemoteCheckout ? (
        <ContextMenuItem
          onSelect={() => window.requestAnimationFrame(() => onRemoteCheckout(branch))}
        >
          <GitBranch className="h-3.5 w-3.5" />
          {t("branch.menuCheckoutRemoteLocal")}
        </ContextMenuItem>
      ) : null}
      {showRemoteDelete ? (
        <>
          {showRemoteCheckout ? <ContextMenuSeparator /> : null}
          <ContextMenuItem
            variant="destructive"
            onSelect={() => window.requestAnimationFrame(() => onRemoteDelete(branch))}
          >
            <Trash2 className="h-3.5 w-3.5" />
            {t("branch.menuDeleteRemote")}
          </ContextMenuItem>
        </>
      ) : null}
      {showDelete && onDelete ? (
        <>
          {(showLocalSwitch || showRemoteCheckout || showRemoteDelete) && (
            <ContextMenuSeparator />
          )}
          <ContextMenuItem
            variant="destructive"
            disabled={branch.is_current}
            onSelect={() => onDelete(branch, false)}
          >
            <Trash2 className="h-3.5 w-3.5" />
            {t("branch.delete")}
          </ContextMenuItem>
          <ContextMenuSeparator />
          <ContextMenuItem
            variant="destructive"
            disabled={branch.is_current}
            onSelect={() => onDelete(branch, true)}
          >
            <Trash2 className="h-3.5 w-3.5" />
            {t("branch.menuForceDelete")}
          </ContextMenuItem>
        </>
      ) : null}
    </ContextMenuContent>
  );
}

export const BranchRow = memo(BranchRowInner, (a, b) => {
  if (a.path !== b.path) return false;
  if (a.laneColor !== b.laneColor) return false;
  if (a.hideGroupPrefix !== b.hideGroupPrefix || a.compact !== b.compact) return false;
  const ab = a.branch;
  const bb = b.branch;
  return (
    ab === bb ||
    (ab.name === bb.name &&
      ab.is_current === bb.is_current &&
      ab.is_remote === bb.is_remote &&
      ab.tip === bb.tip &&
      ab.behind === bb.behind &&
      ab.upstream_status === bb.upstream_status)
  );
});
