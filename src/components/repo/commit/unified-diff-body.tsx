import { Button } from "@/components/ui/button";
import { hunkContext, layoutDiff, readDiffFileHeader, type DiffFileHeader } from "@/lib/diff-file-header";
import { Skeleton } from "@/components/ui/skeleton";
import {
  buildHunkPatch,
  buildPatchesForSelection,
  buildPatchesForDiscard,
  flattenParsedDiff,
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
import { Plus } from "lucide-react";
import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import { codeTokenClass, useAgentCodeTokens } from "@/components/agents/ui/agent-code";
import type { AgentCodeToken } from "@/lib/agents/agent-code-types";
import { languageFromPath } from "@/lib/agents/agent-code-types";
import { cn } from "@/lib/utils";
import { useDiffRowSlots } from "./diff-row-slots";
import { workspaceScale } from "@/lib/responsive-workspace";
import { useWorkspacePrefs } from "@/lib/workspace-prefs";
import { anchorAt, indexDiffHunks, sideLineKey, type DiffAnchor } from "@/lib/github-ui/diff-ranges";

const LINE_HEIGHT_PX = 20;
const EMPTY_SET: ReadonlySet<string> = new Set();

const codeLine = "box-border block min-h-5 flex-1 whitespace-pre py-0.5 pl-2 pr-4 font-mono text-[0.6875rem] leading-4";
const gutterText = "select-none font-mono text-[0.6875rem] leading-4 tabular-nums text-muted-foreground";
const hunkRow =
  "bg-[color-mix(in_oklab,var(--muted)_40%,var(--background))] shadow-[inset_0_1px_color-mix(in_oklab,var(--border)_60%,transparent)]";

type WordDiffLookup = (index: number) => WordDiffSegment[] | null;
type SyntaxLookup = (index: number) => AgentCodeToken[] | undefined;

// Shiki tokenizes the diff's content lines as one document, so a multi-line
// string or comment still ends up in the right state. Structural lines are
// blanked out to keep the token line indices aligned with the diff rows.
function useSyntaxLookup(
  lines: readonly { kind: string; text: string }[],
  filePath: string | null | undefined,
): SyntaxLookup {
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
  return useCallback((index: number) => tokens?.[index], [tokens]);
}

function CodeText({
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

function useWordDiffLookup(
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
              return t("diff.fileModeChanged", { before: note.before, after: note.after });
          }
        }),
      ]
        .filter(Boolean)
        .join(" · "),
    [t],
  );
}

function LineNumbers({ line }: { line: { oldLineNo?: number; newLineNo?: number } }) {
  return (
    <>
      <span className="w-9 pr-1.5 text-right">{line.oldLineNo ?? ""}</span>
      <span className="w-9 pr-1.5 text-right">{line.newLineNo ?? ""}</span>
    </>
  );
}

const LINE_TONE = {
  ctx: "text-foreground/80",
  add: "bg-git-added-subtle/40 text-git-added",
  del: "bg-git-removed-subtle/40 text-git-removed",
};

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
  const ref = useRef<HTMLDivElement>(null);
  useSkipTransitionOnRecycle(ref, line);
  if (line.kind === "hunk" || line.kind === "meta") {
    return (
      <div ref={ref} className={cn("flex min-w-full", line.kind === "hunk" && hunkRow)}>
        <span aria-hidden className="w-18 shrink-0" />
        <div className={cn(codeLine, "truncate text-muted-foreground", header && "font-sans text-xs")}>
          {header ?? (line.kind === "hunk" ? hunkContext(line.text) : line.text)}
        </div>
      </div>
    );
  }
  return (
    <div ref={ref} className={cn("flex w-max min-w-full", LINE_TONE[line.kind])}>
      <span aria-hidden className={cn("flex shrink-0 py-0.5", gutterText)}>
        <LineNumbers line={line} />
      </span>
      <div className={codeLine}>
        <CodeText text={line.text} segments={segments} kind={line.kind} tokens={tokens} />
      </div>
    </div>
  );
});

type LineLookups = { wordDiffAt: WordDiffLookup; syntaxAt: SyntaxLookup };

type VirtualDiffListProps = {
  lines: DiffLine[];
  filePath?: string | null;
  movedLines?: ReadonlySet<number>;
};

function useDiffLayout(lines: DiffLine[], fileIsNamed: boolean) {
  const headerText = useDiffHeaderText();
  return useMemo(() => {
    const { rows, headers } = layoutDiff(lines, fileIsNamed);
    return { rows, headers: new Map([...headers].map(([index, header]) => [index, headerText(header)])) };
  }, [lines, fileIsNamed, headerText]);
}

