import {
  GitCommitHorizontal,
  Loader2,
  Plus,
  Sparkles,
  Trash2,
  TriangleAlert,
} from "lucide-react";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { ChunkedList } from "@/components/ui/chunked-list";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Textarea } from "@/components/ui/textarea";
import {
  addSplitGroup,
  applySplitPlan,
  collectSplitInputs,
  createManualSplitPlan,
  moveUnits,
  planIssues,
  planSplitFromUnits,
  removeSplitGroup,
  renameSplitGroup,
  runnableGroups,
  unitLabel,
  unitTotals,
  type SplitApplyProgress,
  type CommitSplitSnapshot,
  type SplitPlan,
  type SplitUnit,
} from "@/lib/commit-split";
import { toastError, translateKnownError } from "@/lib/error-toast";
import { useRepoStore } from "@/lib/repo-store";
import { cn } from "@/lib/utils";
import { SpinIcon } from "@/components/motion/kit";
import { CommitMessageGuidance } from "./commit-message-guidance";
import { joinCommitMessage, splitCommitMessage } from "@/lib/commit-message";

type Phase = "loading" | "planning" | "ready" | "applying" | "empty" | "failed";

async function refreshRepo(path: string): Promise<void> {
  const store = useRepoStore.getState();
  await store.reloadStatus(path);
  if (store.repos[path]) await store.reload(path, true);
}

export interface CommitSplitResult {
  committed: number;
  cancelled: boolean;
}

