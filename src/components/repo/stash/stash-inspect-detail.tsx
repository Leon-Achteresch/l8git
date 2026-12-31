import { Button } from "@/components/ui/button";
import { KeepWhileLoading } from "@/components/ui/keep-while-loading";
import { CommitInspectDiff, type FileDiffPayload } from "@/components/repo/commit/commit-inspect-diff";
import { CommitInspectFileTabs } from "@/components/repo/commit/commit-inspect-file-tabs";
import { CommitInspectHeader } from "@/components/repo/commit/commit-inspect-header";
import { CommitInspectMessage } from "@/components/repo/commit/commit-inspect-message";
import { firstShownFile, type CommitChangedFile } from "@/lib/commit-details";
import { toastError } from "@/lib/error-toast";
import { invoke } from "@tauri-apps/api/core";
import { Loader2 } from "lucide-react";
import { useCallback, useEffect, useMemo, useState, useRef } from "react";
import { useTranslation } from "react-i18next";
import { SpinIcon, pulseKeyframes, pulseTransition } from "@/components/motion/kit";
import { m } from "motion/react";

type InspectPayload = { header: string; files: CommitChangedFile[] };

export function StashInspectDetail({
  path,
  stashIndex,
  expectedHash,
  onClose,
}: {
  path: string;
  stashIndex: number | null;
  expectedHash?: string;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const inspectEpoch = useRef(0);
  const diffEpoch = useRef(0);
  useEffect(() => () => { inspectEpoch.current++; diffEpoch.current++; }, []);
  const [payload, setPayload] = useState<InspectPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [selectedFile, setSelectedFile] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const selectedEntry = useMemo(() => payload?.files.find(file => file.path === selectedFile), [payload, selectedFile]);
  const previousFile = selectedEntry?.previous_path ?? undefined;
  const diffKey = JSON.stringify([path, expectedHash ?? stashIndex, selectedFile, previousFile]);
  const [diffState, setDiffState] = useState({
    key: "", data: null as FileDiffPayload | null, loading: false, failed: false,
  });
  const fileDiff = diffState.key === diffKey ? diffState.data : null;
  const diffLoading = !!selectedFile && (diffState.key !== diffKey || diffState.loading);
  const diffFailed = diffState.key === diffKey && diffState.failed;

  const loadInspect = useCallback(async () => {
    if (stashIndex == null) {
      inspectEpoch.current++;
      setPayload(null);
      setFailed(false);
      return;
    }
    const epoch = ++inspectEpoch.current;
    setLoading(true);
    setFailed(false);
    try {
      const out = await invoke<InspectPayload>("git_stash_show", {
        path,
        index: stashIndex,
        expectedHash,
      });
      if (inspectEpoch.current !== epoch) return;
      setPayload(out);
      setSelectedFile(current => firstShownFile(out.files, current)?.path ?? null);
    } catch (e) {
      if (inspectEpoch.current !== epoch) return;
      setFailed(true);
      setPayload(null);
      toastError(String(e));
    } finally {
      if (inspectEpoch.current === epoch) setLoading(false);
    }
  }, [path, stashIndex, expectedHash]);

  const loadFileDiff = useCallback(async () => {
    const epoch = ++diffEpoch.current;
    if (stashIndex == null || !selectedFile) return;
    setDiffState({ key: diffKey, data: null, loading: true, failed: false });
    try {
      const out = await invoke<FileDiffPayload>("git_stash_file_diff", {
        path,
        index: stashIndex,
        expectedHash,
        file: selectedFile,
        ...(previousFile ? { previousFile } : {}),
      });
      if (diffEpoch.current === epoch) setDiffState({ key: diffKey, data: out, loading: false, failed: false });
    } catch (e) {
      if (diffEpoch.current !== epoch) return;
      setDiffState({ key: diffKey, data: null, loading: false, failed: true });
      toastError(String(e));
    }
  }, [path, stashIndex, selectedFile, expectedHash, previousFile, diffKey]);

  useEffect(() => {
    void loadInspect();
  }, [loadInspect]);

  useEffect(() => {
    void loadFileDiff();
  }, [loadFileDiff]);

  useEffect(() => {
    if (stashIndex == null) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.defaultPrevented) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [stashIndex, onClose]);

  const refreshAll = useCallback(() => {
    void loadInspect();
    void loadFileDiff();
  }, [loadInspect, loadFileDiff]);

  if (stashIndex == null) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-2 bg-background/40 text-center text-sm text-muted-foreground">
        <span>{t("stash.pickHint")}</span>
      </div>
    );
  }

  return (
    <div className="flex h-full flex-col overflow-hidden bg-background/95">
      <CommitInspectHeader
        title={t("stash.inspectHeaderTitle")}
        onRefresh={refreshAll}
        onClose={onClose}
        loading={loading}
      />
      <div className="min-h-0 flex-1">
        {loading && !payload ? (
          <div className="flex h-full flex-col items-center justify-center gap-4">
            <SpinIcon icon={Loader2} className="h-8 w-8 text-primary" />
            <m.span animate={pulseKeyframes} transition={pulseTransition} className="text-sm font-medium tracking-wide text-muted-foreground">
              {t("stash.inspectLoading")}
            </m.span>
          </div>
        ) : failed ? (
          <div className="flex h-full flex-col items-center justify-center gap-3 px-6 text-center">
            <div className="rounded-full bg-destructive/10 p-3 text-destructive">
              <Loader2 className="h-6 w-6" />
            </div>
            <span className="text-sm font-semibold text-foreground">
              {t("stash.detailLoadFailed")}
            </span>
            <Button variant="outline" onClick={() => void loadInspect()}>{t("audit.retry")}</Button>
          </div>
        ) : (
          <div className="flex h-full min-h-0 flex-col">
            {payload?.header ? (
              <CommitInspectMessage message={payload.header} />
            ) : null}
            {payload && (
              <CommitInspectFileTabs
                files={payload.files}
                selectedFile={selectedFile}
                onSelectFile={setSelectedFile}
                query={query}
                onQueryChange={setQuery}
              >
                {payload.files.length > 0 && (
                  <KeepWhileLoading loading={diffLoading}>
                    <CommitInspectDiff
                      key={diffKey}
                      repoPath={path}
                      commitHash={expectedHash ?? `stash@{${stashIndex}}`}
                      previousFile={previousFile}
                      stashSource={selectedEntry?.untracked ? "untracked" : "tracked"}
                      stats={selectedEntry?.binary ? undefined : selectedEntry}
                      selectedFile={selectedFile}
                      fileDiff={fileDiff}
                      loading={diffLoading}
                      failed={diffFailed}
                    />
                  </KeepWhileLoading>
                )}
              </CommitInspectFileTabs>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
