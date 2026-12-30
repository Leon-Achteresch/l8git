import { deferredDialog } from "@/components/ui/deferred-dialog";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import {
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuLabel,
  ContextMenuSeparator,
} from "@/components/ui/context-menu";
import { copyText } from "@/lib/copy-text";
import { toastError } from "@/lib/error-toast";
import {
  laneColor,
  type GraphRow,
} from "@/lib/graph";
import { onPress } from "@/lib/press";
import { useRepoStore, type Branch } from "@/lib/repo-store";
import type { StackLabel } from "@/lib/stack";
import { useUiStore } from "@/lib/ui-store";
import { splitConventionalSubjectDisplay } from "@/lib/conventional-commit";
import { AlertTriangle, CheckCircle2, CircleDot, Combine, Copy, FileDown, GitBranch, GitBranchPlus, GitCommitHorizontal, GitMerge, History, ListOrdered, Pencil, RotateCcw, SkipForward, Sparkles, Tag, Trash2, Undo2, XCircle } from "lucide-react";
import { memo, useMemo, useRef, useState } from "react";
import { useSkipTransitionOnRecycle } from "@/lib/virtual-pool";
import { formatDate, formatRelative } from "@/lib/format";
import { useRowT } from "@/lib/i18n";
import { useTranslation } from "react-i18next";
import { toastGitDone } from "@/lib/git-toast";
import { toast } from "sonner";
import { CommitAuthorDate } from "./commit-author-date";
import { CommitAuthorHover, parseCoAuthors } from "./commit-author-hover";
import { CommitBranchBadge } from "./commit-branch-badge";
import { CommitConventionalIcons } from "./commit-conventional-icons";
import { CommitHashBadge } from "./commit-hash-badge";
import { useExplainSheet } from "@/components/ai/use-explain-sheet";
import {
  dropCommit,
  fixupStaged,
} from "@/components/repo/rebase/rebase-quick-actions";
import type { RebaseTodoAction } from "@/lib/repo-store";
import { CommitTags } from "./commit-tags";
import type { CommitSelectMode } from "./use-commit-history";
import { PulseIcon } from "@/components/motion/kit";

const ResetDialog = deferredDialog(() => import("@/components/repo/reset/reset-dialog").then(m => m.ResetDialog));
const RebaseInteractiveEditor = deferredDialog(() => import("@/components/repo/rebase/rebase-interactive-editor").then(m => m.RebaseInteractiveEditor));
const CommitTagDialog = deferredDialog(() => import("./commit-tag-dialog").then(m => m.CommitTagDialog));
const NewBranchDialog = deferredDialog(() => import("@/components/repo/branch/new-branch-dialog").then(m => m.NewBranchDialog));

const EMPTY_BRANCHES: Branch[] = [];
const EMPTY_STRING_ARRAY: readonly string[] = [];
const EMPTY_COAUTHORS: ReturnType<typeof parseCoAuthors> = [];
const MAX_VISIBLE_BRANCHES = 2;

// `@container` lives once on the CommitList `<ul>` instead of on every recycled row.
const ROW_BASE_CLASS =
  "relative mx-1.5 my-px flex items-stretch rounded-md outline-none transition-[background-color,box-shadow] duration-150 focus-visible:outline-none";

const BISECT_CLASSES: Record<BisectRole, string> = {
  bad: "bg-git-removed/10 before:pointer-events-none before:absolute before:left-1 before:top-1.5 before:bottom-1.5 before:w-[3px] before:rounded-sm before:bg-git-removed before:content-['']",
  good: "bg-git-added/10 before:pointer-events-none before:absolute before:left-1 before:top-1.5 before:bottom-1.5 before:w-[3px] before:rounded-sm before:bg-git-added before:content-['']",
  current: "before:pointer-events-none before:absolute before:left-1 before:top-1.5 before:bottom-1.5 before:w-[3px] before:rounded-sm before:bg-git-branch before:content-['']",
  result: "bg-git-modified/10 before:pointer-events-none before:absolute before:left-1 before:top-1.5 before:bottom-1.5 before:w-[3px] before:rounded-sm before:bg-git-modified before:content-['']",
  "pending-bad": "before:pointer-events-none before:absolute before:left-1 before:top-1.5 before:bottom-1.5 before:w-[2px] before:rounded-sm before:bg-git-removed before:content-['']",
  "pending-good": "before:pointer-events-none before:absolute before:left-1 before:top-1.5 before:bottom-1.5 before:w-[2px] before:rounded-sm before:bg-git-added before:content-['']",
};