export function CommitSplitDialog({
  open,
  onOpenChange,
  path,
  ownerRepoPath = path,
  onApplied,
  aiAvailable = false,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  path: string;
  ownerRepoPath?: string;
  onApplied?: (result: CommitSplitResult) => void;
  aiAvailable?: boolean;
}) {
  const { t } = useTranslation();
  const [phase, setPhase] = useState<Phase>("loading");
  const [units, setUnits] = useState<SplitUnit[]>([]);
  const [plan, setPlan] = useState<SplitPlan | null>(null);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [unstagedNotice, setUnstagedNotice] = useState(false);
  const [selection, setSelection] = useState<ReadonlySet<string>>(new Set());
  const [progress, setProgress] = useState<SplitApplyProgress | null>(null);
  const [collectedSnapshot, setCollectedSnapshot] = useState<{ path: string; ownerRepoPath: string; snapshot: CommitSplitSnapshot } | null>(null);
  const cancelRef = useRef(false);
  const requestEpochRef = useRef(0);
  const applyingRef = useRef(false);
  const contextRef = useRef({ open, path, ownerRepoPath });
  contextRef.current = { open, path, ownerRepoPath };
  const ownsRequest = useCallback((epoch: number, sourcePath: string, sourceOwnerRepoPath: string) =>
    requestEpochRef.current === epoch && contextRef.current.open && contextRef.current.path === sourcePath &&
    contextRef.current.ownerRepoPath === sourceOwnerRepoPath &&
    useRepoStore.getState().activePath === sourceOwnerRepoPath, []);

  const unitById = useMemo(() => new Map(units.map((unit) => [unit.id, unit])), [units]);
  const totals = useMemo(() => unitTotals(units), [units]);
  const issues = useMemo(
    () => (plan ? planIssues(plan, units) : ["empty"]),
    [plan, units],
  );

  const requestPlan = useCallback(
    async (available: SplitUnit[], epoch = ++requestEpochRef.current) => {
      if (!ownsRequest(epoch, path, ownerRepoPath)) return;
      setPhase("planning");
      setError(null);
      try {
        const result = await planSplitFromUnits(available, { repoPath: path });
        if (!ownsRequest(epoch, path, ownerRepoPath)) return;
        setPlan(result.plan);
        setWarnings(result.warnings);
        setPhase("ready");
      } catch (cause) {
        if (!ownsRequest(epoch, path, ownerRepoPath)) return;
        setError(translateKnownError(cause instanceof Error ? cause.message : String(cause)));
        setPhase("ready");
      }
    },
    [path, ownerRepoPath, ownsRequest],
  );

  const collectAndPlan = useCallback(async (epoch = ++requestEpochRef.current) => {
    if (!ownsRequest(epoch, path, ownerRepoPath)) return;
    cancelRef.current = false;
    setPhase("loading");
    setUnits([]);
    setCollectedSnapshot(null);
    setPlan(null);
    setWarnings([]);
    setError(null);
    setSelection(new Set());
    setProgress(null);

    try {
      const collected = await collectSplitInputs(path, { shouldCancel: () => !ownsRequest(epoch, path, ownerRepoPath) });
      if (!ownsRequest(epoch, path, ownerRepoPath)) return;
      setUnits(collected.units);
      setCollectedSnapshot({ path, ownerRepoPath, snapshot: collected.snapshot });
      setUnstagedNotice(collected.hadStaged);
      if (collected.units.length === 0) {
        setPhase("empty");
        return;
      }
      setPlan(createManualSplitPlan(collected.units));
      setPhase("ready");
    } catch (cause) {
      if (!ownsRequest(epoch, path, ownerRepoPath)) return;
      setError(translateKnownError(cause instanceof Error ? cause.message : String(cause)));
      setPhase("failed");
    }
  }, [path, ownerRepoPath, ownsRequest]);

  useEffect(() => {
    if (!open) return;
    void collectAndPlan();

    return () => {
      requestEpochRef.current += 1;
    };
  }, [open, path, ownerRepoPath, collectAndPlan]);

  const toggleUnit = useCallback((unitId: string) => {
    setSelection((current) => {
      const next = new Set(current);
      if (next.has(unitId)) next.delete(unitId);
      else next.add(unitId);
      return next;
    });
  }, []);

  const moveSelection = useCallback(
    (unitIds: readonly string[], targetGroupId: string) => {
      setPlan((current) => (current ? moveUnits(current, unitIds, targetGroupId) : current));
      setSelection(new Set());
    },
    [],
  );

  const editMessagePart = useCallback((groupId: string, part: "subject" | "body", value: string) => {
    setPlan((current) => {
      const group = current?.groups.find((item) => item.id === groupId);
      if (!current || !group) return current;
      const parts = { ...splitCommitMessage(group.message), [part]: value };
      return renameSplitGroup(current, groupId, joinCommitMessage(parts.subject, parts.body));
    });
  }, []);

  const apply = useCallback(async () => {
    if (!plan || !collectedSnapshot || collectedSnapshot.path !== path || collectedSnapshot.ownerRepoPath !== ownerRepoPath || applyingRef.current) return;
    const epoch = ++requestEpochRef.current;
    if (!ownsRequest(epoch, path, ownerRepoPath)) return;
    applyingRef.current = true;
    cancelRef.current = false;
    setPhase("applying");
    setProgress(null);
    try {
      const result = await applySplitPlan({
        path,
        plan,
        units,
        snapshot: collectedSnapshot.snapshot,
        onProgress: (next) => { if (ownsRequest(epoch, path, ownerRepoPath)) setProgress(next); },
        shouldCancel: () => cancelRef.current || !ownsRequest(epoch, path, ownerRepoPath),
      });
      await refreshRepo(path).catch(cause => {
        if (ownsRequest(epoch, path, ownerRepoPath)) toastError(cause instanceof Error ? cause.message : String(cause));
      });
      if (!ownsRequest(epoch, path, ownerRepoPath)) return;
      if (result.cancelled) {
        toast.warning(t("commitSplit.cancelledToast", { count: result.committed }), {
          description: t("commitSplit.cancelledHint"),
        });
      } else {
        toast.success(t("commitSplit.doneToast", { count: result.committed }));
      }
      onApplied?.({ committed: result.committed, cancelled: result.cancelled });
      onOpenChange(false);
    } catch (cause) {
      await refreshRepo(path).catch(() => {});
      if (!ownsRequest(epoch, path, ownerRepoPath)) return;
      const message = translateKnownError(cause instanceof Error ? cause.message : String(cause));
      setError(message);
      setPhase("failed");
      toastError(message);
    } finally {
      applyingRef.current = false;
    }
  }, [onApplied, onOpenChange, path, ownerRepoPath, plan, t, units, collectedSnapshot, ownsRequest]);

  const groups = plan?.groups ?? [];
  const busy = phase === "loading" || phase === "planning" || phase === "applying";
  const canApply = phase === "ready" && collectedSnapshot?.path === path && collectedSnapshot.ownerRepoPath === ownerRepoPath && issues.length === 0 && runnableGroups(plan ?? { groups: [] }).length > 0;

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && applyingRef.current) return;
        if (!next) { contextRef.current.open = false; requestEpochRef.current += 1; }
        onOpenChange(next);
      }}
    >
      <DialogContent className="flex max-h-[86vh] w-[min(760px,95vw)] max-w-[min(760px,95vw)] flex-col gap-3">
        <DialogHeader>
          <DialogTitle>{t("commitSplit.title")}</DialogTitle>
          <DialogDescription>
            {t("commitSplit.description", {
              units: totals.units,
              files: totals.files,
            })}
          </DialogDescription>
        </DialogHeader>

        {unstagedNotice ? (
          <p className="rounded-md bg-git-modified/10 px-2 py-1.5 text-[0.6875rem] text-git-modified">
            {t("commitSplit.unstagedNotice")}
          </p>
        ) : null}

        {phase === "loading" || phase === "planning" ? (
          <div className="flex flex-1 items-center justify-center gap-2 py-10 text-xs text-muted-foreground">
            <SpinIcon icon={Loader2} className="size-4" />
            {phase === "loading" ? t("commitSplit.loading") : t("commitSplit.planning")}
          </div>
        ) : null}

        {phase === "empty" ? (
          <p className="py-10 text-center text-xs text-muted-foreground">
            {t("commitSplit.noChanges")}
          </p>
        ) : null}

        {phase === "failed" ? (
          <div className="space-y-2 py-6">
            <p className="flex items-start gap-2 rounded-md bg-destructive/10 px-2 py-1.5 text-[0.6875rem] text-destructive">
              <TriangleAlert className="mt-px size-3.5 shrink-0" />
              <span className="min-w-0 break-words">{error}</span>
            </p>
            <Button
              type="button"
              size="xs"
              variant="outline"
              onClick={() => void collectAndPlan()}
            >
              <Sparkles />
              {t("commitSplit.retry")}
            </Button>
          </div>
        ) : null}

        {phase === "applying" ? (
          <div className="space-y-2 py-8 text-center">
            <div className="flex items-center justify-center gap-2 text-xs text-muted-foreground">
              <SpinIcon icon={Loader2} className="size-4" />
              {progress
                ? t(`commitSplit.progress.${progress.phase}`, {
                    index: progress.groupIndex + 1,
                    total: progress.groupCount,
                  })
                : t("commitSplit.applying")}
            </div>
            {progress ? (
              <p className="truncate text-[0.6875rem] font-medium">{progress.message.split("\n")[0]}</p>
            ) : null}
            <p className="text-[0.6875rem] text-muted-foreground">{t("commitSplit.cancelHint")}</p>
            <Button
              type="button"
              size="xs"
              variant="outline"
              onClick={() => {
                cancelRef.current = true;
              }}
            >
              {t("commitSplit.cancelRun")}
            </Button>
          </div>
        ) : null}

        {phase === "ready" ? (
          <div className="min-h-0 flex-1 space-y-2 overflow-y-auto pr-1">
            <p className="text-xs text-muted-foreground">{t("commitSplit.manualHint")}</p>
            {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
            {aiAvailable && <Button type="button" size="xs" variant="outline" onClick={() => void requestPlan(units)}>
              <Sparkles />{t("commitSplit.aiSuggest")}
            </Button>}
            {warnings.length > 0 ? (
              <p className="rounded-md bg-muted px-2 py-1.5 text-[0.6875rem] text-muted-foreground">
                {t("commitSplit.warnings", { list: warnings.join(", ") })}
              </p>
            ) : null}
            {groups.map((group, index) => (
              <SplitGroupCard
                key={group.id}
                index={index}
                groupId={group.id}
                message={group.message}
                rationale={group.rationale}
                unitIds={group.unitIds}
                unitById={unitById}
                groups={groups.map((other) => ({ id: other.id, message: other.message }))}
                selection={selection}
                onToggleUnit={toggleUnit}
                onMove={moveSelection}
                onMessageChange={(value) =>
                  setPlan((current) =>
                    current ? renameSplitGroup(current, group.id, value) : current,
                  )
                }
                onSubjectChange={(value) => editMessagePart(group.id, "subject", value)}
                onBodyChange={(value) => editMessagePart(group.id, "body", value)}
                onDelete={() =>
                  setPlan((current) =>
                    current
                      ? removeSplitGroup(current, group.id, t("commitSplit.collectMessage"))
                      : current,
                  )
                }
                canDelete={groups.length > 1}
              />
            ))}
            <Button
              type="button"
              size="xs"
              variant="outline"
              onClick={() =>
                setPlan((current) =>
                  current ? addSplitGroup(current, t("commitSplit.newGroupMessage")) : current,
                )
              }
            >
              <Plus />
              {t("commitSplit.addGroup")}
            </Button>
          </div>
        ) : null}

        <DialogFooter className="items-center gap-2 sm:justify-between">
          <span className="text-[0.6875rem] text-muted-foreground">
            {issues.includes("coverage") || issues.includes("duplicate")
              ? t("commitSplit.issueCoverage")
              : issues.includes("message")
                ? t("commitSplit.issueMessage")
                : phase === "ready"
                  ? t("commitSplit.summary", {
                      count: runnableGroups(plan ?? { groups: [] }).length,
                      additions: totals.additions,
                      deletions: totals.deletions,
                    })
                  : ""}
          </span>
          <span className="flex items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => onOpenChange(false)}
              disabled={phase === "applying"}
            >
              {t("common.cancel")}
            </Button>
            <Button
              type="button"
              size="sm"
              onClick={() => void apply()}
              disabled={!canApply || busy}
            >
              <GitCommitHorizontal />
              {t("commitSplit.apply")}
            </Button>
          </span>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

const SPLIT_ROW_REM = 1.75;

const SplitUnitRow = memo(function SplitUnitRow({ unit, selected, onToggle }: {
  unit: SplitUnit;
  selected: boolean;
  onToggle: (unitId: string) => void;
}) {
  const { t } = useTranslation();
  return (
    <li
      role="listitem"
      draggable
      onDragStart={(event) => {
        event.dataTransfer.setData("text/x-l8git-split-unit", unit.id);
        event.dataTransfer.effectAllowed = "move";
      }}
      className={cn(
        "flex cursor-grab items-center active:cursor-grabbing gap-2 rounded-md px-1.5 py-1 text-[0.6875rem] hover:bg-muted/60",
        selected && "bg-primary/10",
      )}
    >
      <Checkbox
        checked={selected}
        onCheckedChange={() => onToggle(unit.id)}
        className="size-3.5"
      />
      <span className="min-w-0 flex-1 truncate font-mono" title={unit.preview}>
        {unitLabel(unit)}
      </span>
      {unit.kind === "file" ? (
        <Badge variant="outline" className="h-4 px-1 text-[0.59375rem]">
          {unit.untracked ? t("commitSplit.newFile") : t("commitSplit.wholeFile")}
        </Badge>
      ) : null}
      <span className="shrink-0 tabular-nums text-git-added">+{unit.additions}</span>
      <span className="shrink-0 tabular-nums text-git-removed">-{unit.deletions}</span>
    </li>
  );
});

function SplitGroupCard({
  index,
  groupId,
  message,
  rationale,
  unitIds,
  unitById,
  groups,
  selection,
  onToggleUnit,
  onMove,
  onMessageChange,
  onSubjectChange,
  onBodyChange,
  onDelete,
  canDelete,
}: {
  index: number;
  groupId: string;
  message: string;
  rationale: string;
  unitIds: readonly string[];
  unitById: Map<string, SplitUnit>;
  groups: { id: string; message: string }[];
  selection: ReadonlySet<string>;
  onToggleUnit: (unitId: string) => void;
  onMove: (unitIds: readonly string[], targetGroupId: string) => void;
  onMessageChange: (value: string) => void;
  onSubjectChange: (value: string) => void;
  onBodyChange: (value: string) => void;
  onDelete: () => void;
  canDelete: boolean;
}) {
  const { t } = useTranslation();
  const [dropActive, setDropActive] = useState(false);
  const selectedHere = unitIds.filter((id) => selection.has(id));
  const targets = groups.filter((group) => group.id !== groupId);
  const parts = splitCommitMessage(message);
  const messageRef = useRef<HTMLTextAreaElement>(null);

  return (
    <section
      onDragOver={(event) => {
        event.preventDefault();
        setDropActive(true);
      }}
      onDragLeave={() => setDropActive(false)}
      onDrop={(event) => {
        event.preventDefault();
        setDropActive(false);
        const dragged = event.dataTransfer.getData("text/x-l8git-split-unit");
        if (!dragged) return;
        const ids = selection.has(dragged) ? [...selection] : [dragged];
        onMove(ids, groupId);
      }}
      className={cn(
        "space-y-2 rounded-lg border border-border/60 bg-card/40 p-2.5",
        dropActive && "border-primary/60 bg-primary/5",
      )}
    >
      <header className="flex items-start gap-2">
        <Badge variant="secondary" className="mt-1 shrink-0 font-mono">
          {index + 1}
        </Badge>
        <Textarea
          ref={messageRef}
          value={message}
          onChange={(event) => onMessageChange(event.target.value)}
          rows={2}
          placeholder={t("commitSplit.messagePlaceholder")}
          aria-label={t("commitPanel.messageLabel")}
          className="min-h-14 flex-1 text-xs"
        />
        {canDelete ? (
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            className="mt-1 text-muted-foreground hover:text-destructive"
            onClick={onDelete}
            title={t("commitSplit.deleteGroup")}
          >
            <Trash2 />
          </Button>
        ) : null}
      </header>

      <CommitMessageGuidance subject={parts.subject} body={parts.body} onSubjectChange={onSubjectChange} onBodyChange={onBodyChange}
        bodyStartsAfterBlankLine={/^[^\n]*\n[ \t]*\n/.test(message.replace(/\r\n?/g, "\n"))}
        onEditCoAuthor={({ field, start, text }) => {
          const input = messageRef.current;
          if (!input) return;
          const offset = field === "subject" ? 0 : input.value.length - parts.body.length;
          input.focus();
          input.setSelectionRange(offset + start, offset + start + text.length);
        }}
        compact />

      {rationale ? (
        <p className="pl-1 text-[0.6875rem] text-muted-foreground">{rationale}</p>
      ) : null}

      {unitIds.length === 0 ? (
        <p className="pl-1 text-[0.6875rem] text-muted-foreground">{t("commitSplit.emptyGroup")}</p>
      ) : (
        <ChunkedList
          className=""
          rowsClassName="space-y-1"
          gap="0.25rem"
          rowRem={SPLIT_ROW_REM}
          items={unitIds}
          getKey={(unitId) => unitId}
          renderItem={(unitId) => {
            const unit = unitById.get(unitId);
            return unit ? (
              <SplitUnitRow key={unitId} unit={unit} selected={selection.has(unitId)} onToggle={onToggleUnit} />
            ) : null;
          }}
        />
      )}

      {targets.length > 0 ? (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="xs"
              disabled={selectedHere.length === 0}
              className="text-muted-foreground"
            >
              {t("commitSplit.moveSelected", { count: selectedHere.length })}
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start">
            {targets.map((target, targetIndex) => (
              <DropdownMenuItem
                key={target.id}
                onClick={() => onMove(selectedHere, target.id)}
              >
                <span className="truncate">
                  {groups.findIndex((g) => g.id === target.id) + 1} ·{" "}
                  {target.message.split("\n")[0] || t("commitSplit.unnamedGroup", { index: targetIndex + 1 })}
                </span>
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      ) : null}
    </section>
  );
}
