import { Check, Loader2, Trash2 } from "lucide-react";
import { memo, useMemo } from "react";
import { useTranslation } from "react-i18next";

import { AgentsEnter } from "@/components/agents/ui/agents-enter";
import { UnifiedDiffBody } from "@/components/repo/commit/unified-diff-body";
import { Button } from "@/components/ui/button";
import { ChunkedList } from "@/components/ui/chunked-list";
import {
  hunkCounts,
  hunkDiffText,
  type AgentReviewFile,
} from "@/lib/agents/agent-review";
import type { ParsedDiff, ParsedHunk } from "@/lib/unified-diff";
import { cn } from "@/lib/utils";
import { SpinIcon } from "@/components/motion/kit";
import { workspaceScale } from "@/lib/responsive-workspace";
import { useWorkspacePrefs } from "@/lib/workspace-prefs";

// Plain diff rows include their line height and vertical padding at 100% scale.
const LINE_HEIGHT_PX = 20;
const BODY_PADDING_PX = 16;
const MAX_BLOCK_HEIGHT_PX = 520;

function blockHeight(lineCount: number, scale: number): number {
  return Math.min(MAX_BLOCK_HEIGHT_PX, lineCount * LINE_HEIGHT_PX + BODY_PADDING_PX) * scale;
}

function HunkActions({
  accepted,
  locked,
  onAccept,
  onDiscard,
  acceptLabel,
  discardLabel,
}: {
  accepted: boolean;
  locked: boolean;
  onAccept: () => void;
  onDiscard: () => void;
  acceptLabel: string;
  discardLabel: string;
}) {
  return (
    <div className="flex max-w-full shrink-0 flex-wrap items-center gap-1">
      <Button
        type="button"
        variant={accepted ? "success" : "outline"}
        size="xs"
        disabled={locked}
        onClick={onAccept}
      >
        <Check />
        {acceptLabel}
      </Button>
      <Button
        type="button"
        variant="outline"
        size="xs"
        disabled={locked}
        onClick={onDiscard}
        className="text-destructive hover:bg-destructive/10 hover:text-destructive"
      >
        <Trash2 />
        {discardLabel}
      </Button>
    </div>
  );
}

const hunkKey = (hunk: ParsedHunk, hunkIdx: number) => `${hunk.header}:${hunkIdx}`;

const HUNK_CHROME_PX = 46;

function averageHunkRem(hunks: readonly ParsedHunk[]): number {
  const total = hunks.reduce((sum, hunk) => sum + blockHeight(hunk.lines.length + 1, 1) + HUNK_CHROME_PX, 0);
  return total / Math.max(1, hunks.length) / 16;
}

const HunkCard = memo(function HunkCard({
  hunk,
  hunkIdx,
  filePath,
  accepted,
  locked,
  uiScale,
  onAcceptHunk,
  onDiscardHunk,
}: {
  hunk: ParsedHunk;
  hunkIdx: number;
  filePath: string;
  accepted: boolean;
  locked: boolean;
  uiScale: number;
  onAcceptHunk: (hunkIdx: number) => void;
  onDiscardHunk: (hunkIdx: number) => void;
}) {
  const { t } = useTranslation();
  const counts = useMemo(() => hunkCounts(hunk), [hunk]);
  const text = useMemo(() => hunkDiffText(hunk), [hunk]);

  return (
    <div
      className={cn(
        "rounded-[var(--ag-r-md)] border border-[var(--ag-line)] bg-[var(--ag-surface)] shadow-[inset_0_1px_0_rgb(255_255_255_/_0.08)] transition-[transform,border-color,box-shadow] duration-200 hover:border-[var(--ag-line-strong)] overflow-hidden rounded-lg",
        accepted && "ring-1 ring-git-added/40",
      )}
    >
      <div className="border-[var(--ag-line)] flex flex-wrap items-center gap-2 border-b px-3 py-1.5">
        <span className="shrink-0 text-[0.6875rem] font-medium">
          {t("agentReview.hunkLabel", { index: hunkIdx + 1 })}
        </span>
        <span className="min-w-20 flex-1 truncate font-mono text-[0.65625rem] text-muted-foreground">
          {hunk.header}
        </span>
        <span className="shrink-0 text-[0.6875rem] tabular-nums">
          <span className="text-git-added">+{counts.additions}</span>{" "}
          <span className="text-git-removed">-{counts.deletions}</span>
        </span>
        <HunkActions
          accepted={accepted}
          locked={locked}
          onAccept={() => onAcceptHunk(hunkIdx)}
          onDiscard={() => onDiscardHunk(hunkIdx)}
          acceptLabel={t("agentReview.accept")}
          discardLabel={t("agentReview.discard")}
        />
      </div>
      <div style={{ height: blockHeight(hunk.lines.length + 1, uiScale) }}>
        <UnifiedDiffBody
          loading={false}
          failed={false}
          isBinary={false}
          unifiedText={text}
          untrackedPlain={null}
          emptyHint={t("agentReview.emptyDiff")}
          failedHint={t("agentReview.diffFailed")}
          filePath={filePath}
        />
      </div>
    </div>
  );
});