const VirtualDiffList = memo(function VirtualDiffList({ filePath, ...props }: VirtualDiffListProps) {
  const wordDiffAt = useWordDiffLookup(props.lines);
  const syntaxAt = useSyntaxLookup(props.lines, filePath);
  const { rows, headers } = useDiffLayout(props.lines, !!filePath);
  return <VirtualDiffRows {...props} rows={rows} headers={headers} wordDiffAt={wordDiffAt} syntaxAt={syntaxAt} />;
});

type LaidOutRows = { rows: readonly number[]; headers: ReadonlyMap<number, string> };

function VirtualDiffRows({
  lines,
  rows,
  headers,
  movedLines,
  wordDiffAt,
  syntaxAt,
}: Omit<VirtualDiffListProps, "filePath"> & LineLookups & LaidOutRows) {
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
    <div ref={scrollerRef} data-diff-scroller tabIndex={0} className="h-full min-h-0 min-w-0 overflow-auto -outline-offset-1 focus-visible:outline-1 focus-visible:outline-ring">
      <div style={{ height: virtualizer.getTotalSize(), position: "relative" }}>
        {items.map((vi) => {
          const index = rows[vi.index];
          const line = lines[index];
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
              data-moved={movedLines?.has(index) || undefined}
              className={movedLines?.has(index) ? "diff-moved-line" : undefined}
            >
              <DiffLineRow line={line} header={headers.get(index)} segments={wordDiffAt(index)} tokens={syntaxAt(index)} />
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
  const syntaxAt = useSyntaxLookup(props.lines, filePath);
  const { rows, headers } = useDiffLayout(props.lines, true);
  return <AnnotatedVirtualDiffRows {...props} rows={rows} headers={headers} wordDiffAt={wordDiffAt} syntaxAt={syntaxAt} />;
});

const AnnotatedDiffRow = memo(function AnnotatedDiffRow({
  lines,
  line,
  header,
  row,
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
  header?: string;
  row: number;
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
      data-index={row}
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
        <DiffLineRow line={line} header={header} segments={segments} tokens={tokens} />
      </div>
      {annotation ? <div className="px-3 py-1">{annotation}</div> : null}
    </div>
  );
});

function AnnotatedVirtualDiffRows({
  lines,
  rows,
  headers,
  annotationsByNewLine,
  onAddComment,
  addCommentTitle,
  range,
  wordDiffAt,
  syntaxAt,
}: Omit<AnnotatedVirtualDiffListProps, "filePath"> & LineLookups & LaidOutRows) {
  const lineHeight = LINE_HEIGHT_PX * workspaceScale(useWorkspacePrefs((state) => state.uiScale));
  const rangeEnabled = !!range;
  const hunks = useMemo(() => rangeEnabled ? indexDiffHunks(lines) : null, [rangeEnabled, lines]);
  const scrollerRef = useRef<HTMLDivElement>(null);
  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollerRef.current,
    estimateSize: () => lineHeight,
    overscan: 16,
  });

  useLayoutEffect(() => { virtualizer.measure(); }, [lineHeight, virtualizer]);

  const items = virtualizer.getVirtualItems();

  return (
    <div ref={scrollerRef} data-diff-scroller tabIndex={0} className="h-full min-h-0 min-w-0 overflow-auto -outline-offset-1 focus-visible:outline-1 focus-visible:outline-ring">
      <div style={{ height: virtualizer.getTotalSize(), position: "relative" }}>
        {items.map((vi) => {
          const index = rows[vi.index];
          const line = lines[index];
          if (!line) return null;
          return (
            <AnnotatedDiffRow
              key={vi.key}
              lines={lines}
              line={line}
              header={headers.get(index)}
              row={vi.index}
              index={index}
              start={vi.start}
              hunks={hunks}
              measure={virtualizer.measureElement}
              annotationsByNewLine={annotationsByNewLine}
              onAddComment={onAddComment}
              addCommentTitle={addCommentTitle}
              range={range}
              segments={wordDiffAt(index)}
              tokens={syntaxAt(index)}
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

function LineCheckbox({
  kind,
  line,
  checked,
  onToggle,
}: {
  kind: "add" | "del";
  line: { oldLineNo?: number; newLineNo?: number };
  checked: boolean;
  onToggle: () => void;
}) {
  const { t } = useTranslation();
  const label = checked ? t("diff.lineDeselectTitle") : t("diff.lineSelectTitle");
  return (
    <button
      type="button"
      tabIndex={-1}
      title={label}
      aria-label={label}
      aria-pressed={checked}
      onClick={onToggle}
      className={cn("group/check flex h-full shrink-0 cursor-pointer items-center", gutterText)}
    >
      <span className="flex w-5 justify-center">
        <span
          className={cn(
            "size-2.5 rounded-[3px] border opacity-0 group-hover/check:opacity-100 group-hover/line:opacity-100 group-focus-visible/check:opacity-100 [@media(hover:none)]:opacity-100",
            kind === "add" ? "border-git-added" : "border-git-removed",
            checked && (kind === "add" ? "bg-git-added opacity-100" : "bg-git-removed opacity-100"),
          )}
        />
      </span>
      <LineNumbers line={line} />
    </button>
  );
}

const hunkAction =
  "h-5 rounded-full px-2 text-[0.6875rem] font-medium text-foreground outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring";

const InteractiveDiffRow = memo(function InteractiveDiffRow({
  line,
  header,
  checked,
  sector,
  showActions,
  onToggleLine,
  onApplyHunk,
  onDiscardHunk,
  segments,
  tokens,
}: {
  line: InteractiveDiffLine;
  header?: string;
  checked: boolean;
  sector: "staged" | "unstaged";
  showActions: boolean;
  onToggleLine: (key: SelectionKey) => void;
  onApplyHunk: (hunkIdx: number) => void;
  onDiscardHunk?: (hunkIdx: number) => void;
  segments: WordDiffSegment[] | null;
  tokens: AgentCodeToken[] | undefined;
}) {
  const { t } = useTranslation();
  if (line.kind === "meta") {
    return <div className="flex h-full items-center truncate pl-25 pr-4 text-xs text-muted-foreground">{header}</div>;
  }

  if (line.kind === "hunk") {
    return (
      <div className={cn("relative flex h-full items-center", hunkRow)}>
        <div className="min-w-0 flex-1 truncate pl-25 pr-4 font-mono text-[0.6875rem] text-muted-foreground">
          {hunkContext(line.text)}
        </div>
        <div
          className={cn(
            "absolute inset-y-0 right-0 flex items-center bg-inherit px-2 [box-shadow:inherit] focus-within:opacity-100 [@media(hover:none)]:opacity-100",
            !showActions && "opacity-0",
          )}
        >
          <button type="button" className={hunkAction} onClick={() => onApplyHunk(line.hunkIdx)}>
            {sector === "staged" ? t("commitPanel.hunkUnstageTitle") : t("commitPanel.hunkStageTitle")}
          </button>
          {onDiscardHunk && (
            <button type="button" className={cn(hunkAction, "text-destructive")} onClick={() => onDiscardHunk(line.hunkIdx)}>
              {t("commitPanel.hunkDiscard")}
            </button>
          )}
        </div>
      </div>
    );
  }

  const code = (
    <div className="flex-1 whitespace-pre pl-2 pr-4 font-mono text-[0.6875rem]">
      <CodeText text={line.text} segments={segments} kind={line.kind} tokens={tokens} />
    </div>
  );
  if (line.kind === "ctx") {
    return (
      <div className={cn("flex h-full w-max min-w-full items-center", LINE_TONE.ctx)}>
        <span aria-hidden className={cn("flex shrink-0 pl-5", gutterText)}>
          <LineNumbers line={line} />
        </span>
        {code}
      </div>
    );
  }

  return (
    <div
      className={cn(
        "group/line flex h-full w-max min-w-full items-center",
        LINE_TONE[line.kind],
        checked && (line.kind === "add" ? "bg-git-added-subtle" : "bg-git-removed-subtle"),
      )}
    >
      <LineCheckbox
        kind={line.kind}
        line={line}
        checked={checked}
        onToggle={() => onToggleLine(makeKey(line.hunkIdx, line.hunkLineIdx))}
      />
      {code}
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
  const headerText = useDiffHeaderText();
  const first = flatLines[0];
  const header = first?.kind === "meta" ? headerText({ ...first.header, path: "" }) : undefined;
  const wordDiffAt = useWordDiffLookup(flatLines);
  const syntaxAt = useSyntaxLookup(flatLines, filePath);
  return (
    <InteractiveVirtualDiffRows {...props} flatLines={flatLines} header={header} wordDiffAt={wordDiffAt} syntaxAt={syntaxAt} />
  );
});

function InteractiveVirtualDiffRows({
  parsed,
  flatLines,
  header,
  wordDiffAt,
  syntaxAt,
  sector,
  focusedHunkIdx,
  selectedLines,
  onToggleLine,
  onClearSelection,
  onStageHunk,
  onUnstageHunk,
  onDiscardHunk,
}: Omit<InteractiveVirtualDiffListProps, "filePath"> & LineLookups & { flatLines: InteractiveDiffLine[]; header?: string }) {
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
  const [hoveredHunk, setHoveredHunk] = useState(-1);

  useEffect(() => {
    setLineNavIdx(-1);
  }, [parsed]);

  const scrollerRef = useRef<HTMLDivElement>(null);
  const focusedRowRef = useRef(-1);
  const rangeExtractor = useCallback(
    (range: Range) => includeRow(defaultRangeExtractor(range), focusedRowRef.current, range.count),
    [],
  );
  const selecting = selectedLines.size > 0;
  const virtualizer = useVirtualizer({
    count: flatLines.length,
    getScrollElement: () => scrollerRef.current,
    estimateSize: () => lineHeight,
    paddingEnd: selecting ? 2 * lineHeight : 0,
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

  const handleDiscardHunk = useCallback(
    (hunkIdx: number) => {
      const changed = parsed.hunks[hunkIdx].lines.flatMap((line, index) => (line.kind === "ctx" ? [] : [makeKey(hunkIdx, index)]));
      const patches = buildPatchesForDiscard(parsed, new Set(changed));
      if (patches.length > 0) onDiscardHunk?.(patches, changed.length);
    },
    [parsed, onDiscardHunk],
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

  const discardable = sector === "unstaged" && !!onDiscardHunk;

  return (
    <div className="relative h-full overflow-hidden">
      <div
        ref={scrollerRef}
        data-diff-scroller
        className="h-full overflow-auto -outline-offset-1 focus-visible:outline-1 focus-visible:outline-ring"
        tabIndex={0}
        onKeyDown={handleKeyDown}
        onPointerLeave={() => setHoveredHunk(-1)}
      >
        <div style={{ height: virtualizer.getTotalSize(), position: "relative" }}>
          {items.map((vi) => {
            const line = flatLines[vi.index];
            if (!line) return null;

            const hunk = line.kind === "meta" ? -1 : line.hunkIdx;
            const isFocusedHunk = line.kind === "hunk" && hunk === focusedHunkIdx;
            const isNavLine = vi.index === navFlatIdx;

            return (
              <div
                key={vi.key}
                onPointerEnter={() => setHoveredHunk(hunk)}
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
                  header={line.kind === "meta" ? header : undefined}
                  checked={selecting && line.kind !== "meta" && line.kind !== "hunk" && selectedLines.has(makeKey(line.hunkIdx, line.hunkLineIdx))}
                  sector={sector}
                  showActions={line.kind === "hunk" && (hunk === hoveredHunk || isFocusedHunk)}
                  onToggleLine={onToggleLine}
                  onApplyHunk={handleApplyHunk}
                  onDiscardHunk={discardable ? handleDiscardHunk : undefined}
                  segments={wordDiffAt(vi.index)}
                  tokens={syntaxAt(vi.index)}
                />
              </div>
            );
          })}
        </div>
      </div>
      {selectionCount > 0 && (
        <div className="absolute inset-x-0 bottom-0 flex flex-wrap items-center justify-end gap-1.5 border-t border-border bg-background px-3 py-1.5">
          <span className="mr-auto text-xs font-medium tabular-nums">{linesSelectedLabel}</span>
          <Button type="button" variant="ghost" size="xs" onClick={onClearSelection}>
            {t("diff.cancel")}
          </Button>
          {discardable && (
            <Button type="button" variant="destructive" size="xs" onClick={handleDiscardSelectionButton}>
              {discardLabel}
            </Button>
          )}
          <Button type="button" size="xs" onClick={handleApplySelectionButton}>
            {applyLabel}
          </Button>
        </div>
      )}
    </div>
  );
}

function QuietState({ title, hint }: { title: string; hint?: string }) {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-1 px-6 text-center text-xs text-muted-foreground">
      <p className="font-medium text-foreground">{title}</p>
      {hint && <p>{hint}</p>}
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
  /** Zero-based patch-line indices Git reported as moved (read-only list only). */
  movedLines?: ReadonlySet<number>;
  /** Side-aware range commenting; replaces the new-line-only comment anchors when set. */
  commentRange?: DiffRangeProps;
}) {
  const { t } = useTranslation();
  const headerText = useDiffHeaderText();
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
        aria-live="polite"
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
  if (failed) return <QuietState title={t("diff.loadFailedTitle")} hint={failedHint} />;
  if (isBinary) return <QuietState title={t("diff.binaryFile")} hint={t("diff.binaryHint")} />;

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

  if (interactive && resolvedParsedDiff && untrackedPlain == null) {
    const { notes } = readDiffFileHeader(resolvedParsedDiff.metaLines);
    if (notes.length > 0) return <QuietState title={headerText({ path: "", notes })} />;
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
    return <VirtualDiffList lines={displayedDiffLines} filePath={filePath} movedLines={movedLines} />;
  }

  return <QuietState title={t("diff.noChangesTitle")} hint={emptyHint} />;
}
