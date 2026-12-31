import { useEffect, useState } from "react";

import { RepoSourceDialogs } from "@/components/repo/tabs/repo-source-dialogs";
import { deferredDialog } from "@/components/ui/deferred-dialog";
import { useRepoActions, type RepoDialogKind } from "@/lib/repo-actions";
import { useRepoStore } from "@/lib/repo-store";

const PushUpstreamDialog = deferredDialog(() => import("./remote/push-upstream-dialog").then((m) => m.PushUpstreamDialog));
const CreateRemoteRepoDialog = deferredDialog(() => import("./remote/create-remote-repo-dialog").then((m) => m.CreateRemoteRepoDialog));
const EditRemoteDialog = deferredDialog(() => import("./remote/edit-remote-dialog").then((m) => m.EditRemoteDialog));
const UndoConfirmDialog = deferredDialog(() => import("./undo/undo-confirm-dialog").then((m) => m.UndoConfirmDialog));
const CommitCompareDialog = deferredDialog(() => import("./compare/commit-compare-dialog").then((m) => m.CommitCompareDialog));
const RebaseInteractiveEditor = deferredDialog(() => import("./rebase/rebase-interactive-editor").then((m) => m.RebaseInteractiveEditor));
const StashCreateDialog = deferredDialog(() => import("./stash/stash-create-dialog").then((m) => m.StashCreateDialog));
const ActivityDialog = deferredDialog(() => import("@/components/app/activity-dialog").then((m) => m.ActivityDialog));
const WorkspaceCreateDialog = deferredDialog(() => import("./tabs/workspace-dialogs").then((m) => m.WorkspaceCreateDialog));

export function RepoActionDialogs() {
  const dialog = useRepoActions((s) => s.dialog);
  const onClose = useRepoActions((s) => s.closeDialog);
  const [path, setPath] = useState<string | null>(null);
  useEffect(() => {
    if (dialog?.path) setPath(dialog.path);
  }, [dialog]);
  const shownPath = dialog?.path ?? path;
  const branch = useRepoStore((s) => (shownPath ? s.repos[shownPath]?.branch : undefined) ?? "");
  const open = (kind: RepoDialogKind) => dialog?.kind === kind;

  return (
    <>
      {shownPath && (
        <>
          <PushUpstreamDialog open={open("pushUpstream")} onClose={onClose} path={shownPath} branch={branch} />
          <CreateRemoteRepoDialog open={open("createRemote")} onClose={onClose} path={shownPath} />
          <EditRemoteDialog open={open("editRemote")} onClose={onClose} path={shownPath} />
          <UndoConfirmDialog open={open("undo")} onClose={onClose} path={shownPath} />
          <CommitCompareDialog open={open("compare")} onClose={onClose} path={shownPath} />
          {open("rebaseInteractive") && <RebaseInteractiveEditor open onClose={onClose} path={shownPath} />}
          <StashCreateDialog open={open("stash")} onClose={onClose} path={shownPath} />
        </>
      )}
      <ActivityDialog open={open("activity")} onOpenChange={(shown) => !shown && onClose()} />
      <WorkspaceCreateDialog open={open("workspace")} onClose={onClose} />
      <RepoSourceDialogs cloneOpen={open("clone")} initOpen={open("init")} onCloseClone={onClose} onCloseInit={onClose} />
    </>
  );
}