export function AgentReviewDiffPane({
  file,
  parsed,
  untrackedPlain,
  isBinary,
  loading,
  failed,
  locked,
  fileAccepted,
  acceptedHunks,
  onAcceptFile,
  onDiscardFile,
  onAcceptHunk,
  onDiscardHunk,
}: {
  file: AgentReviewFile | null;
  parsed: ParsedDiff | null;
  untrackedPlain: string | null;
  isBinary: boolean;
  loading: boolean;
  failed: boolean;
  locked: boolean;
  fileAccepted: boolean;
  acceptedHunks: ReadonlySet<number>;
  onAcceptFile: () => void;
  onDiscardFile: () => void;
  onAcceptHunk: (hunkIdx: number) => void;
  onDiscardHunk: (hunkIdx: number) => void;
}) {
  const { t } = useTranslation();
  const uiScale = workspaceScale(useWorkspacePrefs((state) => state.uiScale));

  if (!file) {
    return (
      <AgentsEnter className="flex h-full items-center justify-center px-6 text-center text-xs text-muted-foreground">
        {t("agentReview.selectFile")}
      </AgentsEnter>
    );
  }

  const hunks = parsed?.hunks ?? [];

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="border-[var(--ag-line)] flex shrink-0 flex-wrap items-center gap-2 border-b px-3 py-2">
        <span className="min-w-20 flex-1 truncate font-mono text-[0.6875rem]" title={file.path}>
          {file.path}
        </span>
        <span className="shrink-0 text-[0.6875rem] tabular-nums">
          <span className="text-git-added">+{file.additions}</span>{" "}
          <span className="text-git-removed">-{file.deletions}</span>
        </span>
        <HunkActions
          accepted={fileAccepted}
          locked={locked}
          onAccept={onAcceptFile}
          onDiscard={onDiscardFile}
          acceptLabel={t("agentReview.acceptFile")}
          discardLabel={t("agentReview.discardFile")}
        />
      </div>

      {loading ? (
        <div className="flex flex-1 items-center justify-center">
          <SpinIcon icon={Loader2} className="size-5 text-primary/50" />
        </div>
      ) : failed ? (
        <div className="flex flex-1 items-center justify-center px-6 text-center text-xs text-muted-foreground">
          {t("agentReview.diffFailed")}
        </div>
      ) : isBinary ? (
        <div className="flex flex-1 items-center justify-center text-xs text-muted-foreground">
          {t("agentReview.binaryFile")}
        </div>
      ) : untrackedPlain !== null ? (
        <div className="[scrollbar-color:color-mix(in_oklab,var(--foreground)_16%,transparent)_transparent] [scrollbar-width:thin] min-h-0 flex-1 overflow-y-auto p-2">
          <div className="rounded-[var(--ag-r-md)] border border-[var(--ag-line)] bg-[var(--ag-surface)] shadow-[inset_0_1px_0_rgb(255_255_255_/_0.08)] transition-[transform,border-color,box-shadow] duration-200 hover:border-[var(--ag-line-strong)] overflow-hidden rounded-lg">
            <div className="border-[var(--ag-line)] border-b px-3 py-1.5 text-[0.6875rem] text-muted-foreground">
              {t("agentReview.untrackedFile")}
            </div>
            <div style={{ height: blockHeight(untrackedPlain.split("\n").length, uiScale) }}>
              <UnifiedDiffBody
                loading={false}
                failed={false}
                isBinary={false}
                unifiedText={null}
                untrackedPlain={untrackedPlain}
                emptyHint={t("agentReview.emptyDiff")}
                failedHint={t("agentReview.diffFailed")}
                filePath={file.path}
              />
            </div>
          </div>
        </div>
      ) : hunks.length === 0 ? (
        <div className="flex flex-1 items-center justify-center px-6 text-center text-xs text-muted-foreground">
          {t("agentReview.emptyDiff")}
        </div>
      ) : (
        <div className="[scrollbar-color:color-mix(in_oklab,var(--foreground)_16%,transparent)_transparent] [scrollbar-width:thin] min-h-0 flex-1 overflow-y-auto p-2">
          <ChunkedList
            as="div"
            className=""
            rowsClassName="space-y-2"
            gap="0.5rem"
            rowRem={averageHunkRem(hunks)}
            items={hunks}
            getKey={hunkKey}
            renderItem={(hunk, hunkIdx) => (
              <HunkCard
                key={hunkKey(hunk, hunkIdx)}
                hunk={hunk}
                hunkIdx={hunkIdx}
                filePath={file.path}
                accepted={acceptedHunks.has(hunkIdx)}
                locked={locked}
                uiScale={uiScale}
                onAcceptHunk={onAcceptHunk}
                onDiscardHunk={onDiscardHunk}
              />
            )}
          />
        </div>
      )}
    </div>
  );
}
