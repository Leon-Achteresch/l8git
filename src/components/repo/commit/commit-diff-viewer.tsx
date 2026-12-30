import { formatBackendError } from '@/lib/backend-error';
import { SpinIcon } from "@/components/motion/kit";
import { DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator } from "@/components/ui/dropdown-menu";
import { useCommitPrefs } from "@/lib/commit-prefs";
import { loadDiffPreview, type DiffPreviewRequest, type DiffPreviewResponse } from "@/lib/diff-preview";
import { DEFAULT_CONTEXT, isTransformed, useDiffViewOptions } from "@/lib/workbench-ui/diff-view-options";
import { Loader2 } from "lucide-react";
import { Suspense, lazy, useEffect, useMemo, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { DiffFileHeading, type DiffStats } from "./diff-file-heading";
import { DiffLayoutItems, DiffOptionBar, DiffOptionItems } from "./diff-view-options";
import { RemovableChip } from "./removable-chip";
import { semanticKind } from "../github/semantic-kind";
import { UnifiedDiffBody } from "./unified-diff-body";

const MonacoDiffViewer = lazy(() =>
  import("./monaco-diff-viewer").then((m) => ({ default: m.MonacoDiffViewer })),
);
const SemanticDiffView = lazy(() =>
  import("../github/semantic-diff").then((m) => ({ default: m.SemanticDiffView })),
);
const IssueFromDiffItem = lazy(() =>
  import("../github/issue-from-diff").then((m) => ({ default: m.IssueFromDiffItem })),
);
const IssueFromDiffDialog = lazy(() =>
  import("../github/issue-from-diff").then((m) => ({ default: m.IssueFromDiffDialog })),
);

export type DiffPreviewSource = {
  path: string;
  request: Omit<DiffPreviewRequest, "ignoreWhitespace" | "colorMoved" | "context">;
  /** Effective pinned revisions for semantic views (merge-base already resolved by the caller). */
  revisions?: { base: string; head: string };
};

/** A working-copy preview waits for its source snapshot (null while loading).
 * Pinned commit previews have stable revisions and omit the snapshot. */
export function useDiffPreview(source: DiffPreviewSource | undefined, revision?: object | null) {
  const opts = useDiffViewOptions();
  const key = source ? JSON.stringify(source) : "";
  const [expanded, setExpanded] = useState<{ key: string; lines: number } | null>(null);
  const context = expanded?.key === key ? expanded.lines : DEFAULT_CONTEXT;
  const setContext = (lines: number) => setExpanded({ key, lines });
  useEffect(() => setExpanded(current => current?.key === key ? current : null), [key]);
  const active = !!source && revision !== null && isTransformed(opts, context);
  const path = source?.path;
  const { kind, file, previousFile, base, head } = source?.request ?? {};
  const { ignoreWhitespace, colorMoved } = opts;
  const input = useMemo(() => {
    if (!active || path === undefined || kind === undefined || file === undefined) return null;
    return { path, request: { kind, file, previousFile, base, head, ignoreWhitespace, colorMoved, context } };
  }, [active, path, kind, file, previousFile, base, head, ignoreWhitespace, colorMoved, context]);
  const [result, setResult] = useState<{
    input: NonNullable<typeof input>;
    revision?: object | null;
    res: DiffPreviewResponse | null;
    error: string | null;
  } | null>(null);
  useEffect(() => {
    setResult(null);
    if (!input) return;
    let live = true;
    loadDiffPreview(input.path, input.request)
      .then(
        res => { if (live) setResult({ input, revision, res, error: null }); },
        error => { if (live) setResult({ input, revision, res: null, error: formatBackendError(error) }); },
      );
    return () => {
      live = false;
    };
  }, [input, revision]);
  const current = result && result.input === input && result.revision === revision ? result : null;
  return { opts, context, setContext, active, res: current?.res ?? null, error: current?.error ?? null, loading: active && !current };
}

export type DiffPreviewState = ReturnType<typeof useDiffPreview>;

/** Read-only diff of one file: virtualized rows inline, Monaco only side by side. */
export function CommitDiffViewer({
  unifiedText,
  filename,
  previousFilename,
  stats,
  preview,
  menu,
}: {
  unifiedText: string;
  filename: string;
  previousFilename?: string;
  stats?: DiffStats;
  /** Enables whitespace / moved-code / context controls for this pinned file. */
  preview?: DiffPreviewSource;
  menu?: ReactNode;
}) {
  const { t } = useTranslation();
  const layoutMode = useCommitPrefs((s) => s.diffLayoutMode);
  const p = useDiffPreview(preview);
  const semantic = preview?.revisions ? semanticKind(filename) : null;
  const [view, setView] = useState<"patch" | "semantic">("patch");
  useEffect(() => setView("patch"), [filename]);
  const [issueOpen, setIssueOpen] = useState(false);
  const sha = preview?.request.head;
  const showSemantic = view === "semantic" && !!semantic;
  const text = p.active && p.res ? p.res.patch : unifiedText;
  const moved = useMemo(() => new Set(p.active && p.res ? p.res.movedLines : []), [p.active, p.res]);
  const status = p.error
    ? t("diffView.previewFailed", { error: p.error })
    : p.res?.truncated
      ? t("diffView.truncated")
      : p.opts.colorMoved && layoutMode === "sideBySide"
        ? t("diffView.movedInlineOnly")
        : null;
  return (
    <div className="flex h-full min-h-0 w-full flex-col overflow-hidden">
      <DiffFileHeading
        path={filename}
        title={previousFilename ? `${previousFilename} → ${filename}` : filename}
        stats={stats}
        menu={
          <>
            {semantic && (
              <>
                <DropdownMenuRadioGroup value={view} onValueChange={(value) => setView(value as "patch" | "semantic")}>
                  <DropdownMenuRadioItem value="patch">{t("semantic.patch")}</DropdownMenuRadioItem>
                  <DropdownMenuRadioItem value="semantic">{t(`semantic.mode.${semantic}`)}</DropdownMenuRadioItem>
                </DropdownMenuRadioGroup>
                <DropdownMenuSeparator />
              </>
            )}
            <DiffLayoutItems />
            {preview && !showSemantic && (
              <>
                <DropdownMenuSeparator />
                <DiffOptionItems preview={p} />
              </>
            )}
            <DropdownMenuSeparator className="last:hidden" />
            {menu}
            {preview && sha && (
              <Suspense fallback={null}>
                <IssueFromDiffItem path={preview.path} sha={sha} onSelect={() => setIssueOpen(true)} />
              </Suspense>
            )}
          </>
        }
      >
        {showSemantic && <RemovableChip label={t(`semantic.mode.${semantic}`)} onRemove={() => setView("patch")} />}
      </DiffFileHeading>
      {!showSemantic && (
        <DiffOptionBar preview={p}>
          {p.loading && <SpinIcon icon={Loader2} className="size-3" />}
          {status && <span role="status">{status}</span>}
        </DiffOptionBar>
      )}
      <div className="min-h-0 flex-1">
        {showSemantic && preview?.revisions ? (
          <Suspense
            fallback={
              <div className="flex h-full items-center justify-center">
                <SpinIcon icon={Loader2} className="h-6 w-6 text-primary/50" />
              </div>
            }
          >
            <SemanticDiffView path={preview.path} file={filename} previousFile={preview.request.previousFile} base={preview.revisions.base} head={preview.revisions.head} kind={semantic} />
          </Suspense>
        ) : p.active && p.loading && !p.res ? (
          <div className="flex h-full items-center justify-center">
            <SpinIcon icon={Loader2} className="h-6 w-6 text-primary/50" />
          </div>
        ) : layoutMode === "sideBySide" ? (
          <Suspense
            fallback={
              <div className="flex h-full items-center justify-center">
                <SpinIcon icon={Loader2} className="h-6 w-6 text-primary/50" />
              </div>
            }
          >
            <MonacoDiffViewer unifiedText={text} filename={filename} />
          </Suspense>
        ) : (
          // Monaco's inline mode renders every deleted line eagerly, which stutters on big diffs.
          <UnifiedDiffBody
            loading={false}
            failed={false}
            isBinary={false}
            unifiedText={text}
            untrackedPlain={null}
            emptyHint={p.active && p.opts.ignoreWhitespace ? t("diffView.whitespaceOnly") : t("commitInspect.noTextChanges")}
            failedHint={t("diff.diffLoadFailedFallback")}
            filePath={filename}
            movedLines={moved}
          />
        )}
      </div>
      {issueOpen && preview && sha && (
        <Suspense fallback={null}>
          <IssueFromDiffDialog path={preview.path} file={filename} sha={sha} onClose={() => setIssueOpen(false)} />
        </Suspense>
      )}
    </div>
  );
}
