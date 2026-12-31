import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { toastError } from "@/lib/error-toast";
import { permanentCodeLink } from "@/lib/github-expansion/api";
import { isTarget, useGithubTarget } from "@/lib/github-ui/target";
import { invoke } from "@tauri-apps/api/core";
import { CircleDot } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";

import { deferredDialog } from "@/components/ui/deferred-dialog";
import { parseLineRange } from "./pr-permalink-button";

const IssueCreateDialog = deferredDialog(() => import("./issue-create-dialog").then(m => m.IssueCreateDialog));

/** Fenced snippet + SHA-pinned permalink for an issue body. Fence grows past any backticks in the code. */
export function issueBodyFromCode(file: string, sha: string, url: string, start: number, end: number, code: string): string {
  const fence = "`".repeat(Math.max(3, ...(code.match(/`+/g) ?? []).map((f) => f.length + 1)));
  const ext = /\.([A-Za-z0-9]+)$/.exec(file)?.[1] ?? "";
  return [`${url}`, "", `\`${file}\` L${start}${end !== start ? `-L${end}` : ""} @ \`${sha.slice(0, 12)}\``, "", `${fence}${ext}`, code, fence].join("\n");
}

function usePinnedTarget(path: string, sha: string) {
  const target = useGithubTarget(path);
  return isTarget(target) && /^[0-9a-f]{40,64}$/i.test(sha) ? target : null;
}

function useIssueDraft({ path, file, sha }: { path: string; file: string; sha: string }) {
  const { t } = useTranslation();
  const target = usePinnedTarget(path, sha);
  const [range, setRange] = useState("");
  const [draft, setDraft] = useState<{ title: string; body: string } | null>(null);
  const parsed = parseLineRange(range);
  async function prepare() {
    if (!target || !parsed?.[0]) return;
    const [start, end = start] = parsed as [number, number?];
    try {
      const text = await invoke<string>("repo_file_content_at", { path, file, treeish: sha });
      const lines = text.split("\n");
      if (end > lines.length) throw new Error(t("issueDiff.outOfRange", { lines: lines.length }));
      const url = permanentCodeLink(target.account, target.fullName, sha, file, start, end === start ? undefined : end);
      setDraft({ title: "", body: issueBodyFromCode(file, sha, url, start, end, lines.slice(start - 1, end).join("\n")) });
    } catch (e) {
      toastError(String(e));
    }
  }
  return { target, range, setRange, ready: !!parsed?.[0], prepare, draft, setDraft };
}

export function IssueFromDiffItem({ path, sha, onSelect }: { path: string; sha: string; onSelect: () => void }) {
  const { t } = useTranslation();
  return usePinnedTarget(path, sha) && <DropdownMenuItem inset onSelect={onSelect}>{t("issueDiff.create")}</DropdownMenuItem>;
}

export function IssueFromDiffDialog({ onClose, ...source }: { path: string; file: string; sha: string; onClose: () => void }) {
  const { t } = useTranslation();
  const { target, range, setRange, ready, prepare, draft } = useIssueDraft(source);
  if (!target) return null;
  if (draft) {
    return <IssueCreateDialog account={target.account} fullName={target.fullName} open onOpenChange={(o) => !o && onClose()} initialTitle={draft.title} initialBody={draft.body} />;
  }
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>{t("issueDiff.create")}</DialogTitle>
          <DialogDescription className="break-all font-mono text-xs">{source.sha.slice(0, 12)} · {source.file}</DialogDescription>
        </DialogHeader>
        <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); void prepare(); }}>
          <label className="block text-xs text-muted-foreground">
            {t("issueDiff.lines")}
            <Input autoFocus value={range} onChange={(e) => setRange(e.target.value)} placeholder="L10-L24" className="mt-1 font-mono text-xs text-foreground" />
          </label>
          <Button type="submit" size="sm" className="w-full" disabled={!ready}>{t("issueDiff.compose")}</Button>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** 29: create a GitHub issue from selected lines of a pinned revision. */
export function IssueFromDiffButton({ path, file, sha }: { path: string; file: string; sha: string }) {
  const { t } = useTranslation();
  const { target, range, setRange, ready, prepare, draft, setDraft } = useIssueDraft({ path, file, sha });
  if (!target) return null;
  return (
    <>
      <Popover>
        <PopoverTrigger asChild>
          <Button variant="ghost" size="sm" className="h-6 gap-1 px-1.5 text-[11px]" title={t("issueDiff.create")}>
            <CircleDot className="h-3 w-3" />
          </Button>
        </PopoverTrigger>
        <PopoverContent className="w-64 p-2" align="end">
          <form className="space-y-1.5" onSubmit={(e) => { e.preventDefault(); void prepare(); }}>
            <p className="text-xs font-medium">{t("issueDiff.create")}</p>
            <label className="block text-[11px] text-muted-foreground">
              {t("issueDiff.lines")}
              <Input autoFocus value={range} onChange={(e) => setRange(e.target.value)} placeholder="L10-L24" className="mt-0.5 h-7 font-mono text-xs" />
            </label>
            <p className="truncate font-mono text-[10px] text-muted-foreground">{sha.slice(0, 12)} · {file}</p>
            <Button type="submit" size="sm" className="h-7 w-full text-xs" disabled={!ready}>{t("issueDiff.compose")}</Button>
          </form>
        </PopoverContent>
      </Popover>
      {draft && (
        <IssueCreateDialog account={target.account} fullName={target.fullName} open onOpenChange={(o) => !o && setDraft(null)} initialTitle={draft.title} initialBody={draft.body} />
      )}
    </>
  );
}
