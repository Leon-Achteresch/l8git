import { Button } from "@/components/ui/button";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import { Skeleton } from "@/components/ui/skeleton";
import {
  buildHunkPatch,
  buildPatchesForSelection,
  buildPatchesForDiscard,
  flattenParsedDiff,
  isModeOnlyDiff,
  linesFromUntracked,
  parseUnifiedDiff,
  parseDiffWithHunks,
  type DiffLine,
  type InteractiveDiffLine,
  type ParsedDiff,
} from "@/lib/unified-diff";
import { codePieces } from "@/lib/diff-code-pieces";
import { includeRow } from "@/lib/virtual-focus-row";
import { useSkipTransitionOnRecycle } from "@/lib/virtual-pool";
import { diffWords, pairChangedLines, type WordDiffSegment } from "@/lib/word-diff";
import { defaultRangeExtractor, useVirtualizer, type Range } from "@tanstack/react-virtual";
import { Minus, Plus, Trash2 } from "lucide-react";
import {
  memo,
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import { codeTokenClass, MAX_HIGHLIGHT_CHARS, useAgentCodeTokens } from "@/components/agents/ui/agent-code";
import type { AgentCodeToken } from "@/lib/agents/agent-code-types";
import { languageFromPath } from "@/lib/agents/agent-code-types";
import { cn } from "@/lib/utils";
import { Minus as MinusData, Plus as PlusData } from "lucide";
import { MorphIcon } from "@/components/ui/morph-icon";
import { useDiffRowSlots } from "./diff-row-slots";
import { workspaceScale } from "@/lib/responsive-workspace";
import { useWorkspacePrefs } from "@/lib/workspace-prefs";
import { anchorAt, indexDiffHunks, sideLineKey, type DiffAnchor } from "@/lib/github-ui/diff-ranges";

const LINE_HEIGHT_PX = 20;
const EMPTY_SET: ReadonlySet<string> = new Set();

const lineText =
  "box-border block min-h-5 whitespace-pre px-4 py-0.5 font-mono text-[0.6875rem] leading-4";
const fitLine = `${lineText} w-max min-w-full`;
const fillLine = `${lineText} flex-1`;

type WordDiffLookup = (index: number) => WordDiffSegment[] | null;
type SyntaxLookup = (index: number) => AgentCodeToken[] | undefined;

// Shiki tokenizes the diff's content lines as one document, so a multi-line
// string or comment still ends up in the right state. Structural lines are
// blanked out to keep the token line indices aligned with the diff rows.
export function useSyntaxLookup(
  lines: readonly { kind: string; text: string }[],
  filePath: string | null | undefined,
): { syntaxAt: SyntaxLookup; coloring: boolean } {
  const language = useMemo(() => languageFromPath(filePath), [filePath]);
  const code = useMemo(
    () =>
      language === "text"
        ? ""
        : lines
            .map((line) => (line.kind === "meta" || line.kind === "hunk" ? "" : line.text))
            .join("\n"),
    [language, lines],
  );
  const tokens = useAgentCodeTokens(code, language, language !== "text");
  const syntaxAt = useCallback((index: number) => tokens?.[index], [tokens]);
  return { syntaxAt, coloring: !tokens && code !== "" && code.length <= MAX_HIGHLIGHT_CHARS };
}

export function CodeText({
  text,
  segments,
  kind,
  tokens,
}: {
  text: string;
  segments: WordDiffSegment[] | null;
  kind: "add" | "del" | "ctx";
  tokens: AgentCodeToken[] | undefined;
}) {
  const usable =
    tokens?.length &&
    tokens.reduce((sum, token) => sum + token.content.length, 0) === text.length;
  if (!usable) {
    if (kind === "ctx") return <>{text}</>;
    return <WordDiffText text={text} segments={segments} kind={kind} />;
  }

  const highlight =
    kind === "add"
      ? "rounded-[2px] bg-git-added/25"
      : kind === "del"
        ? "rounded-[2px] bg-git-removed/25"
        : undefined;

  return (
    <>
      {codePieces(tokens, segments).map((piece, i) => (
        <span
          key={i}
          className={cn(codeTokenClass(piece.light, piece.dark), piece.changed && highlight)}
        >
          {piece.text}
        </span>
      ))}
    </>
  );
}

export function useWordDiffLookup(
  lines: readonly { kind: string; text: string }[],
): WordDiffLookup {
  const pairs = useMemo(
    () => pairChangedLines(lines.map((line) => line.kind)),
    [lines],
  );
  const cache = useMemo(() => new Map<number, WordDiffSegment[] | null>(), [pairs]);

  return useCallback(
    (index: number) => {
      const partnerIdx = pairs.get(index);
      if (partnerIdx === undefined) return null;
      const cached = cache.get(index);
      if (cached !== undefined) return cached;

      const line = lines[index];
      const partner = lines[partnerIdx];
      if (!line || !partner) return null;

      const isDel = line.kind === "del";
      const result = isDel
        ? diffWords(line.text, partner.text)
        : diffWords(partner.text, line.text);
      const own = result ? (isDel ? result.del : result.add) : null;
      const other = result ? (isDel ? result.add : result.del) : null;
      cache.set(index, own);
      cache.set(partnerIdx, other);
      return own;
    },
    [cache, pairs, lines],
  );
}

function WordDiffText({
  text,
  segments,
  kind,
}: {
  text: string;
  segments: WordDiffSegment[] | null;
  kind: "add" | "del";
}) {
  if (!segments) return <>{text}</>;
  const highlight =
    kind === "add"
      ? "rounded-[2px] bg-git-added/25"
      : "rounded-[2px] bg-git-removed/25";
  return (
    <>
      {segments.map((segment, i) => (
        <span key={i} className={segment.changed ? highlight : undefined}>
          {segment.text}
        </span>
      ))}
    </>
  );
}

function diffLineNode(
  line: DiffLine,
  segments: WordDiffSegment[] | null,
  tokens: AgentCodeToken[] | undefined,
  lineWrap: string,
  ref?: RefObject<HTMLDivElement | null>,
) {
  if (line.kind === "meta" || line.kind === "hunk") {
    return (
      <div ref={ref} className={`${lineWrap} bg-muted/5 text-muted-foreground/70`}>
        {line.text}
      </div>
    );
  }
  if (line.kind === "ctx") {
    return (
      <div ref={ref} className={`${lineWrap} text-foreground/80 transition-colors hover:bg-muted/10`}>
        <CodeText text={line.text} segments={null} kind="ctx" tokens={tokens} />
      </div>
    );
  }
  if (line.kind === "add") {
    return (
      <div
        ref={ref}
        className={`${lineWrap} border-l-[3px] border-git-added bg-git-added-subtle/40 text-git-added transition-colors hover:bg-git-added-subtle/60`}
      >
        <CodeText text={line.text} segments={segments} kind="add" tokens={tokens} />
      </div>
    );
  }
  return (
    <div
      ref={ref}
      className={`${lineWrap} border-l-[3px] border-git-removed bg-git-removed-subtle/40 text-git-removed transition-colors hover:bg-git-removed-subtle/60`}
    >
      <CodeText text={line.text} segments={segments} kind="del" tokens={tokens} />
    </div>
  );
}

// Lookups return cached arrays, so scrolling re-renders only rows that just mounted.
const DiffLineRow = memo(function DiffLineRow({
  line,
  segments,
  tokens,
  lineNumbers = false,
}: {
  line: DiffLine;
  segments: WordDiffSegment[] | null;
  tokens: AgentCodeToken[] | undefined;
  lineNumbers?: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useSkipTransitionOnRecycle(ref, line);
  if (!lineNumbers) return diffLineNode(line, segments, tokens, fitLine, ref);
  return (
    <div className="flex w-max min-w-full">
      <span
        aria-hidden
        className="flex shrink-0 select-none py-0.5 font-mono text-[0.6875rem] leading-4 tabular-nums text-muted-foreground/60"
      >
        <span className="w-10 pr-2 text-right">{line.oldLineNo ?? ""}</span>
        <span className="w-10 pr-2 text-right">{line.newLineNo ?? ""}</span>
      </span>
      {diffLineNode(line, segments, tokens, fillLine, ref)}
    </div>
  );
});

export type LineLookups = { wordDiffAt: WordDiffLookup; syntaxAt: SyntaxLookup; coloring: boolean };

type VirtualDiffListProps = {
  lines: DiffLine[];
  filePath?: string | null;
  lineNumbers?: boolean;
  movedLines?: ReadonlySet<number>;
};

const VirtualDiffList = memo(function VirtualDiffList({ filePath, ...props }: VirtualDiffListProps) {
  const wordDiffAt = useWordDiffLookup(props.lines);
  const syntax = useSyntaxLookup(props.lines, filePath);
  return <VirtualDiffRows {...props} wordDiffAt={wordDiffAt} {...syntax} />;
});

function VirtualDiffRows({
  lines,
  lineNumbers,
  movedLines,
  wordDiffAt,
  syntaxAt,
  coloring,
}: Omit<VirtualDiffListProps, "filePath"> & LineLookups) {
  const lineHeight = LINE_HEIGHT_PX * workspaceScale(useWorkspacePrefs((state) => state.uiScale));
  const scrollerRef = useRef<HTMLDivElement>(null);
  const virtualizer = useVirtualizer({
    count: lines.length,
    getScrollElement: () => scrollerRef.current,
    estimateSize: () => lineHeight,
    overscan: 6,
  });

  useLayoutEffect(() => { virtualizer.measure(); }, [lineHeight, virtualizer]);

  const items = virtualizer.getVirtualItems();
  const slots = useDiffRowSlots(items.map((vi) => vi.index), scrollerRef);

  return (
    <div ref={scrollerRef} data-diff-scroller aria-busy={coloring || undefined} tabIndex={0} className="h-full min-h-0 min-w-0 overflow-auto -outline-offset-1 focus-visible:outline-1 focus-visible:outline-ring">
      <div
        style={{ height: virtualizer.getTotalSize(), position: "relative" }}
        className="py-2"
      >
        {items.map((vi) => {
          const line = lines[vi.index];
          if (!line) return null;
          return (
            <div
              key={slots.get(vi.index)}
              data-index={vi.index}
              style={{
                position: "absolute",
                top: vi.start,
                left: 0,
                right: 0,
                height: lineHeight,
              }}
              data-moved={movedLines?.has(vi.index) || undefined}
              className={movedLines?.has(vi.index) ? "diff-moved-line" : undefined}
            >
              <DiffLineRow line={line} segments={wordDiffAt(vi.index)} tokens={syntaxAt(vi.index)} lineNumbers={lineNumbers} />
            </div>
          );
        })}
      </div>
    </div>
  );
}

/** Opt-in side-aware anchors (old and new lines) with Shift-extend ranges; keys are `sideLineKey`. */
export type DiffRangeProps = {
  annotations: ReadonlyMap<string, React.ReactNode>;
  isHighlighted: (anchor: DiffAnchor) => boolean;
  onSelect: (anchor: DiffAnchor, extend: boolean) => void;
  title: string;
};

export type DiffCommentAnchor = {
  newLineNo: number;
  text: string;
};

type AnnotatedVirtualDiffListProps = {
  lines: DiffLine[];
  filePath?: string | null;
  annotationsByNewLine?: ReadonlyMap<number, React.ReactNode>;
  onAddComment?: (anchor: DiffCommentAnchor) => void;
  addCommentTitle?: string;
  range?: DiffRangeProps;
};

const AnnotatedVirtualDiffList = memo(function AnnotatedVirtualDiffList({ filePath, ...props }: AnnotatedVirtualDiffListProps) {
  const wordDiffAt = useWordDiffLookup(props.lines);
  const syntax = useSyntaxLookup(props.lines, filePath);
  return <AnnotatedVirtualDiffRows {...props} wordDiffAt={wordDiffAt} {...syntax} />;
});

const AnnotatedDiffRow = memo(function AnnotatedDiffRow({
  lines,
  line,
  index,
  start,
  hunks,
  measure,
  annotationsByNewLine,
  onAddComment,
  addCommentTitle,
  range,
  segments,
  tokens,
}: Omit<AnnotatedVirtualDiffListProps, "filePath"> & {
  line: DiffLine;
  index: number;
  start: number;
  hunks: ReturnType<typeof indexDiffHunks> | null;
  measure: (node: Element | null) => void;
  segments: WordDiffSegment[] | null;
  tokens: AgentCodeToken[] | undefined;
}) {
  const newLineNo = line.newLineNo;
  const anchor = hunks ? anchorAt(lines, index, hunks) : null;
  const highlighted = anchor && range?.isHighlighted(anchor);
  const sideKey = anchor ? sideLineKey(anchor.side, anchor.line) : null;
  const annotation = range
    ? sideKey ? range.annotations.get(sideKey) : undefined
    : newLineNo != null ? annotationsByNewLine?.get(newLineNo) : undefined;
  return (
    <div
      data-index={index}
      ref={measure}
      style={{
        position: "absolute",
        top: 0,
        left: 0,
        right: 0,
        transform: `translateY(${start}px)`,
      }}
    >
      <div
        className={`group relative${highlighted ? " bg-primary/10 shadow-[inset_2px_0_0_var(--color-primary)]" : ""}`}
        data-range-selected={highlighted || undefined}
      >
        {range && anchor && (
          <button
            type="button"
            title={range.title}
            aria-label={`${range.title} (${anchor.side === "LEFT" ? "-" : "+"}${anchor.line})`}
            onClick={(e) => range.onSelect(anchor, e.shiftKey)}
            className="absolute left-0.5 top-[1px] z-10 flex h-4 w-4 items-center justify-center rounded bg-primary text-primary-foreground opacity-0 shadow-sm group-hover:opacity-100 focus-visible:opacity-100"
          >
            <Plus className="h-3 w-3" />
          </button>
        )}
        {!range && onAddComment && newLineNo != null && (
          <button
            type="button"
            title={addCommentTitle}
            aria-label={addCommentTitle}
            onClick={() => onAddComment({ newLineNo, text: line.text })}
            className="absolute left-0.5 top-[1px] z-10 hidden h-4 w-4 items-center justify-center rounded bg-primary text-primary-foreground shadow-sm group-hover:flex"
          >
            <Plus className="h-3 w-3" />
          </button>
        )}
        <DiffLineRow line={line} segments={segments} tokens={tokens} />
      </div>
      {annotation ? <div className="px-3 py-1">{annotation}</div> : null}
    </div>
  );
});

function AnnotatedVirtualDiffRows({
  lines,
  annotationsByNewLine,
  onAddComment,
  addCommentTitle,
  range,
  wordDiffAt,
  syntaxAt,
  coloring,
}: Omit<AnnotatedVirtualDiffListProps, "filePath"> & LineLookups) {
  const lineHeight = LINE_HEIGHT_PX * workspaceScale(useWorkspacePrefs((state) => state.uiScale));
  const rangeEnabled = !!range;
  const hunks = useMemo(() => rangeEnabled ? indexDiffHunks(lines) : null, [rangeEnabled, lines]);
  const scrollerRef = useRef<HTMLDivElement>(null);
  const virtualizer = useVirtualizer({
    count: lines.length,
    getScrollElement: () => scrollerRef.current,
    estimateSize: () => lineHeight,
    overscan: 16,
  });

  useLayoutEffect(() => { virtualizer.measure(); }, [lineHeight, virtualizer]);

  const items = virtualizer.getVirtualItems();

  return (
    <div ref={scrollerRef} data-diff-scroller aria-busy={coloring || undefined} tabIndex={0} className="h-full min-h-0 min-w-0 overflow-auto -outline-offset-1 focus-visible:outline-1 focus-visible:outline-ring">
      <div
        style={{ height: virtualizer.getTotalSize(), position: "relative" }}
        className="py-2"
      >
        {items.map((vi) => {
          const line = lines[vi.index];
          if (!line) return null;
          return (
            <AnnotatedDiffRow
              key={vi.key}
              lines={lines}
              line={line}
              index={vi.index}
              start={vi.start}
              hunks={hunks}
              measure={virtualizer.measureElement}
              annotationsByNewLine={annotationsByNewLine}
              onAddComment={onAddComment}
              addCommentTitle={addCommentTitle}
              range={range}
              segments={wordDiffAt(vi.index)}
              tokens={syntaxAt(vi.index)}
            />
          );
        })}
      </div>
    </div>
  );
}

type SelectionKey = string;

function makeKey(hunkIdx: number, hunkLineIdx: number): SelectionKey {
  return `${hunkIdx}:${hunkLineIdx}`;
}

function HunkActionButton({
  sector,
  onClick,
}: {
  sector: "staged" | "unstaged";
  onClick: (e: React.MouseEvent) => void;
}) {
  const { t } = useTranslation();
  const isStaged = sector === "staged";
  return (
    <Button
      type="button"
      variant={isStaged ? "destructive" : "success"}
      size="xs"
      onClick={onClick}
      title={isStaged ? t("commitPanel.hunkUnstageTitle") : t("commitPanel.hunkStageTitle")}
      className="h-[14px] gap-0.5 px-1 text-[0.5625rem] uppercase tracking-wider"
    >
      <MorphIcon icon={isStaged ? MinusData : PlusData} />
      {isStaged ? t("commitPanel.hunkUnstageVerb") : t("commitPanel.hunkStageVerb")}
    </Button>
  );
}

function LineCheckbox({
  checked,
  kind,
  onToggle,
}: {
  checked: boolean;
  kind: "add" | "del";
  onToggle: () => void;
}) {
  const { t } = useTranslation();
  const color = kind === "add" ? "border-git-added" : "border-git-removed";
  const bg = kind === "add" ? "bg-git-added" : "bg-git-removed";
  return (
    <button
      type="button"
      title={checked ? t("diff.lineDeselectTitle") : t("diff.lineSelectTitle")}
      onClick={onToggle}
      className="flex h-full w-5 shrink-0 items-center justify-center"
    >
      <span
        className={`block h-2.5 w-2.5 rounded-sm border ${color} transition-colors ${checked ? bg : "bg-transparent"}`}
      />
    </button>
  );
}

const InteractiveDiffRow = memo(function InteractiveDiffRow({
  line,
  checked,
  sector,
  onToggleLine,
  onApplyHunk,
  segments,
  tokens,
}: {
  line: InteractiveDiffLine;
  checked: boolean;
  sector: "staged" | "unstaged";
  onToggleLine: (key: SelectionKey) => void;
  onApplyHunk: (hunkIdx: number) => void;
  segments: WordDiffSegment[] | null;
  tokens: AgentCodeToken[] | undefined;
}) {
  if (line.kind === "meta") {
    return (
      <div className="flex h-full items-center">
        <div className="w-5 shrink-0" />
        <div className="whitespace-pre font-mono text-[0.6875rem] text-muted-foreground/70">
          {line.text}
        </div>
      </div>
    );
  }

  if (line.kind === "hunk") {
    return (
      <div className="flex h-full items-center gap-1 bg-muted/5 px-1">
        <div className="w-4 shrink-0" />
        <div className="min-w-0 flex-1 truncate font-mono text-[0.6875rem] text-muted-foreground/70">
          {line.text}
        </div>
        <HunkActionButton
          sector={sector}
          onClick={(e) => {
            e.stopPropagation();
            onApplyHunk(line.hunkIdx);
          }}
        />
        <div className="w-1 shrink-0" />
      </div>
    );
  }

  if (line.kind === "ctx") {
    return (
      <div className="flex h-full items-center">
        <div className="w-5 shrink-0" />
        <div className="whitespace-pre font-mono text-[0.6875rem] text-foreground/80">
          <CodeText text={line.text} segments={null} kind="ctx" tokens={tokens} />
        </div>
      </div>
    );
  }

  const isAdd = line.kind === "add";
  const lineBg = isAdd
    ? checked
      ? "bg-git-added-subtle/70 border-l-[3px] border-git-added"
      : "bg-git-added-subtle/40 border-l-[3px] border-git-added"
    : checked
      ? "bg-git-removed-subtle/70 border-l-[3px] border-git-removed"
      : "bg-git-removed-subtle/40 border-l-[3px] border-git-removed";

  return (
    <div className={`flex h-full items-center transition-colors ${lineBg}`}>
      <LineCheckbox
        checked={checked}
        kind={isAdd ? "add" : "del"}
        onToggle={() => onToggleLine(makeKey(line.hunkIdx, line.hunkLineIdx))}
      />
      <div
        className={`whitespace-pre font-mono text-[0.6875rem] ${isAdd ? "text-git-added" : "text-git-removed"}`}
      >
        <CodeText
          text={line.text}
          segments={segments}
          kind={isAdd ? "add" : "del"}
          tokens={tokens}
        />
      </div>
    </div>
  );
});

type InteractiveVirtualDiffListProps = {
  parsed: ParsedDiff;
  sector: "staged" | "unstaged";
  filePath?: string | null;
  focusedHunkIdx: number;
  selectedLines: ReadonlySet<SelectionKey>;
  onToggleLine: (key: SelectionKey) => void;
  onClearSelection: () => void;
  onStageHunk: (patches: string[]) => void;
  onUnstageHunk: (patches: string[]) => void;
  onDiscardHunk?: (patches: string[], count: number) => void;
};

const InteractiveVirtualDiffList = memo(function InteractiveVirtualDiffList({
  filePath,
  ...props
}: InteractiveVirtualDiffListProps) {
  const flatLines = useMemo(() => flattenParsedDiff(props.parsed), [props.parsed]);
  const wordDiffAt = useWordDiffLookup(flatLines);
  const syntax = useSyntaxLookup(flatLines, filePath);
  return (
    <InteractiveVirtualDiffRows {...props} flatLines={flatLines} wordDiffAt={wordDiffAt} {...syntax} />
  );
});

function InteractiveVirtualDiffRows({
  parsed,
  flatLines,
  wordDiffAt,
  syntaxAt,
  coloring,
  sector,
  focusedHunkIdx,
  selectedLines,
  onToggleLine,
  onClearSelection,
  onStageHunk,
  onUnstageHunk,
  onDiscardHunk,
}: Omit<InteractiveVirtualDiffListProps, "filePath"> & LineLookups & { flatLines: InteractiveDiffLine[] }) {
  const { t } = useTranslation();
  const lineHeight = LINE_HEIGHT_PX * workspaceScale(useWorkspacePrefs((state) => state.uiScale));

  const stageableIndices = useMemo(
    () =>
      flatLines.reduce<number[]>((acc, line, i) => {
        if (line.kind === "add" || line.kind === "del") acc.push(i);
        return acc;
      }, []),
    [flatLines],
  );

  const [lineNavIdx, setLineNavIdx] = useState(-1);

  useEffect(() => {
    setLineNavIdx(-1);
  }, [parsed]);

  const scrollerRef = useRef<HTMLDivElement>(null);
  const focusedRowRef = useRef(-1);
  const rangeExtractor = useCallback(
    (range: Range) => includeRow(defaultRangeExtractor(range), focusedRowRef.current, range.count),
    [],
  );
  const virtualizer = useVirtualizer({
    count: flatLines.length,
    getScrollElement: () => scrollerRef.current,
    estimateSize: () => lineHeight,
    overscan: 6,
    rangeExtractor,
  });

  useLayoutEffect(() => { virtualizer.measure(); }, [lineHeight, virtualizer]);

  useEffect(() => {
    if (focusedHunkIdx < 0) return;
    const idx = flatLines.findIndex(
      (l) => l.kind === "hunk" && l.hunkIdx === focusedHunkIdx,
    );
    if (idx >= 0) virtualizer.scrollToIndex(idx, { align: "start" });
  }, [focusedHunkIdx, flatLines, virtualizer]);

  useEffect(() => {
    if (lineNavIdx < 0) return;
    const flatIdx = stageableIndices[lineNavIdx];
    if (flatIdx !== undefined) {
      virtualizer.scrollToIndex(flatIdx, { align: "auto" });
    }
  }, [lineNavIdx, stageableIndices, virtualizer]);

  const applyPatches = sector === "unstaged" ? onStageHunk : onUnstageHunk;
  const handleApplyHunk = useCallback(
    (hunkIdx: number) => {
      const patch = buildHunkPatch(parsed, hunkIdx);
      if (patch) applyPatches([patch]);
    },
    [parsed, applyPatches],
  );

  const selectionCount = useMemo(() => {
    let n = 0;
    for (const key of selectedLines) {
      const [h, l] = key.split(":").map(Number);
      const line = parsed.hunks[h]?.lines[l];
      if (line && (line.kind === "add" || line.kind === "del")) n++;
    }
    return n;
  }, [selectedLines, parsed]);

  const handleApplySelectionButton = useCallback(() => {
    if (!selectedLines.size) return;
    const patches = buildPatchesForSelection(parsed, selectedLines, sector === "staged");
    if (patches.length === 0) return;
    applyPatches(patches);
    onClearSelection();
  }, [parsed, selectedLines, sector, applyPatches, onClearSelection]);

  const handleDiscardSelectionButton = useCallback(() => {
    if (!selectedLines.size || !onDiscardHunk) return;
    const patches = buildPatchesForDiscard(parsed, selectedLines);
    if (patches.length === 0) return;
    onDiscardHunk(patches, selectionCount);
    onClearSelection();
  }, [parsed, selectedLines, onDiscardHunk, onClearSelection, selectionCount]);

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (e.key === "ArrowUp" || e.key === "ArrowDown") {
        e.preventDefault();
        setLineNavIdx((prev) => {
          if (stageableIndices.length === 0) return -1;
          if (e.key === "ArrowUp")
            return prev <= 0 ? stageableIndices.length - 1 : prev - 1;
          return prev >= stageableIndices.length - 1 ? 0 : prev + 1;
        });
      } else if (e.key === " ") {
        e.preventDefault();
        if (lineNavIdx < 0) return;
        const flatIdx = stageableIndices[lineNavIdx];
        if (flatIdx === undefined) return;
        const line = flatLines[flatIdx];
        if (!line || (line.kind !== "add" && line.kind !== "del")) return;
        const key = makeKey(line.hunkIdx, line.hunkLineIdx);
        onToggleLine(key);
      }
    },
    [stageableIndices, lineNavIdx, flatLines, onToggleLine],
  );

  const items = virtualizer.getVirtualItems();
  const navFlatIdx = lineNavIdx >= 0 ? (stageableIndices[lineNavIdx] ?? -1) : -1;

  const linesSelectedLabel = t("diff.linesSelected", { count: selectionCount });

  const applyLabel =
    sector === "unstaged"
      ? t("commitPanel.stageSelectionLines", { count: selectionCount })
      : t("commitPanel.unstageSelectionLines", { count: selectionCount });

  const discardLabel = t("commitPanel.discardSelectionLines", { count: selectionCount });

  return (
    <div className="relative flex h-full flex-col overflow-hidden">
      {selectionCount > 0 && (
        <div className="flex shrink-0 items-center justify-between border-b border-border/60 bg-muted/30 px-3 py-1.5">
          <span className="text-xs text-muted-foreground">
            <span className="font-semibold text-foreground">{linesSelectedLabel}</span>
          </span>
          <div className="flex gap-2">
            <Button
              type="button"
              variant="ghost"
              size="xs"
              onClick={onClearSelection}
            >
              {t("diff.cancel")}
            </Button>
            {sector === "unstaged" && onDiscardHunk && (
              <Button
                type="button"
                variant="destructive"
                size="xs"
                onClick={handleDiscardSelectionButton}
              >
                <Trash2 />
                {discardLabel}
              </Button>
            )}
            <Button
              type="button"
              variant={sector === "unstaged" ? "success" : "destructive"}
              size="xs"
              onClick={handleApplySelectionButton}
            >
              {sector === "unstaged" ? (
                <Plus className="h-3 w-3" />
              ) : (
                <Minus className="h-3 w-3" />
              )}
              {applyLabel}
            </Button>
          </div>
        </div>
      )}

      <div
        ref={scrollerRef}
        data-diff-scroller
        aria-busy={coloring || undefined}
        className="min-h-0 flex-1 overflow-auto -outline-offset-1 focus-visible:outline-1 focus-visible:outline-ring"
        tabIndex={0}
        onKeyDown={handleKeyDown}
      >
        <div
          style={{ height: virtualizer.getTotalSize(), position: "relative" }}
          className="py-2"
        >
          {items.map((vi) => {
            const line = flatLines[vi.index];
            if (!line) return null;

            const isFocusedHunk =
              line.kind === "hunk" && line.hunkIdx === focusedHunkIdx;
            const isNavLine = vi.index === navFlatIdx;

            return (
              <div
                key={vi.key}
                onFocus={() => {
                  focusedRowRef.current = vi.index;
                }}
                onBlur={() => {
                  focusedRowRef.current = -1;
                }}
                style={{
                  position: "absolute",
                  top: 0,
                  left: 0,
                  right: 0,
                  transform: `translateY(${vi.start}px)`,
                  height: lineHeight,
                }}
                className={
                  isFocusedHunk
                    ? "bg-primary/8 ring-1 ring-inset ring-primary/40"
                    : isNavLine
                      ? "ring-1 ring-inset ring-primary/60"
                      : undefined
                }
              >
                <InteractiveDiffRow
                  line={line}
                  checked={selectedLines.size > 0 && line.kind !== "meta" && line.kind !== "hunk" && selectedLines.has(makeKey(line.hunkIdx, line.hunkLineIdx))}
                  sector={sector}
                  onToggleLine={onToggleLine}
                  onApplyHunk={handleApplyHunk}
                  segments={wordDiffAt(vi.index)}
                  tokens={syntaxAt(vi.index)}
                />
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

export function UnifiedDiffBody({
  loading,
  failed,
  isBinary,
  unifiedText,
  untrackedPlain,
  emptyHint,
  failedHint,
  sector,
  onStageHunk,
  onUnstageHunk,
  onDiscardHunk,
  parsedDiff: parsedDiffProp,
  focusedHunkIdx = -1,
  selectedLines = EMPTY_SET,
  onToggleLine,
  onClearSelection,
  annotationsByNewLine,
  onAddComment,
  addCommentTitle,
  filePath,
  lineNumbers,
  movedLines,
  commentRange,
}: {
  loading: boolean;
  failed: boolean;
  isBinary: boolean;
  unifiedText: string | null;
  untrackedPlain: string | null;
  emptyHint: string;
  failedHint: string;
  sector?: "staged" | "unstaged";
  onStageHunk?: (patches: string[]) => void;
  onUnstageHunk?: (patches: string[]) => void;
  onDiscardHunk?: (patches: string[], count: number) => void;
  parsedDiff?: ParsedDiff | null;
  focusedHunkIdx?: number;
  selectedLines?: ReadonlySet<string>;
  onToggleLine?: (key: string) => void;
  onClearSelection?: () => void;
  annotationsByNewLine?: ReadonlyMap<number, React.ReactNode>;
  onAddComment?: (anchor: DiffCommentAnchor) => void;
  addCommentTitle?: string;
  filePath?: string | null;
  /** Old/new line-number gutter; only the plain read-only list supports it. Not sticky: that cost a third of the scroll frame rate. */
  lineNumbers?: boolean;
  /** Zero-based patch-line indices Git reported as moved (read-only list only). */
  movedLines?: ReadonlySet<number>;
  /** Side-aware range commenting; replaces the new-line-only comment anchors when set. */
  commentRange?: DiffRangeProps;
}) {
  const { t } = useTranslation();
  const interactive = !!(sector && (onStageHunk ?? onUnstageHunk));

  const resolvedParsedDiff = useMemo(() => {
    if (parsedDiffProp != null) return parsedDiffProp;
    if (!interactive || !unifiedText?.trim()) return null;
    return parseDiffWithHunks(unifiedText);
  }, [parsedDiffProp, interactive, unifiedText]);

  const displayedDiffLines = useMemo(() => {
    if (isBinary) return [];
    if (untrackedPlain != null && untrackedPlain.length > 0)
      return linesFromUntracked(untrackedPlain);
    if (!interactive && unifiedText?.trim()) return parseUnifiedDiff(unifiedText);
    return [];
  }, [interactive, isBinary, unifiedText, untrackedPlain]);

  const stableOnStageHunk = useCallback(
    (patches: string[]) => onStageHunk?.(patches),
    [onStageHunk],
  );
  const stableOnUnstageHunk = useCallback(
    (patches: string[]) => onUnstageHunk?.(patches),
    [onUnstageHunk],
  );
  const stableOnDiscardHunk = useCallback(
    (patches: string[], count: number) => onDiscardHunk?.(patches, count),
    [onDiscardHunk],
  );
  const stableOnToggleLine = useCallback(
    (key: string) => onToggleLine?.(key),
    [onToggleLine],
  );
  const stableOnClearSelection = useCallback(
    () => onClearSelection?.(),
    [onClearSelection],
  );

  if (loading) {
    return (
      <div
        role="status"
        aria-busy="true"
        aria-label={t("diff.loading", { defaultValue: "Loading diff" })}
        className="flex h-full flex-col gap-2 p-4"
      >
        <Skeleton className="h-4 w-1/3" />
        <Skeleton className="h-4 w-full" />
        <Skeleton className="h-4 w-11/12" />
        <Skeleton className="h-4 w-full opacity-80" />
        <Skeleton className="h-4 w-2/3 opacity-70" />
        <Skeleton className="h-4 w-10/12 opacity-60" />
        <span className="sr-only">{t("diff.loading", { defaultValue: "Loading diff" })}</span>
      </div>
    );
  }
  if (failed) {
    return (
      <Empty className="h-full border-0 bg-transparent">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <Trash2 className="size-5" aria-hidden />
          </EmptyMedia>
          <EmptyTitle>{t("diff.loadFailedTitle", { defaultValue: "Diff failed to load" })}</EmptyTitle>
          <EmptyDescription>{failedHint}</EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  }
  if (isBinary) {
    return (
      <Empty className="h-full border-0 bg-transparent">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <Plus className="size-5" aria-hidden />
          </EmptyMedia>
          <EmptyTitle>{t("diff.binaryFile")}</EmptyTitle>
          <EmptyDescription>
            {t("diff.binaryHint", { defaultValue: "Binary files are not shown as text." })}
          </EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  }

  if (
    interactive &&
    resolvedParsedDiff &&
    resolvedParsedDiff.hunks.length > 0 &&
    sector
  ) {
    return (
      <InteractiveVirtualDiffList
        parsed={resolvedParsedDiff}
        sector={sector}
        focusedHunkIdx={focusedHunkIdx}
        selectedLines={selectedLines}
        onToggleLine={stableOnToggleLine}
        onClearSelection={stableOnClearSelection}
        onStageHunk={stableOnStageHunk}
        onUnstageHunk={stableOnUnstageHunk}
        onDiscardHunk={onDiscardHunk ? stableOnDiscardHunk : undefined}
        filePath={filePath}
      />
    );
  }

  if (interactive && resolvedParsedDiff && untrackedPlain == null && isModeOnlyDiff(resolvedParsedDiff)) {
    const lines: DiffLine[] = resolvedParsedDiff.metaLines.map((text) => ({ kind: "meta", text }));
    return (
      <div className="flex h-full flex-col">
        <p className="shrink-0 px-4 pb-1 pt-3 text-xs font-medium text-muted-foreground">
          {t("diff.fileModeChanged")}
        </p>
        <div className="min-h-0 flex-1">
          <VirtualDiffList lines={lines} />
        </div>
      </div>
    );
  }

  if (displayedDiffLines.length > 0) {
    if (annotationsByNewLine || onAddComment || commentRange) {
      return (
        <AnnotatedVirtualDiffList
          lines={displayedDiffLines}
          filePath={filePath}
          annotationsByNewLine={annotationsByNewLine}
          onAddComment={onAddComment}
          addCommentTitle={addCommentTitle}
          range={commentRange}
        />
      );
    }
    return <VirtualDiffList lines={displayedDiffLines} filePath={filePath} lineNumbers={lineNumbers} movedLines={movedLines} />;
  }

  return (
    <Empty className="h-full border-0 bg-transparent">
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <Minus className="size-5" aria-hidden />
        </EmptyMedia>
        <EmptyTitle>{t("diff.noChangesTitle", { defaultValue: "No text changes" })}</EmptyTitle>
        <EmptyDescription>{emptyHint}</EmptyDescription>
      </EmptyHeader>
    </Empty>
  );
}
