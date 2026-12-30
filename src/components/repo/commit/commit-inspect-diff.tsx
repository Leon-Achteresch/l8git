import { looksLikeLfsPointerText } from "@/lib/media";
import { Loader2 } from "lucide-react";
import { lazy, Suspense, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { SpinIcon } from "@/components/motion/kit";

import { CommitDiffViewer } from "./commit-diff-viewer";
import { DiffFileHeading, type DiffStats } from "./diff-file-heading";

const MediaDiffPanel = lazy(() =>
  import("@/components/repo/media/media-diff-panel").then((m) => ({
    default: m.MediaDiffPanel,
  })),
);

export type FileDiffPayload = { diff: string | null; is_binary: boolean };

const loadingIndicator = (
  <div className="flex h-full items-center justify-center transition-opacity delay-150 duration-75 starting:opacity-0">
    <SpinIcon icon={Loader2} className="size-5 text-muted-foreground" />
  </div>
);

export function CommitInspectDiff({
  repoPath,
  commitHash,
  selectedFile,
  previousFile,
  stats,
  fileDiff,
  loading,
  failed,
  missingLocalContent = false,
  previewable = false,
  stashSource,
  menu,
}: {
  repoPath: string;
  commitHash: string | null;
  selectedFile: string | null;
  previousFile?: string;
  stats?: DiffStats;
  fileDiff: FileDiffPayload | null;
  loading: boolean;
  failed: boolean;
  missingLocalContent?: boolean;
  /** Real commits only (not stashes): enables display options via repo_diff_preview. */
  previewable?: boolean;
  stashSource?: "tracked" | "untracked";
  menu?: ReactNode;
}) {
  const { t } = useTranslation();
  const isLfs = looksLikeLfsPointerText(fileDiff?.diff);
  const showMedia = !!fileDiff && (fileDiff.is_binary || isLfs);
  if (!selectedFile) {
    return <p className="px-3 py-2 text-[0.8125rem] text-muted-foreground">{t("commitInspect.pickFileForDiff")}</p>;
  }
  if (!loading && !failed && !missingLocalContent && !showMedia && fileDiff?.diff) {
    return (
      <CommitDiffViewer
        unifiedText={fileDiff.diff}
        filename={selectedFile}
        previousFilename={previousFile}
        stats={stats}
        menu={menu}
        preview={previewable && commitHash ? { path: repoPath, request: { kind: "commit", file: selectedFile, previousFile, head: commitHash }, revisions: { base: `${commitHash}^`, head: commitHash } } : undefined}
      />
    );
  }
  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden">
      <DiffFileHeading
        path={selectedFile}
        title={previousFile ? `${previousFile} → ${selectedFile}` : selectedFile}
        stats={stats}
        menu={menu}
      />
      <div className="min-h-0 flex-1 overflow-hidden">
        {loading ? (
          loadingIndicator
        ) : missingLocalContent ? (
          <p role="status" className="px-3 py-2 text-[0.8125rem] text-muted-foreground">
            {t("backendErrors.git.missingLocalCommitFile")}
          </p>
        ) : failed ? (
          <p role="status" className="px-3 py-2 text-[0.8125rem] text-muted-foreground">
            {t("diff.diffLoadFailedFallback")}
          </p>
        ) : showMedia && commitHash ? (
          <Suspense fallback={loadingIndicator}>
            <MediaDiffPanel
              key={`${commitHash}:${selectedFile}`}
              repoPath={repoPath}
              filePath={selectedFile}
              beforeFilePath={previousFile}
              beforeTreeish={stashSource === "untracked" ? [] : `${commitHash}~1`}
              afterTreeish={stashSource === "untracked" ? `${commitHash}^3` : commitHash}
              beforeLabel={t("media.sideParentCommit")}
              afterLabel={t(stashSource ? "media.sideStash" : "media.sideThisCommit")}
              checkLfs={isLfs}
            />
          </Suspense>
        ) : (
          <p className="px-3 py-2 text-[0.8125rem] text-muted-foreground">{t("commitInspect.noTextChanges")}</p>
        )}
      </div>
    </div>
  );
}