function commitRowClassName(
  selected: boolean,
  multiSelected: boolean,
  searchHit: boolean,
  bisectRole: BisectRole | null,
  pulsing: boolean,
): string {
  // Precomputed combinations avoid tailwind-merge on every virtualized scroll frame.
  let bg: string;
  if (selected) {
    bg = "bg-muted";
  } else if (multiSelected) {
    bg =
      "bg-git-branch/12 before:pointer-events-none before:absolute before:left-1 before:top-1.5 before:bottom-1.5 before:w-[3px] before:rounded-sm before:bg-git-branch before:content-['']";
  } else if (bisectRole) {
    // bad, good, and result specify their own background color; avoid emitting
    // a competing bg-* class alongside them (matching tailwind-merge's last-wins behavior).
    const hasOwnBg = bisectRole === "bad" || bisectRole === "good" || bisectRole === "result";
    const baseBg = hasOwnBg ? "" : searchHit ? "bg-git-branch/10 " : "bg-card ";
    bg = `${baseBg}hover:bg-muted/50 ${BISECT_CLASSES[bisectRole]}`;
  } else if (searchHit) {
    bg = "bg-git-branch/10 hover:bg-muted/50";
  } else {
    bg = "bg-card hover:bg-muted/50";
  }
  return pulsing ? `l8-commit-pulse ${ROW_BASE_CLASS} ${bg}` : `${ROW_BASE_CLASS} ${bg}`;
}

export type BisectRole = 'bad' | 'good' | 'current' | 'result' | 'pending-bad' | 'pending-good';

