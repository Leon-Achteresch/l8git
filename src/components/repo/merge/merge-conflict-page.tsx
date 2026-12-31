import { ListRow } from "@/components/ui/list-row";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import { externalToolsSupported, openExternalMerge } from "@/lib/external-tools";
import { AppHeader } from "@/components/app/app-header";
import { Button } from "@/components/ui/button";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { useCommitPrefs, type MergeEditorMode } from "@/lib/commit-prefs";
import { toastRebaseError } from "@/components/repo/rebase/rebase-errors";
import { notifyRebaseResult } from "@/components/repo/rebase/rebase-feedback";
import { hasUnresolvedConflicts } from "@/lib/conflict-parser";
import { toastError } from "@/lib/error-toast";
import type { ConflictVersions } from "@/lib/repo-store";
import { useRepoStore } from "@/lib/repo-store";
import { useUiStore } from "@/lib/ui-store";
import {
  AlertTriangle,
  CheckCircle2,
  Columns2,
  Columns3,
  FastForward,
  FileCode2,
  GitCommit,
  GitMerge,
  Loader2,
  X,
} from "lucide-react";
import { lazy, Suspense, useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { SpinIcon } from "@/components/motion/kit";

const MergeEditor3Way = lazy(() =>
  import("./merge-editor-3way").then((m) => ({ default: m.MergeEditor3Way })),
);
const MergeEditor2Way = lazy(() =>
  import("./merge-editor-2way").then((m) => ({ default: m.MergeEditor2Way })),
);

const EXT_MAP: Record<string, string> = {
  ts: "typescript",
  tsx: "typescript",
  js: "javascript",
  jsx: "javascript",
  rs: "rust",
  py: "python",
  go: "go",
  java: "java",
  kt: "kotlin",
  swift: "swift",
  c: "c",
  cpp: "cpp",
  cs: "csharp",
  css: "css",
  scss: "scss",
  html: "html",
  xml: "xml",
  json: "json",
  yaml: "yaml",
  yml: "yaml",
  toml: "toml",
  md: "markdown",
  sh: "shell",
  sql: "sql",
  graphql: "graphql",
  proto: "protobuf",
  dart: "dart",
  lua: "lua",
  vue: "html",
  svelte: "html",
  php: "php",
  tf: "hcl",
  rb: "ruby",
};

function detectLanguage(filename: string): string {
  const ext = filename.split(".").pop()?.toLowerCase() ?? "";
  return EXT_MAP[ext] ?? "plaintext";
}

interface FileState {
  versions: ConflictVersions | null;
  loading: boolean;
  resolved: boolean;
}

export function MergeConflictPage({
  path,
  onClose,
}: {
  path: string;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const mergeState = useRepoStore((s) => s.mergeState[path]);
  const rebaseState = useRepoStore((s) => s.rebaseState[path]);
  const rebaseActive = rebaseState?.in_progress ?? false;
  const conflictedFiles = rebaseActive
    ? rebaseState.conflicted_paths
    : (mergeState?.conflicted_paths ?? []);
  const initialFile = useUiStore((s) => s.mergeEditorInitialFile);

  const mode = useCommitPrefs((s) => s.mergeEditorMode);
  const setMode = useCommitPrefs((s) => s.setMergeEditorMode);
  const [selectedFile, setSelectedFile] = useState<string | null>(null);
  const [fileStates, setFileStates] = useState<Record<string, FileState>>({});
  const [saving, setSaving] = useState(false);
  const [committing, setCommitting] = useState(false);

  useEffect(() => {
    void useRepoStore.getState().reloadMergeState(path);
    void useRepoStore.getState().reloadRebaseState(path);
  }, [path]);

  useEffect(() => {
    if (selectedFile === null && conflictedFiles.length > 0) {
      const hint =
        initialFile && conflictedFiles.includes(initialFile)
          ? initialFile
          : null;
      setSelectedFile(hint ?? conflictedFiles[0] ?? null);
    }
  }, [conflictedFiles, selectedFile, initialFile]);

  useEffect(() => {
    if (!selectedFile) return;
    const existing = fileStates[selectedFile];
    if (existing?.versions || existing?.loading) return;

    setFileStates((prev) => ({
      ...prev,
      [selectedFile]: { versions: null, loading: true, resolved: false },
    }));

    useRepoStore
      .getState()
      .mergeGetConflictVersions(path, selectedFile)
      .then((versions) => {
        const resolved = !hasUnresolvedConflicts(versions.current);
        setFileStates((prev) => ({
          ...prev,
          [selectedFile]: { versions, loading: false, resolved },
        }));
      })
      .catch((err) => {
        toastError(String(err));
        setFileStates((prev) => ({
          ...prev,
          [selectedFile]: { versions: null, loading: false, resolved: false },
        }));
      });
  }, [selectedFile, path, fileStates]);

  const handleSave = useCallback(
    async (content: string) => {
      if (!selectedFile) return;
      const versions = fileStates[selectedFile]?.versions;
      setSaving(true);
      try {
        await useRepoStore
          .getState()
          .mergeSaveResolved(path, selectedFile, content);
        toast.success(t("mergeConflictPage.toastFileSaved"));
        setFileStates((prev) => {
          const state = prev[selectedFile];
          if (!versions || state?.versions !== versions) return prev;
          return {
            ...prev,
            [selectedFile]: { ...state, versions: { ...versions, current: content }, resolved: true },
          };
        });
      } catch (err) {
        toastError(String(err));
      } finally {
        setSaving(false);
      }
    },
    [selectedFile, fileStates, path, t],
  );

  async function handleCommit() {
    setCommitting(true);
    try {
      if (rebaseActive) {
        const res = await useRepoStore.getState().rebaseContinue(path);
        notifyRebaseResult(path, res);
        if (res.status === "conflict") {
          setFileStates({});
          setSelectedFile(null);
        } else {
          onClose();
        }
      } else {
        await useRepoStore.getState().mergeCommit(path);
        toast.success(t("mergeConflictPage.toastCommitted"));
        onClose();
      }
    } catch (err) {
      if (rebaseActive) toastRebaseError(err);
      else toastError(String(err));
    } finally {
      setCommitting(false);
    }
  }

  const allResolved =
    conflictedFiles.length > 0
      ? conflictedFiles.every((f) => fileStates[f]?.resolved)
      : rebaseActive || Boolean(mergeState?.in_progress);

  const current = selectedFile ? fileStates[selectedFile] : null;
  const filesBadge = t("mergeConflictPage.filesBadge", {
    count: conflictedFiles.length,
  });

  return (
    <div data-transient className="fixed inset-0 z-50 flex flex-col bg-background">
      <AppHeader />
      <header className="flex items-center gap-3 border-b border-border bg-card px-4 py-2.5">
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          onClick={onClose}
          title={t("mergeConflictPage.closeTitle")}
        >
          <X className="h-4 w-4" />
        </Button>
        <span className="font-medium">
          {rebaseActive
            ? t("mergeConflictPage.headerTitleRebase")
            : t("mergeConflictPage.headerTitle")}
        </span>
        <span className="rounded bg-muted px-1.5 py-0.5 font-mono text-xs text-muted-foreground">
          {filesBadge}
        </span>
        {rebaseActive && rebaseState.total > 0 ? (
          <span className="rounded bg-git-modified/20 px-1.5 py-0.5 font-mono text-xs">
            {t("rebaseBanner.progress", {
              step: rebaseState.step,
              total: rebaseState.total,
            })}
          </span>
        ) : null}

        <ToggleGroup
          type="single"
          value={mode}
          onValueChange={(value) => value && setMode(value as MergeEditorMode)}
          variant="outline"
          size="sm"
          className="ml-auto"
        >
          <ToggleGroupItem
            value="3way"
            aria-label={t("mergeConflictPage.modeThreeWay")}
            title={t("mergeConflictPage.modeThreeWayTitle")}
          >
            <Columns3 />
            {t("mergeConflictPage.modeThreeWay")}
          </ToggleGroupItem>
          <ToggleGroupItem
            value="2way"
            aria-label={t("mergeConflictPage.modeTwoWay")}
            title={t("mergeConflictPage.modeTwoWayTitle")}
          >
            <Columns2 />
            {t("mergeConflictPage.modeTwoWay")}
          </ToggleGroupItem>
        </ToggleGroup>

        <Button
          type="button"
          size="sm"
          disabled={!allResolved || committing}
          onClick={() => void handleCommit()}
          title={
            !allResolved
              ? rebaseActive
                ? t("mergeConflictPage.continueDisabledHint")
                : t("mergeConflictPage.commitDisabledHint")
              : undefined
          }
        >
          {rebaseActive ? (
            <FastForward className="mr-1 h-3.5 w-3.5" />
          ) : (
            <GitCommit className="mr-1 h-3.5 w-3.5" />
          )}
          {committing
            ? "…"
            : rebaseActive
              ? t("mergeConflictPage.continueRebaseButton")
              : t("mergeConflictPage.commitButton")}
        </Button>
      </header>

      <div className="flex min-h-0 flex-1 overflow-hidden">
        <aside className="flex w-56 flex-shrink-0 flex-col border-r border-border bg-card">
          <div className="border-b border-border px-3 py-2 text-xs font-medium text-muted-foreground">
            {t("mergeConflictPage.sidebarHeading")}
          </div>
          <ul className="flex-1 overflow-y-auto py-1">
            {conflictedFiles.map((file) => {
              const state = fileStates[file];
              const isSelected = file === selectedFile;
              return (
                <li key={file}>
                  <ContextMenu>
                    <ContextMenuTrigger asChild>
                      <ListRow
                        size="sm"
                        active={isSelected}
                        onClick={() => setSelectedFile(file)}
                        className="rounded-none px-3"
                        title={file}
                      >
                        {state?.resolved ? (
                          <CheckCircle2 className="text-git-added" />
                        ) : (
                          <AlertTriangle className="text-git-modified" />
                        )}
                        <span className="truncate font-mono">
                          {file.split("/").pop()}
                        </span>
                      </ListRow>
                    </ContextMenuTrigger>
                    {externalToolsSupported() && <ContextMenuContent>
                      <ContextMenuItem
                        onSelect={() =>
                          void openExternalMerge(path, file).then(() =>
                            // Drop cached versions so the editor shows what the tool saved.
                            setFileStates((prev) => {
                              const next = { ...prev };
                              delete next[file];
                              return next;
                            }),
                          )
                        }
                      >
                        <GitMerge className="size-3.5" />
                        {t("externalTools.openMerge")}
                      </ContextMenuItem>
                    </ContextMenuContent>}
                  </ContextMenu>
                </li>
              );
            })}
          </ul>
        </aside>

        <main className="flex min-h-0 min-w-0 flex-1 flex-col">
          {!selectedFile ? (
            <div className="flex h-full flex-col items-center justify-center gap-3 text-center text-muted-foreground">
              <FileCode2 className="h-8 w-8 opacity-40" />
              <span className="text-sm">{t("mergeConflictPage.pickFile")}</span>
            </div>
          ) : current?.loading ? (
            <div className="flex h-full items-center justify-center">
              <SpinIcon icon={Loader2} className="h-6 w-6 text-primary/50" />
            </div>
          ) : current?.versions ? (
            <Suspense
              fallback={
                <div className="flex h-full items-center justify-center">
                  <SpinIcon icon={Loader2} className="h-6 w-6 text-primary/50" />
                </div>
              }
            >
              {mode === "3way" ? (
                <MergeEditor3Way
                  key={`3way-${selectedFile}`}
                  versions={current.versions}
                  rebaseState={rebaseState}
                  language={detectLanguage(selectedFile)}
                  filePath={selectedFile}
                  repoPath={path}
                  onSave={(content) => void handleSave(content)}
                  saving={saving}
                />
              ) : (
                <MergeEditor2Way
                  key={`2way-${selectedFile}`}
                  versions={current.versions}
                  rebaseState={rebaseState}
                  language={detectLanguage(selectedFile)}
                  filePath={selectedFile}
                  repoPath={path}
                  onSave={(content) => void handleSave(content)}
                  saving={saving}
                />
              )}
            </Suspense>
          ) : (
            <div className="flex h-full items-center justify-center text-sm text-muted-foreground">
              {t("mergeConflictPage.loadFailed")}
            </div>
          )}
        </main>
      </div>
    </div>
  );
}
