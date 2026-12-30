import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { toastError } from "@/lib/error-toast";
import { permanentCodeLink } from "@/lib/github-expansion/api";
import { isTarget, useGithubTarget } from "@/lib/github-ui/target";
import { invoke } from "@tauri-apps/api/core";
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

const isPinned = (sha: string) => /^[0-9a-f]{40,64}$/i.test(sha);

export function IssueFromDiffItem({ path, sha, onSelect }: { path: string; sha: string; onSelect: () => void }) {
  const { t } = useTranslation();
  const target = useGithubTarget(path);
  if (!isTarget(target) || !isPinned(sha)) return null;
  return <DropdownMenuItem inset onSelect={onSelect}>{t("issueDiff.create")}</DropdownMenuItem>;
}

/** 29: create a GitHub issue from selected lines of a pinned revision. */
export function IssueFromDiffDialog({ path, file, sha, onClose }: { path: string; file: string; sha: string; onClose: () => void }) {
  const { t } = useTranslation();
  const target = useGithubTarget(path);
  const [range, setRange] = useState("");
  const [draft, setDraft] = useState<{ title: string; body: string } | null>(null);
  if (!isTarget(target) || !isPinned(sha)) return null;
  const parsed = parseLineRange(range);
  async function prepare() {
    if (!isTarget(target) || !parsed?.[0]) return;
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
  if (draft) {
    return <IssueCreateDialog account={target.account} fullName={target.fullName} open onOpenChange={(o) => !o && onClose()} initialTitle={draft.title} initialBody={draft.body} />;
  }
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>{t("issueDiff.create")}</DialogTitle>
          <DialogDescription className="break-all font-mono text-xs">{sha.slice(0, 12)} · {file}</DialogDescription>
        </DialogHeader>
        <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); void prepare(); }}>
          <label className="block text-xs text-muted-foreground">
            {t("issueDiff.lines")}
            <Input autoFocus value={range} onChange={(e) => setRange(e.target.value)} placeholder="L10-L24" className="mt-1 font-mono text-xs text-foreground" />
          </label>
          <Button type="submit" size="sm" className="w-full" disabled={!parsed?.[0]}>{t("issueDiff.compose")}</Button>
        </form>
      </DialogContent>
    </Dialog>
  );
}
