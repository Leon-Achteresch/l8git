import { useCallback, useMemo, useState, type CSSProperties, type KeyboardEvent } from "react";
import { Check, ChevronDown, GitBranch } from "lucide-react";
import { m } from "motion/react";
import { flushSync } from "react-dom";
import { useShallow } from "zustand/react/shallow";

import { ChunkedList } from "@/components/ui/chunked-list";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { toastError } from "@/lib/error-toast";
import type { Branch } from "@/lib/repo-store";
import { useRepoStore } from "@/lib/repo-store";
import { cn } from "@/lib/utils";
import { useTranslation } from "react-i18next";

function branchDisplayName(b: Branch) {
  if (!b.is_remote) return b.name;
  const i = b.name.indexOf("/");
  return i >= 0 ? b.name.slice(i + 1) : b.name;
}

// One collator: localeCompare with options builds a new one per call, which is slow for thousands of branches.
const collator = new Intl.Collator(undefined, { sensitivity: "base" });

function cmpBranches(a: Branch, b: Branch) {
  if (a.is_current !== b.is_current) return a.is_current ? -1 : 1;
  return collator.compare(branchDisplayName(a), branchDisplayName(b));
}

const ROW_REM = 1.125;

function BranchMenuRows({ branches, renderAll, onPick }: {
  branches: Branch[];
  renderAll: boolean;
  onPick: (b: Branch) => void;
}) {
  const widest = useMemo(
    () => branches.reduce((longest, b) => {
      const label = branchDisplayName(b);
      return label.length > longest.length ? label : longest;
    }, ""),
    [branches],
  );
  return (
    <>
      <div aria-hidden className="invisible flex h-0 gap-1 overflow-hidden pr-1.5 pl-1">
        <span className="size-3 shrink-0" />
        <span className="min-w-0 flex-1 truncate font-mono text-[0.7rem]">{widest}</span>
      </div>
      <ChunkedList
        as="div"
        className=""
        rowsClassName=""
        gap="0px"
        rowRem={ROW_REM}
        renderAll={renderAll}
        items={branches}
        getKey={(b) => b.name}
        renderItem={(b) => (
          <DropdownMenuItem
            key={b.name}
            disabled={b.is_current}
            onSelect={() => onPick(b)}
            className="min-w-0 gap-1 py-0.5 pr-1.5 pl-1 text-xs"
          >
            {b.is_current ? (
              <Check className="size-3 text-muted-foreground" strokeWidth={2} />
            ) : (
              <span className="size-3 shrink-0" aria-hidden />
            )}
            <span className="min-w-0 flex-1 truncate font-mono text-[0.7rem] leading-tight">
              {branchDisplayName(b)}
            </span>
          </DropdownMenuItem>
        )}
      />
    </>
  );
}

function BranchMenuSections({ branches, renderAll, onPick }: {
  branches: Branch[];
  renderAll: boolean;
  onPick: (b: Branch) => void;
}) {
  const { t } = useTranslation();
  const locals = useMemo(() => branches.filter((b) => !b.is_remote).sort(cmpBranches), [branches]);
  const remotes = useMemo(() => branches.filter((b) => b.is_remote).sort(cmpBranches), [branches]);
  return (
    <>
      {locals.length > 0 ? (
        <>
          <DropdownMenuLabel className="px-1.5 py-0.5 text-[0.65rem] font-semibold uppercase tracking-wide text-muted-foreground/90">
            {t("branchMenu.sectionLocal")}
          </DropdownMenuLabel>
          <BranchMenuRows branches={locals} renderAll={renderAll} onPick={onPick} />
        </>
      ) : null}
      {locals.length > 0 && remotes.length > 0 ? <DropdownMenuSeparator /> : null}
      {remotes.length > 0 ? (
        <>
          <DropdownMenuLabel className="px-1.5 py-0.5 text-[0.65rem] font-semibold uppercase tracking-wide text-muted-foreground/90">
            {t("branchMenu.sectionRemote")}
          </DropdownMenuLabel>
          <BranchMenuRows branches={remotes} renderAll={renderAll} onPick={onPick} />
        </>
      ) : null}
    </>
  );
}

