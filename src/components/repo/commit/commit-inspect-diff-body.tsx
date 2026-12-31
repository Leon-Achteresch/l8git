import { memo, useCallback, useLayoutEffect, useMemo, useRef } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { useTranslation } from "react-i18next";
import type { AgentCodeToken } from "@/lib/agents/agent-code-types";
import { hunkContext, layoutDiff, type DiffFileHeader } from "@/lib/diff-file-header";
import { workspaceScale } from "@/lib/responsive-workspace";
import { parseUnifiedDiff, type DiffLine } from "@/lib/unified-diff";
import { cn } from "@/lib/utils";
import type { WordDiffSegment } from "@/lib/word-diff";
import { useWorkspacePrefs } from "@/lib/workspace-prefs";
import { useDiffRowSlots } from "./diff-row-slots";
import { CodeText, useSyntaxLookup, useWordDiffLookup, type LineLookups } from "./unified-diff-body";

const LINE_HEIGHT_PX = 20;

const codeLine = "box-border block min-h-5 flex-1 whitespace-pre py-0.5 pl-2 pr-4 font-mono text-[0.6875rem] leading-4";
const hunkRow =
  "bg-[color-mix(in_oklab,var(--muted)_40%,var(--background))] shadow-[inset_0_1px_color-mix(in_oklab,var(--border)_60%,transparent)]";

const LINE_TONE = {
  ctx: "text-foreground/80",
  add: "bg-git-added-subtle/40 text-git-added",
  del: "bg-git-removed-subtle/40 text-git-removed",
};

function useDiffHeaderText() {
  const { t } = useTranslation();
  return useCallback(
    ({ path, notes }: DiffFileHeader) =>
      [
        path,
        ...notes.map((note) => {
          switch (note.kind) {
            case "renamed":
              return t("diff.renamedFrom", { path: note.from });
            case "copied":
              return t("diff.copiedFrom", { path: note.from });
            case "created":
              return t("diff.newFile");
            case "deleted":
              return t("diff.deletedFile");
            case "binary":
              return t("diff.binaryFile");
            default:
              return t("diff.fileModeChangedFrom", { before: note.before, after: note.after });
          }
        }),
      ]
        .filter(Boolean)
        .join(" · "),
    [t],
  );
}

const DiffLineRow = memo(function DiffLineRow({
  line,
  header,
  segments,
  tokens,
}: {
  line: DiffLine;
  header?: string;
  segments: WordDiffSegment[] | null;
  tokens: AgentCodeToken[] | undefined;
}) {
  if (line.kind === "hunk" || line.kind === "meta") {
    return (
      <div className={cn("flex min-w-full", line.kind === "hunk" && hunkRow)}>
        <span aria-hidden className="w-18 shrink-0" />
        <div className={cn(codeLine, "truncate text-muted-foreground", header && "font-sans text-xs")}>
          {header ?? (line.kind === "hunk" ? hunkContext(line.text) : line.text)}
        </div>
      </div>
    );
  }
  return (
    <div className={cn("flex w-max min-w-full", LINE_TONE[line.kind])}>
      <span aria-hidden className="flex shrink-0 select-none py-0.5 font-mono text-[0.6875rem] leading-4 tabular-nums text-muted-foreground">
        <span className="w-9 pr-1.5 text-right">{line.oldLineNo ?? ""}</span>
        <span className="w-9 pr-1.5 text-right">{line.newLineNo ?? ""}</span>
      </span>
      <div className={codeLine}>
        <CodeText text={line.text} segments={segments} kind={line.kind} tokens={tokens} />
      </div>
    </div>
  );
});

function DiffRows({
  lines,
  rows,
  headers,
  movedLines,
  wordDiffAt,
  syntaxAt,
  coloring,
}: LineLookups & {
  lines: readonly DiffLine[];
  rows: readonly number[];
  headers: ReadonlyMap<number, string>;
  movedLines: ReadonlySet<number>;
}) {
  const lineHeight = LINE_HEIGHT_PX * workspaceScale(useWorkspacePrefs((state) => state.uiScale));
  const scrollerRef = useRef<HTMLDivElement>(null);
  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollerRef.current,
    estimateSize: () => lineHeight,
    overscan: 6,
  });
  useLayoutEffect(() => { virtualizer.measure(); }, [lineHeight, virtualizer]);
  const items = virtualizer.getVirtualItems();
  const slots = useDiffRowSlots(items.map((vi) => vi.index), scrollerRef);

  return (
    <div
      ref={scrollerRef}
      data-diff-scroller
      aria-busy={coloring || undefined}
      tabIndex={0}
      className="h-full min-h-0 min-w-0 overflow-auto -outline-offset-1 focus-visible:outline-1 focus-visible:outline-ring"
    >
      <div style={{ height: virtualizer.getTotalSize(), position: "relative" }}>
        {items.map((vi) => {
          const index = rows[vi.index];
          const line = lines[index];
          if (!line) return null;
          return (
            <div
              key={slots.get(vi.index)}
              data-index={vi.index}
              style={{ position: "absolute", top: vi.start, left: 0, right: 0, height: lineHeight }}
              data-moved={movedLines.has(index) || undefined}
              className={movedLines.has(index) ? "diff-moved-line" : undefined}
            >
              <DiffLineRow line={line} header={headers.get(index)} segments={wordDiffAt(index)} tokens={syntaxAt(index)} />
            </div>
          );
        })}
      </div>
    </div>
  );
}

export const CommitInspectDiffBody = memo(function CommitInspectDiffBody({
  unifiedText,
  filePath,
  movedLines,
  emptyHint,
}: {
  unifiedText: string;
  filePath: string;
  movedLines: ReadonlySet<number>;
  emptyHint: string;
}) {
  const { t } = useTranslation();
  const headerText = useDiffHeaderText();
  const lines = useMemo(() => (unifiedText.trim() ? parseUnifiedDiff(unifiedText) : []), [unifiedText]);
  const { rows, headers } = useMemo(() => {
    const layout = layoutDiff(lines, true);
    return { rows: layout.rows, headers: new Map([...layout.headers].map(([index, header]) => [index, headerText(header)])) };
  }, [lines, headerText]);
  const wordDiffAt = useWordDiffLookup(lines);
  const syntax = useSyntaxLookup(lines, filePath);
  if (lines.length === 0) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-1 px-6 text-center text-xs text-muted-foreground">
        <p className="font-medium text-foreground">{t("diff.noChangesTitle")}</p>
        <p>{emptyHint}</p>
      </div>
    );
  }
  return <DiffRows lines={lines} rows={rows} headers={headers} movedLines={movedLines} wordDiffAt={wordDiffAt} {...syntax} />;
});
