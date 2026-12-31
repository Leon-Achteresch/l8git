import { SpinIcon } from "@/components/motion/kit";
import { DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator } from "@/components/ui/dropdown-menu";
import { useCommitPrefs } from "@/lib/commit-prefs";
import { Loader2 } from "lucide-react";
import { Suspense, lazy, useEffect, useMemo, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { useDiffPreview, type DiffPreviewSource } from "./commit-diff-viewer";
import { CommitInspectDiffBody } from "./commit-inspect-diff-body";
import { DiffFileHeading, type DiffStats } from "./diff-file-heading";
import { DiffLayoutItems, DiffOptionBar, DiffOptionItems } from "./diff-view-options";
import { RemovableChip } from "./removable-chip";
import { semanticKind } from "../github/semantic-kind";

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

export function CommitInspectDiffViewer({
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
          <CommitInspectDiffBody
            unifiedText={text}
            filePath={filename}
            movedLines={moved}
            emptyHint={p.active && p.opts.ignoreWhitespace ? t("diffView.whitespaceOnly") : t("commitInspect.noTextChanges")}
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