function needsAllRows(event: KeyboardEvent<HTMLElement>) {
  if (event.ctrlKey || event.altKey || event.metaKey) return false;
  if (event.key === "End" || event.key === "PageDown") return true;
  if (event.key === "ArrowUp") return event.target === event.currentTarget;
  return event.key.length === 1 && event.key !== " ";
}

export function AppHeaderBranchSelect({ className, still = false }: { className?: string; still?: boolean } = {}) {
  const { t } = useTranslation();
  const [menuOpen, setMenuOpen] = useState(false);
  const [allRows, setAllRows] = useState(false);
  const { activePath, branches, branch, unborn, repoLoading } = useRepoStore(
    useShallow((s) => {
      const p = s.activePath;
      const repo = p ? s.repos[p] : undefined;
      return {
        activePath: p,
        branches: repo?.branches,
        branch: repo?.branch,
        unborn: repo?.is_unborn === true && repo.is_bare !== true,
        repoLoading: p ? !!s.loading[p] : false,
      };
    }),
  );
  const checkoutBranch = useRepoStore((s) => s.checkoutBranch);

  const onPick = useCallback(
    (b: Branch) => {
      if (!activePath || b.is_current) return;
      void (async () => {
        try {
          if (b.is_remote) {
            const local = branchDisplayName(b).trim() || t("branchMenu.fallbackLocalName");
            await checkoutBranch(activePath, local, { fromRemote: b.name });
          } else {
            await checkoutBranch(activePath, b.name);
          }
        } catch (e) {
          toastError(String(e));
        }
      })();
    },
    [activePath, checkoutBranch, t],
  );

  if (!activePath || !branches) return null;

  const disabled = repoLoading || branches.length === 0;
  const shown = branch || "…";
  const unbornLabel = unborn ? t("branchMenu.unbornLabel", { branch: shown }) : undefined;

  return (
    <DropdownMenu
      open={menuOpen}
      onOpenChange={(open) => {
        setMenuOpen(open);
        if (open) setAllRows(false);
      }}
    >
      <DropdownMenuTrigger asChild>
        <m.button
          type="button"
          disabled={disabled}
          title={unbornLabel ?? t("branchMenu.switchTitle")}
          aria-label={unbornLabel ?? t("branchMenu.pickAria")}
          style={{ WebkitAppRegion: "no-drag" } as CSSProperties}
          whileHover={disabled || still ? undefined : { scale: 1.02 }}
          transition={{ type: "spring", stiffness: 520, damping: 32, mass: 0.35 }}
          className={cn(
            "mr-0.5 inline-flex h-7 max-w-[min(10rem,calc(100vw-300px))] shrink-0 items-center gap-1 rounded-md border border-border/80 bg-background/95 px-1.5 text-xs font-medium text-foreground shadow-none",
            disabled
              ? !unborn && "opacity-50"
              : still
                ? "cursor-pointer transition-colors"
                : "cursor-pointer transition-[scale] duration-100 hover:bg-muted/50 active:scale-95",
            className,
          )}
        >
          <GitBranch
            className="size-3 shrink-0 text-muted-foreground"
            strokeWidth={2}
          />
          <span className={cn("min-w-0 flex-1 text-left", unborn && "leading-none")}>
            <span className="block truncate tabular-nums">{shown}</span>
            {unborn && (
              <span className="block truncate text-[0.625rem] text-muted-foreground">
                {t("branchMenu.noFirstCommit")}
              </span>
            )}
          </span>
          <m.span
            className="flex size-3 shrink-0 items-center justify-center text-muted-foreground"
            animate={{ rotate: menuOpen ? 180 : 0 }}
            transition={{ type: "spring", stiffness: 420, damping: 28 }}
          >
            <ChevronDown className="size-3" strokeWidth={2} />
          </m.span>
        </m.button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="start"
        sideOffset={6}
        className="max-h-64 min-w-[10.5rem] gap-0 p-0.5"
        onKeyDownCapture={(event) => {
          if (!allRows && needsAllRows(event)) flushSync(() => setAllRows(true));
        }}
      >
        <BranchMenuSections branches={branches} renderAll={allRows} onPick={onPick} />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