function CommitRowInner({
  path,
  row,
  colW,
  branchesAtCommit,
  stackLabels,
  showConventionalIcons,
  matchedPaths,
  searchHit,
  focusPulseToken,
  selected,
  multiSelected,
  onSelectHash,
  bisectRole,
}: {
  path: string;
  row: GraphRow;
  /** Width kept free for the list's shared graph SVG. */
  colW: number;
  branchesAtCommit: readonly Branch[];
  stackLabels: ReadonlyMap<string, StackLabel>;
  showConventionalIcons: boolean;
  matchedPaths?: string[];
  searchHit: boolean;
  focusPulseToken?: number;
  selected: boolean;
  multiSelected: boolean;
  onSelectHash: (hash: string, mode: CommitSelectMode) => void;
  bisectRole: BisectRole | null;
}) {
  const { commit } = row;
  const rowRef = useRef<HTMLDivElement>(null);
  useSkipTransitionOnRecycle(rowRef, commit.hash);

  const subjectParts = useMemo(
    () => splitConventionalSubjectDisplay(commit.subject),
    [commit.subject],
  );

  const isMergeCommit = commit.parents.length > 1;
  const coAuthors = useMemo(
    () => (commit.body ? parseCoAuthors(commit.body) : EMPTY_COAUTHORS),
    [commit.body],
  );
  const branchNames = useMemo(
    () =>
      branchesAtCommit.length === 0
        ? EMPTY_STRING_ARRAY
        : branchesAtCommit.map((b) => b.name.replace(/^refs\/heads\//, "")),
    [branchesAtCommit],
  );

  return (
    <div
      key={focusPulseToken != null ? `pulse-${focusPulseToken}` : "row"}
      ref={rowRef}
      {...onPress((e) => onSelectHash(commit.hash, selectMode(e)))}
      className={commitRowClassName(
        selected,
        multiSelected,
        searchHit,
        bisectRole,
        focusPulseToken != null,
      )}
    >
      <div className="shrink-0" style={{ width: colW }} />
      <div className="flex min-w-0 flex-1 flex-col justify-center gap-0.5 px-2 py-1 pr-2">
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
          <div className="flex min-w-0 flex-1 basis-[12rem] items-center gap-1.5">
            <CommitConventionalIcons
              subject={commit.subject}
              body={commit.body}
              enabled={showConventionalIcons}
            />
            {branchesAtCommit.length > 0 && <BranchBadges branches={branchesAtCommit} stackLabels={stackLabels} />}
            <span
              className="min-w-0 flex-1 truncate text-[13px] leading-5 text-foreground"
              title={commit.subject}
            >
              {subjectParts ? (
                <>
                  <span className="font-semibold">{subjectParts.lead}</span>
                  {subjectParts.body ? (
                    <span className="font-normal"> {subjectParts.body}</span>
                  ) : null}
                </>
              ) : (
                commit.subject
              )}
            </span>
            <CommitTags tags={commit.tags} />
            {commit.previous_path && <RenamedFrom path={commit.previous_path} />}
          </div>
          <div className="flex min-w-0 max-w-full items-center gap-1.5 @[40rem]:ml-auto">
            <BisectMark role={bisectRole} />
            {isMergeCommit ? (
              <GitMerge className="h-3 w-3 shrink-0 text-muted-foreground" aria-hidden />
            ) : null}
            <CommitAuthorHover
              path={path}
              hash={commit.hash}
              shortHash={commit.short_hash}
              author={commit.author}
              email={commit.email}
              authorAvatar={commit.author_avatar}
              date={commit.date}
              coAuthors={coAuthors}
              branches={branchNames}
            >
              <CommitAuthorDate
                author={commit.author}
                email={commit.email}
                authorAvatar={commit.author_avatar}
                date={commit.date}
                coAuthor={coAuthors[0]}
              />
            </CommitAuthorHover>
            <CommitHashBadge hash={commit.short_hash} />
          </div>
        </div>
        {matchedPaths?.length ? (
          <span
            className="truncate pl-7 text-[0.6875rem] text-muted-foreground"
            title={matchedPaths.join("\n")}
          >
            {matchedPathsLabel(matchedPaths)}
          </span>
        ) : null}
      </div>
    </div>
  );
}

function BranchBadges({
  branches,
  stackLabels,
  calm = false,
}: {
  branches: readonly Branch[];
  stackLabels: ReadonlyMap<string, StackLabel>;
  calm?: boolean;
}) {
  const t = useRowT();
  const shown = calm ? withoutRemoteTwins(branches) : branches;
  return (
    <>
      {shown.slice(0, MAX_VISIBLE_BRANCHES).map((b, i) => {
        const local = b.name.replace(/^refs\/heads\//, "");
        const tail = local.split("/").pop() ?? b.name;
        const primary =
          i === 0 &&
          (b.is_current ||
            /^(main|master|develop|development)$/i.test(tail));
        const tone = calm
          ? b.is_current
            ? "dark"
            : "soft"
          : primary
            ? "dark"
            : i % 2 === 0
              ? "blue"
              : "rose";
        const stack = b.is_remote ? undefined : stackLabels.get(local);
        return (
          <CommitBranchBadge
            key={b.name}
            name={b.name}
            accentColor={laneColor(b.name)}
            tone={tone}
            stackLevel={stack?.level}
            stackTitle={stack ? t("commitRow.stackBadgeTitle", { name: b.name, root: stack.root, level: stack.level }) : undefined}
          />
        );
      })}
      <MoreRefs names={shown.slice(MAX_VISIBLE_BRANCHES).map((b) => b.name)} />
    </>
  );
}

function withoutRemoteTwins(branches: readonly Branch[]): readonly Branch[] {
  const local = new Set(branches.filter((b) => !b.is_remote).map((b) => b.name));
  return branches.filter((b) => !b.is_remote || !local.has(b.name.slice(b.name.indexOf("/") + 1)));
}

function MoreRefs({ names }: { names: string[] }) {
  if (names.length === 0) return null;
  return (
    <span
      className="shrink-0 rounded-full border border-border bg-muted px-1.5 py-px text-[0.625rem] font-medium tabular-nums text-muted-foreground"
      title={names.join("\n")}
    >
      +{names.length}
    </span>
  );
}

function RenamedFrom({ path }: { path: string }) {
  const t = useRowT();
  const label = t("historyFilters.renamedFrom", { path });
  return (
    <span
      className="min-w-0 max-w-[45%] shrink truncate rounded-full border border-border bg-muted px-1.5 py-px text-[0.625rem] font-medium text-muted-foreground"
      title={label}
    >
      {label}
    </span>
  );
}

function BisectMark({ role }: { role: BisectRole | null }) {
  if (role === 'bad') return <XCircle className="h-3.5 w-3.5 shrink-0 text-git-removed" />;
  if (role === 'good') return <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-git-added" />;
  if (role === 'current') return <PulseIcon icon={CircleDot} className="h-3.5 w-3.5 shrink-0 text-git-branch" />;
  if (role === 'result') return <FirstBadBadge />;
  return null;
}

const COMPACT_ROW_CLASS = "relative mx-1.5 my-px flex select-none items-stretch rounded-md";

export function listRowTone(selected: boolean, multiSelected = false): string {
  if (selected || multiSelected) {
    return "bg-foreground/[0.09] group-focus/list:bg-primary/20 group-focus-visible/list:ring-1 group-focus-visible/list:ring-inset group-focus-visible/list:ring-primary/60";
  }
  return "hover:bg-foreground/[0.04]";
}

function CompactCommitRowInner({
  row,
  colW,
  branchesAtCommit,
  stackLabels,
  matchedPaths,
  searchHit,
  selected,
  multiSelected,
  onSelectHash,
  bisectRole,
}: {
  row: GraphRow;
  colW: number;
  branchesAtCommit: readonly Branch[];
  stackLabels: ReadonlyMap<string, StackLabel>;
  matchedPaths?: string[];
  searchHit: boolean;
  selected: boolean;
  multiSelected: boolean;
  onSelectHash: (hash: string, mode: CommitSelectMode) => void;
  bisectRole: BisectRole | null;
}) {
  const { commit } = row;
  const t = useRowT();
  const active = selected || multiSelected;
  return (
    <div
      {...onPress((e) => onSelectHash(commit.hash, selectMode(e)))}
      className={`${COMPACT_ROW_CLASS} ${active ? "" : bisectRole ? BISECT_CLASSES[bisectRole] : searchHit ? "bg-git-branch/10" : ""} ${listRowTone(selected, multiSelected)}`}
    >
      <div className="shrink-0" style={{ width: colW }} />
      <div className="min-w-0 flex-1 py-[0.1875rem] pl-1.5 pr-2.5">
        <div className="flex h-5 min-w-0 items-center gap-1.5">
          {branchesAtCommit.length > 0 && <BranchBadges branches={branchesAtCommit} stackLabels={stackLabels} calm />}
          <span
            className="min-w-[45%] flex-1 truncate text-[0.8125rem] leading-5 text-foreground"
            title={commit.subject}
          >
            {commit.subject}
          </span>
          {commit.tags.length > 0 && (
            <span className="flex max-w-[40%] shrink-0 items-center gap-1 [&_.truncate]:text-foreground">
              <CommitTags tags={commit.tags.slice(0, 1)} />
              <MoreRefs names={commit.tags.slice(1)} />
            </span>
          )}
          <BisectMark role={bisectRole} />
        </div>
        <div className={`flex h-4 min-w-0 items-center gap-2 text-[0.71875rem] leading-4 ${active ? "text-foreground/80" : "text-muted-foreground"}`}>
          <span className="min-w-0 truncate">{commit.author}</span>
          {commit.previous_path && <RenamedFrom path={commit.previous_path} />}
          <time
            dateTime={commit.date}
            title={`${t("commitHover.committerDate")}: ${formatDate(commit.date)}`}
            className="ml-auto shrink-0 tabular-nums"
          >
            {formatRelative(commit.date)}
          </time>
        </div>
        {matchedPaths?.length ? (
          <div className="h-4 truncate text-[0.6875rem] leading-4 text-muted-foreground" title={matchedPaths.join("\n")}>
            {matchedPathsLabel(matchedPaths)}
          </div>
        ) : null}
      </div>
    </div>
  );
}

function matchedPathsLabel(paths: readonly string[]): string {
  return paths.length === 1 ? paths[0] : `${paths[0]} · +${paths.length - 1}`;
}

function selectMode(e: React.MouseEvent): CommitSelectMode {
  return e.shiftKey ? "range" : e.metaKey || e.ctrlKey ? "toggle" : "single";
}

function FirstBadBadge() {
  const { t } = useTranslation();
  return (
    <span className="rounded-sm bg-git-modified/15 px-1 py-0.5 text-[0.625rem] font-semibold text-git-modified">
      {t("commitRow.firstBadBadge")}
    </span>
  );
}

function CommitRowActionsInner({
  path,
  commit,
  isMergeCommit,
  multiSelected,
  selectedHashes,
  onCherryPick,
  onCheckout,
  onExportPatches,
  bisectRole,
  bisectActive,
  staged,
  onCloseAutoFocus,
}: {
  path: string;
  commit: GraphRow["commit"];
  isMergeCommit: boolean;
  multiSelected: boolean;
  selectedHashes: ReadonlySet<string>;
  onCherryPick: (hashes: string[], opts?: { mainline?: number }) => void;
  onCheckout: (commit: GraphRow["commit"]) => void;
  onExportPatches?: (hashes: string[]) => void;
  bisectRole: BisectRole | null;
  bisectActive: boolean;
  staged: boolean;
  onCloseAutoFocus: (event: Event) => void;
}) {
  const { t } = useTranslation();
  const revertCommit = useRepoStore((s) => s.revertCommit);
  const bisectMark = useRepoStore((s) => s.bisectMark);
  const bisectReset = useRepoStore((s) => s.bisectReset);
  const setBisectPendingBad = useUiStore((s) => s.setBisectPendingBad);
  const setBisectPendingGood = useUiStore((s) => s.setBisectPendingGood);
  const [tagOpen, setTagOpen] = useState(false);
  const [branchOpen, setBranchOpen] = useState(false);
  const [resetOpen, setResetOpen] = useState(false);
  const allBranches = useRepoStore((s) => s.repos[path]?.branches ?? EMPTY_BRANCHES);
  const [rebaseEditor, setRebaseEditor] = useState<{
    preset: { hash: string; action: RebaseTodoAction } | null;
  } | null>(null);
  const [dropOpen, setDropOpen] = useState(false);
  const explain = useExplainSheet();
  const parentHash = commit.parents[0] ?? null;
  const isPartOfMulti = multiSelected && selectedHashes.size > 1;
  const cherryPickLabel = useMemo(
    () =>
      isPartOfMulti
        ? t("commitRow.cherryPickMany", { count: selectedHashes.size })
        : t("commitRow.cherryPickOne"),
    [isPartOfMulti, selectedHashes.size, t],
  );

  const cherryPickTargets = (): string[] => {
    if (isPartOfMulti) return Array.from(selectedHashes);
    return [commit.hash];
  };

  const handleBisectMark = (verdict: 'good' | 'bad' | 'skip') => {
    void (async () => {
      try {
        await bisectMark(path, verdict);
      } catch (e) {
        toastError(String(e));
      }
    })();
  };

  const handleBisectReset = () => {
    void (async () => {
      try {
        await bisectReset(path);
        toast.success(t("bisect.ended"));
      } catch (e) {
        toastError(String(e));
      }
    })();
  };

  const handleSetPending = (kind: 'bad' | 'good') => {
    if (kind === 'bad') {
      setBisectPendingBad(path, commit.hash);
      toast.info(t("commitRow.bisectBadToast"));
    } else {
      setBisectPendingGood(path, commit.hash);
      toast.info(t("commitRow.bisectGoodToast"));
    }
  };

  return (
    <>
        <ContextMenuContent className="w-56" onCloseAutoFocus={onCloseAutoFocus}>
          {!isPartOfMulti && (
            <ContextMenuItem onSelect={() => window.requestAnimationFrame(() => onCheckout(commit))} className="gap-2">
              <GitCommitHorizontal className="h-4 w-4 text-muted-foreground" />
              <span className="font-medium">{t("commitHistory.checkoutChoiceTitle")}…</span>
            </ContextMenuItem>
          )}
          <ContextMenuItem
            onSelect={() => {
              window.requestAnimationFrame(() => setBranchOpen(true));
            }}
            className="gap-2"
          >
            <GitBranch className="h-4 w-4 text-muted-foreground" />
            <span className="font-medium">{t("commitRow.branchFromHere")}</span>
          </ContextMenuItem>
          <ContextMenuItem
            onSelect={() => {
              window.requestAnimationFrame(() => setTagOpen(true));
            }}
            className="gap-2"
          >
            <Tag className="h-4 w-4 text-muted-foreground" />
            <span className="font-medium">{t("commitRow.addTag")}</span>
          </ContextMenuItem>
          <ContextMenuSeparator />
          <ContextMenuItem
            onSelect={() => {
              const targets = cherryPickTargets();
              onCherryPick(
                targets,
                isMergeCommit && targets.length === 1
                  ? { mainline: 1 }
                  : undefined,
              );
            }}
            className="gap-2"
          >
            <GitBranchPlus className="h-4 w-4 text-muted-foreground" />
            <span className="font-medium">{cherryPickLabel}</span>
          </ContextMenuItem>
          <ContextMenuItem
            onSelect={() => {
              void (async () => {
                try {
                  const out = await revertCommit(
                    path,
                    commit.hash,
                    isMergeCommit,
                  );
                  toastGitDone(t("commitRow.revertToast"), out);
                } catch (e) {
                  toastError(String(e));
                }
              })();
            }}
            className="gap-2 text-destructive focus:text-destructive focus:bg-destructive/10"
          >
            <Undo2 className="h-4 w-4" />
            <span className="font-medium">{t("commitRow.revertCommit")}</span>
          </ContextMenuItem>
          <ContextMenuItem
            onSelect={() => {
              window.requestAnimationFrame(() => setResetOpen(true));
            }}
            className="gap-2"
          >
            <History className="h-4 w-4 text-muted-foreground" />
            <span className="font-medium">{t("commitRow.resetTo")}</span>
          </ContextMenuItem>
          <ContextMenuSeparator />
          <ContextMenuItem
            onSelect={() => void copyText(commit.hash, t("hotkeys.historyCopyHashToast", { hash: commit.short_hash }), t("crash.copyFailed"))}
            className="gap-2"
          >
            <Copy className="h-4 w-4 text-muted-foreground" />
            <span className="font-medium">{t("reflog.copyHash")}</span>
          </ContextMenuItem>
          {onExportPatches && (
            <ContextMenuItem
              onSelect={() => onExportPatches(cherryPickTargets())}
              className="gap-2"
            >
              <FileDown className="h-4 w-4 text-muted-foreground" />
              <span className="font-medium">
                {isPartOfMulti
                  ? t("patches.exportCommits", { count: selectedHashes.size })
                  : t("patches.exportCommit")}
              </span>
            </ContextMenuItem>
          )}
          <ContextMenuItem
            onSelect={() => {
              window.requestAnimationFrame(() =>
                explain.open({
                  kind: "commit",
                  repoPath: path,
                  commitHash: commit.hash,
                  subject: commit.subject,
                }),
              );
            }}
            className="gap-2"
          >
            <Sparkles className="h-4 w-4 text-primary" />
            <span className="font-medium">{t("commitRow.explainCommit")}</span>
          </ContextMenuItem>

          <ContextMenuSeparator />
          <ContextMenuLabel className="text-xs text-muted-foreground">{t("commitRow.rebaseLabel")}</ContextMenuLabel>

          <ContextMenuItem
            disabled={!parentHash}
            onSelect={() => {
              window.requestAnimationFrame(() =>
                setRebaseEditor({ preset: null }),
              );
            }}
            className="gap-2"
            title={parentHash ? undefined : t("commitRow.rebaseRootHint")}
          >
            <ListOrdered className="h-4 w-4 text-muted-foreground" />
            <span className="font-medium">{t("commitRow.rebaseInteractive")}</span>
          </ContextMenuItem>
          <ContextMenuItem
            disabled={!parentHash}
            onSelect={() => {
              window.requestAnimationFrame(() =>
                setRebaseEditor({
                  preset: { hash: commit.hash, action: "reword" },
                }),
              );
            }}
            className="gap-2"
            title={parentHash ? undefined : t("commitRow.rebaseRootHint")}
          >
            <Pencil className="h-4 w-4 text-muted-foreground" />
            <span className="font-medium">{t("commitRow.rebaseReword")}</span>
          </ContextMenuItem>
          <ContextMenuItem
            disabled={!staged}
            onSelect={() => {
              void fixupStaged(path, commit.hash);
            }}
            className="gap-2"
            title={staged ? undefined : t("rebase.errors.nothingStaged")}
          >
            <Combine className="h-4 w-4 text-muted-foreground" />
            <span className="font-medium">{t("commitRow.rebaseFixupStaged")}</span>
          </ContextMenuItem>
          <ContextMenuItem
            disabled={!parentHash}
            onSelect={() => {
              window.requestAnimationFrame(() => setDropOpen(true));
            }}
            className="gap-2 text-destructive focus:text-destructive focus:bg-destructive/10"
            title={parentHash ? undefined : t("commitRow.rebaseRootHint")}
          >
            <Trash2 className="h-4 w-4" />
            <span className="font-medium">{t("commitRow.rebaseDrop")}</span>
          </ContextMenuItem>

          <ContextMenuSeparator />
          <ContextMenuLabel className="text-xs text-muted-foreground">{t("commitRow.bisectLabel")}</ContextMenuLabel>

          {bisectActive ? (
            <>
              <ContextMenuItem
                onSelect={() => handleBisectMark('good')}
                className="gap-2"
              >
                <CheckCircle2 className="h-4 w-4 text-git-added" />
                <span className="font-medium">{t("commitRow.markGood")}</span>
              </ContextMenuItem>
              <ContextMenuItem
                onSelect={() => handleBisectMark('bad')}
                className="gap-2"
              >
                <XCircle className="h-4 w-4 text-git-removed" />
                <span className="font-medium">{t("commitRow.markBad")}</span>
              </ContextMenuItem>
              <ContextMenuItem
                onSelect={() => handleBisectMark('skip')}
                className="gap-2"
              >
                <SkipForward className="h-4 w-4 text-muted-foreground" />
                <span className="font-medium">{t("commitRow.bisectSkip")}</span>
              </ContextMenuItem>
              <ContextMenuItem
                onSelect={handleBisectReset}
                className="gap-2 text-destructive focus:text-destructive focus:bg-destructive/10"
              >
                <RotateCcw className="h-4 w-4" />
                <span className="font-medium">{t("commitRow.endBisect")}</span>
              </ContextMenuItem>
            </>
          ) : (
            <>
              <ContextMenuItem
                onSelect={() => handleSetPending('bad')}
                className="gap-2"
              >
                <XCircle className="h-4 w-4 text-git-removed" />
                <span className="font-medium">{t("commitRow.setBadCommit")}</span>
                {bisectRole === 'pending-bad' && (
                  <AlertTriangle className="ml-auto h-3.5 w-3.5 text-muted-foreground" />
                )}
              </ContextMenuItem>
              <ContextMenuItem
                onSelect={() => handleSetPending('good')}
                className="gap-2"
              >
                <CheckCircle2 className="h-4 w-4 text-git-added" />
                <span className="font-medium">{t("commitRow.setGoodCommit")}</span>
                {bisectRole === 'pending-good' && (
                  <AlertTriangle className="ml-auto h-3.5 w-3.5 text-muted-foreground" />
                )}
              </ContextMenuItem>
            </>
          )}
        </ContextMenuContent>
      <CommitTagDialog
        open={tagOpen}
        onClose={() => setTagOpen(false)}
        path={path}
        commitHash={commit.hash}
        shortHash={commit.short_hash}
      />
      <NewBranchDialog
        open={branchOpen}
        onClose={() => setBranchOpen(false)}
        path={path}
        branches={allBranches}
        commitRef={commit.short_hash}
        commitLabel={commit.subject}
      />
      <ResetDialog
        open={resetOpen}
        onClose={() => setResetOpen(false)}
        path={path}
        commitHash={commit.hash}
      />
      {rebaseEditor ? (
        <RebaseInteractiveEditor
          open
          onClose={() => setRebaseEditor(null)}
          path={path}
          base={parentHash}
          preset={rebaseEditor.preset}
        />
      ) : null}
      <AlertDialog open={dropOpen} onOpenChange={setDropOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("commitRow.dropTitle")}</AlertDialogTitle>
            <AlertDialogDescription>
              {t("commitRow.dropDesc", {
                hash: commit.short_hash,
                subject: commit.subject,
              })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("common.cancel")}</AlertDialogCancel>
            <AlertDialogAction
              size="sm"
              variant="destructive"
              onClick={() => {
                if (parentHash) void dropCommit(path, parentHash, commit.hash);
              }}
            >
              {t("commitRow.dropConfirm")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      {explain.element}
    </>
  );
}
export const CommitRow = memo(CommitRowInner);
export const CompactCommitRow = memo(CompactCommitRowInner);
export const CommitRowActions = memo(CommitRowActionsInner);
