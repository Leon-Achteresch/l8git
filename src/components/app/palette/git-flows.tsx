import type { ReactNode } from "react";
import type { TFunction } from "i18next";
import { invoke } from "@tauri-apps/api/core";
import { toastGitDone } from "@/lib/git-toast";
import { toast } from "sonner";
import {
  Archive,
  ArchiveRestore,
  ArrowDownToLine,
  ArrowUpToLine,
  CircleSlash,
  CloudDownload,
  FolderGit2,
  GitBranch,
  GitBranchPlus,
  GitCommitHorizontal,
  GitMerge,
  Layers,
  Locate,
  PencilLine,
  Play,
  RotateCcw,
  SkipForward,
  Tag,
  Terminal,
  Trash2,
  Undo2,
} from "lucide-react";

import type { HotkeyActionId } from "@/lib/hotkey-prefs";
import { checkoutCandidates, localNameForRemote, orderBranchesForPick } from "@/lib/command-palette/branches";
import type { PaletteFlow, PaletteOption, PaletteStep } from "@/lib/command-palette/flow";
import { isRemoteCanceled, runRemoteOp } from "@/lib/remote-ops";
import { toastError } from "@/lib/error-toast";
import { commitFullMessage } from "@/lib/reflog-store";
import type { Branch, CherryPickState, Commit, MergeState, RebaseStatus, StashEntry, TagRef } from "@/lib/repo-store";
import { useRepoStore } from "@/lib/repo-store";

export type PaletteGroupId = "repos" | "git" | "views" | "repo" | "prci" | "help";

export type GitFlowEntry = {
  flow: PaletteFlow;
  group: PaletteGroupId;
  icon: ReactNode;
  hint?: string;
  hotkey?: HotkeyActionId;
  keywords: string;
  hidden?: boolean;
  disabled?: boolean;
};

export type GitFlowContext = {
  t: TFunction;
  activePath: string | null;
  branches: Branch[];
  tags: TagRef[];
  commits: Commit[];
  stashes: StashEntry[];
  remotes: string[];
  currentBranch: string;
  headHash: string | null;
  selectedCommit: { hash: string; shortHash: string } | null;
  stagedCount: number;
  statusKnown: boolean;
  mergeState?: MergeState;
  rebaseState?: RebaseStatus;
  cherryPickState?: CherryPickState;
  repoPaths: string[];
  repoLabel: (path: string) => string;
  switchRepo: (path: string) => void;
  focusRef: (tip: string) => void;
  focusCommit: (hash: string) => void;
  openTerminal: (label: string, command: string) => void;
  resume: (flowId: string, args: string[]) => void;
  dialogs: {
    merge: (source: string) => void;
    rebase: (upstream?: string) => void;
    reset: (hash: string) => void;
    newBranch: () => void;
    tag: (hash: string, shortHash: string) => void;
    stash: () => void;
  };
};

const ENGLISH_NAMES: Record<string, string> = {
  "cmd:amend": "Amend Last Commit",
  "cmd:apply-stash": "Apply Stash",
  "cmd:checkout": "Checkout",
  "cmd:cherry-pick": "Cherry Pick Commit",
  "cmd:cherry-pick-abort": "Abort Cherry Pick",
  "cmd:cherry-pick-continue": "Continue Cherry Pick",
  "cmd:cherry-pick-skip": "Skip Cherry Pick Commit",
  "cmd:create-branch": "Create Branch",
  "cmd:create-tag": "Create Tag",
  "cmd:delete-branch": "Delete Branch",
  "cmd:delete-remote-branch": "Delete Remote Branch",
  "cmd:delete-tag": "Delete Tag",
  "cmd:drop-stash": "Drop Stash",
  "cmd:fetch-options": "Fetch",
  "cmd:force-delete-branch": "Delete Branch",
  "cmd:goto-branch": "Navigate to Branch",
  "cmd:goto-commit": "Navigate to Commit",
  "cmd:goto-tag": "Navigate to Tag",
  "cmd:merge-abort": "Abort Merge",
  "cmd:merge-branch": "Merge Branch",
  "cmd:merge-continue": "Continue Merge",
  "cmd:pop-stash": "Pop Stash",
  "cmd:pull-options": "Pull",
  "cmd:push-options": "Push",
  "cmd:rebase-abort": "Abort Rebase",
  "cmd:rebase-branch": "Rebase Branch",
  "cmd:rebase-continue": "Continue Rebase",
  "cmd:rebase-skip": "Skip Rebase Commit",
  "cmd:rename-branch": "Rename Branch",
  "cmd:reset": "Reset to Commit",
  "cmd:revert": "Revert Commit",
  "cmd:run-git": "Run Git Command",
  "cmd:stash": "Stash",
  "cmd:switch-repo": "Switch Repository",
};

const COMMIT_PICK_LIMIT = 500;
const icon = (Icon: typeof GitBranch) => <Icon className="size-3.5" />;

function success(t: TFunction, output?: string, title = t("toolbar.actionSuccess")) {
  toastGitDone(title, output);
}

const finished = (t: TFunction, action: string) => t("remoteProgress.doneToast", { action });

function fail(error: unknown) {
  if (isRemoteCanceled(error)) return;
  toastError(String(error));
}

function remoteFail(t: TFunction) {
  return (error: unknown) => {
    if (isRemoteCanceled(error)) toast.info(t("remoteProgress.canceledToast"));
    else toastError(String(error));
  };
}

function nameProblem(t: TFunction, value: string, taken: (name: string) => boolean, kind: "branch" | "tag"): string | null {
  const name = value.trim();
  if (!name) return t("palette.errorEmptyName");
  if (/\s/.test(name)) return t("palette.errorWhitespace");
  if (taken(name)) return t(kind === "branch" ? "palette.errorBranchExists" : "palette.errorTagExists", { name });
  return null;
}

export function buildGitFlows(ctx: GitFlowContext): GitFlowEntry[] {
  const { t, activePath: path } = ctx;
  const entries: GitFlowEntry[] = [];

  if (ctx.repoPaths.length > 0) {
    entries.push({
      group: "repos",
      icon: icon(FolderGit2),
      hotkey: "paletteSwitchRepo",
      keywords: "switch repository repo open recent wechseln",
      flow: {
        id: "cmd:switch-repo",
        title: t("palette.switchRepo"),
        inlineArgs: true,
        keywords: "switch repo",
        step: args => args.length > 0 ? null : {
          kind: "pick",
          title: t("palette.stepRepo"),
          placeholder: t("palette.placeholderRepo"),
          options: ctx.repoPaths.map(repoPath => ({ id: repoPath, label: ctx.repoLabel(repoPath), detail: repoPath, keywords: repoPath, icon: icon(FolderGit2) })),
        },
        run: ([repoPath]) => ctx.switchRepo(repoPath),
      },
    });
  }

  if (!path) {
    for (const entry of entries) entry.flow.alias = ENGLISH_NAMES[entry.flow.id];
    return entries;
  }

  const localBranches = ctx.branches.filter(branch => !branch.is_remote);
  const remoteBranches = orderBranchesForPick(ctx.branches.filter(branch => branch.is_remote));
  const branchTaken = (name: string) => localBranches.some(branch => branch.name === name);
  const tagTaken = (name: string) => ctx.tags.some(tag => tag.name === name);
  const store = () => useRepoStore.getState();

  const branchOption = (branch: Branch): PaletteOption => ({
    id: branch.name,
    label: branch.name,
    detail: branch.is_current ? t("appSearch.badgeCurrent") : branch.is_remote ? t("appSearch.badgeRemote") : undefined,
    icon: <GitBranch className="size-3.5 text-muted-foreground" />,
  });
  const pickBranch = (title: string, branches: Branch[], create?: (query: string) => PaletteOption | null): PaletteStep => ({
    kind: "pick",
    title,
    placeholder: t("palette.placeholderBranch"),
    empty: t("palette.noBranches"),
    options: branches.map(branchOption),
    create,
  });
  const commitOptions = (): PaletteOption[] => {
    const preferred = ctx.selectedCommit?.hash;
    const list = ctx.commits.slice(0, COMMIT_PICK_LIMIT);
    const ordered = preferred ? [...list.filter(c => c.hash === preferred), ...list.filter(c => c.hash !== preferred)] : list;
    return ordered.map(commit => ({
      id: commit.hash,
      label: commit.subject || commit.short_hash,
      detail: commit.short_hash,
      keywords: `${commit.hash} ${commit.author}`,
      icon: <GitCommitHorizontal className="size-3.5 text-muted-foreground" />,
    }));
  };
  const pickCommit = (title: string): PaletteStep => ({
    kind: "pick",
    title,
    placeholder: t("palette.placeholderCommit"),
    empty: t("palette.noCommits"),
    options: commitOptions(),
  });
  const pickTag = (): PaletteStep => ({
    kind: "pick",
    title: t("palette.stepTag"),
    placeholder: t("palette.placeholderTag"),
    empty: t("palette.noTags"),
    options: [...ctx.tags].reverse().map(tag => ({ id: tag.name, label: tag.name, detail: tag.commit.slice(0, 7), icon: <Tag className="size-3.5 text-muted-foreground" /> })),
  });
  const pickStash = (): PaletteStep => ({
    kind: "pick",
    title: t("palette.stepStash"),
    placeholder: t("palette.placeholderStash"),
    empty: t("palette.noStashes"),
    options: ctx.stashes.map(stash => ({
      id: String(stash.index),
      label: `${stash.refname}: ${stash.subject}`,
      detail: stash.branch,
      keywords: stash.message,
      icon: <Archive className="size-3.5 text-muted-foreground" />,
    })),
  });
  const stashByIndex = (id: string) => ctx.stashes.find(stash => String(stash.index) === id);
  const confirm = (title: string, message: string, confirmLabel: string): PaletteStep => ({ kind: "confirm", title, message, confirmLabel });
  const pickRemote = (): PaletteStep => ({
    kind: "pick",
    title: t("palette.stepRemote"),
    placeholder: t("palette.placeholderRemote"),
    options: ctx.remotes.map(remote => ({ id: remote, label: remote, icon: <CloudDownload className="size-3.5 text-muted-foreground" /> })),
  });
  const option = (id: string, label: string, hint: string, detail: string, danger = false): PaletteOption => ({ id, label, hint, detail, danger });
  const multiRemote = ctx.remotes.length > 1;

  entries.push(
    {
      group: "git",
      icon: icon(GitBranch),
      hint: "git checkout",
      hotkey: "paletteCheckout",
      keywords: "checkout switch branch wechseln auschecken",
      flow: {
        id: "cmd:checkout",
        title: t("palette.checkout"),
        inlineArgs: true,
        keywords: "checkout switch co",
        step: args => args.length > 0 ? null : pickBranch(t("palette.stepSelectOrCreateBranch"), checkoutCandidates(ctx.branches), query => {
          const name = query.trim();
          if (!name || /\s/.test(name) || branchTaken(name)) return null;
          return { id: `create:${name}`, label: t("palette.checkoutCreate", { name }), hint: `git checkout -b ${name}`, icon: <GitBranchPlus className="size-3.5" /> };
        }),
        run: ([name]) => {
          const created = name.startsWith("create:") ? name.slice("create:".length) : null;
          const remote = ctx.branches.find(branch => branch.name === name && branch.is_remote);
          const pending = created
            ? store().checkoutBranch(path, created, { create: true })
            : remote
              ? store().checkoutBranch(path, localNameForRemote(remote.name), { fromRemote: remote.name })
              : store().checkoutBranch(path, name);
          void pending.then(() => success(t)).catch(fail);
        },
      },
    },
    {
      group: "git",
      icon: icon(GitBranchPlus),
      hint: "git checkout -b",
      hotkey: "paletteCreateBranch",
      keywords: "create new branch neuer zweig anlegen",
      flow: {
        id: "cmd:create-branch",
        title: t("palette.createBranch"),
        altLabel: t("palette.altMoreOptions"),
        step: args => args.length > 0 ? null : {
          kind: "input",
          title: t("palette.stepNewBranchName"),
          placeholder: t("palette.placeholderBranchName"),
          submitLabel: name => t("palette.createBranchSubmit", { name: name.trim(), base: ctx.selectedCommit?.shortHash ?? ctx.currentBranch }),
          validate: value => nameProblem(t, value, branchTaken, "branch"),
        },
        run: ([name], alt) => {
          if (alt) {
            ctx.dialogs.newBranch();
            return;
          }
          void store().createBranch(path, name.trim(), ctx.selectedCommit?.hash, true).then(() => success(t)).catch(fail);
        },
      },
    },
    {
      group: "git",
      icon: icon(PencilLine),
      hint: "git branch -m",
      keywords: "rename branch umbenennen",
      flow: {
        id: "cmd:rename-branch",
        title: t("palette.renameBranch"),
        inlineArgs: true,
        keywords: "rename",
        step: args => {
          if (args.length === 0) return pickBranch(t("palette.stepBranch"), orderBranchesForPick(localBranches).sort((a, b) => Number(b.is_current) - Number(a.is_current)));
          if (args.length === 1) {
            return {
              kind: "input",
              title: t("palette.stepNewBranchName"),
              placeholder: t("palette.placeholderBranchName"),
              initial: args[0],
              submitLabel: name => t("palette.renameBranchSubmit", { from: args[0], to: name.trim() }),
              validate: value => value.trim() === args[0] ? t("palette.errorSameName") : nameProblem(t, value, branchTaken, "branch"),
            };
          }
          return null;
        },
        run: ([from, to]) => {
          void invoke("rename_branch", { path, oldName: from, newName: to.trim() })
            .then(() => store().reload(path, true))
            .then(() => success(t))
            .catch(fail);
        },
      },
    },
    {
      group: "git",
      icon: icon(Trash2),
      hint: "git branch -d",
      keywords: "delete remove branch loeschen löschen entfernen",
      flow: {
        id: "cmd:delete-branch",
        title: t("palette.deleteBranch"),
        inlineArgs: true,
        keywords: "delete remove",
        step: args => {
          if (args.length === 0) return pickBranch(t("palette.stepBranch"), orderBranchesForPick(localBranches.filter(branch => !branch.is_current)));
          if (args.length === 1) return confirm(t("palette.stepConfirmDelete"), t("palette.deleteBranchConfirm", { name: args[0] }), t("palette.deleteAction", { name: args[0] }));
          return null;
        },
        run: ([name]) => {
          void store().deleteBranch(path, name, false).then(() => success(t)).catch(error => {
            if (/not fully merged/i.test(String(error))) ctx.resume("cmd:force-delete-branch", [name]);
            else fail(error);
          });
        },
      },
    },
    {
      group: "git",
      icon: icon(Trash2),
      hidden: true,
      keywords: "",
      flow: {
        id: "cmd:force-delete-branch",
        title: t("palette.deleteBranch"),
        step: args => args.length === 1
          ? confirm(t("palette.stepConfirmForceDelete"), t("palette.forceDeleteConfirm", { name: args[0] }), t("palette.forceDeleteAction", { name: args[0] }))
          : null,
        run: ([name]) => {
          void store().deleteBranch(path, name, true).then(() => success(t)).catch(fail);
        },
      },
    },
  );

  if (remoteBranches.length > 0) {
    entries.push({
      group: "git",
      icon: icon(Trash2),
      hint: "git push --delete",
      keywords: "delete remote branch loeschen löschen origin",
      flow: {
        id: "cmd:delete-remote-branch",
        title: t("palette.deleteRemoteBranch"),
        step: args => {
          if (args.length === 0) return pickBranch(t("palette.stepBranch"), remoteBranches);
          if (args.length === 1) return confirm(t("palette.stepConfirmDelete"), t("palette.deleteRemoteBranchConfirm", { name: args[0] }), t("palette.deleteAction", { name: args[0] }));
          return null;
        },
        run: ([name]) => {
          void store().deleteRemoteBranch(path, name).then(out => success(t, out, t("remoteDelete.toastSuccessFallback"))).catch(remoteFail(t));
        },
      },
    });
  }

  const mergeCandidates = orderBranchesForPick(ctx.branches.filter(branch => !branch.is_current));
  entries.push(
    {
      group: "git",
      icon: icon(GitMerge),
      hint: "git merge",
      keywords: "merge branch zusammenfuehren zusammenführen",
      flow: {
        id: "cmd:merge-branch",
        title: t("palette.mergeBranch"),
        altLabel: t("palette.altMergeOptions"),
        inlineArgs: true,
        keywords: "merge zusammenführen",
        step: args => args.length > 0 ? null : pickBranch(t("palette.stepMergeSource", { target: ctx.currentBranch }), mergeCandidates),
        run: ([name], alt) => {
          if (alt) {
            ctx.dialogs.merge(name);
            return;
          }
          void store().mergeBranch(path, name).then(out => success(t, out, t("merge.toastSuccess"))).catch(fail);
        },
      },
    },
    {
      group: "git",
      icon: icon(Layers),
      hint: "git rebase",
      keywords: "rebase onto branch umbasieren",
      flow: {
        id: "cmd:rebase-branch",
        title: t("palette.rebaseBranch"),
        altLabel: t("palette.altRebaseOptions"),
        inlineArgs: true,
        keywords: "rebase",
        step: args => args.length > 0 ? null : pickBranch(t("palette.stepRebaseOnto", { branch: ctx.currentBranch }), mergeCandidates),
        run: ([name], alt) => {
          if (alt) {
            ctx.dialogs.rebase(name);
            return;
          }
          void store().rebaseStart(path, name).then(result => {
            if (result.status === "completed") success(t, result.message, finished(t, "Rebase"));
            else toast.warning(result.message || t("palette.rebaseStopped"));
          }).catch(fail);
        },
      },
    },
  );

  const pushMode = (mode: string) => mode === "lease" || mode === "force";
  entries.push(
    {
      group: "git",
      icon: icon(ArrowUpToLine),
      hint: "git push …",
      keywords: "push options force upstream tags hochladen",
      flow: {
        id: "cmd:push-options",
        title: t("palette.pushOptions"),
        step: args => {
          if (args.length === 0) {
            return {
              kind: "pick",
              title: t("palette.stepPush", { branch: ctx.currentBranch }),
              placeholder: t("palette.placeholderOption"),
              options: [
                option("default", t("palette.pushDefault"), "git push", t("palette.pushDefaultDesc")),
                option("upstream", t("palette.pushUpstream"), "git push --set-upstream", t("palette.pushUpstreamDesc")),
                option("follow-tags", t("palette.pushTags"), "git push --follow-tags", t("palette.pushTagsDesc")),
                option("lease", t("palette.pushLease"), "git push --force-with-lease", t("palette.pushLeaseDesc"), true),
                option("force", t("palette.pushForce"), "git push --force", t("palette.pushForceDesc"), true),
              ],
            };
          }
          let next = 1;
          if (multiRemote) {
            if (args.length === next) return pickRemote();
            next++;
          }
          if (pushMode(args[0]) && args.length === next) {
            return confirm(t("palette.stepConfirmForcePush"), t("palette.forcePushConfirm", { branch: ctx.currentBranch }), t("palette.forcePushAction"));
          }
          return null;
        },
        run: args => {
          const mode = args[0];
          const remote = multiRemote && ctx.remotes.includes(args[1]) ? args[1] : null;
          void runRemoteOp("push", path, opId => invoke<string>("git_push", {
            path,
            setUpstream: mode === "upstream",
            remote,
            forceMode: pushMode(mode) ? mode : null,
            tagsMode: mode === "follow-tags" ? "follow" : null,
            atomic: false,
            noVerify: false,
            dryRun: false,
            opId,
          })).then(() => success(t)).catch(remoteFail(t));
        },
      },
    },
    {
      group: "git",
      icon: icon(ArrowDownToLine),
      hint: "git pull …",
      keywords: "pull options rebase ff-only autostash holen",
      flow: {
        id: "cmd:pull-options",
        title: t("palette.pullOptions"),
        step: args => {
          if (args.length === 0) {
            return {
              kind: "pick",
              title: t("palette.stepPull", { branch: ctx.currentBranch }),
              placeholder: t("palette.placeholderOption"),
              options: [
                option("merge", t("palette.pullMerge"), "git pull --no-rebase", t("palette.pullMergeDesc")),
                option("rebase", t("palette.pullRebase"), "git pull --rebase", t("palette.pullRebaseDesc")),
                option("ff-only", t("palette.pullFfOnly"), "git pull --ff-only", t("palette.pullFfOnlyDesc")),
                option("autostash", t("palette.pullAutostash"), "git pull --autostash", t("palette.pullAutostashDesc")),
              ],
            };
          }
          if (multiRemote && args.length === 1) return pickRemote();
          return null;
        },
        run: ([strategy, remote]) => {
          void runRemoteOp("pull", path, opId => invoke<string>("git_pull", { path, strategy, remote: remote && ctx.remotes.includes(remote) ? remote : null, opId }))
            .then(() => success(t)).catch(remoteFail(t));
        },
      },
    },
    {
      group: "git",
      icon: icon(CloudDownload),
      hint: "git fetch …",
      keywords: "fetch options prune all remotes abrufen",
      flow: {
        id: "cmd:fetch-options",
        title: t("palette.fetchOptions"),
        step: args => args.length > 0 ? null : {
          kind: "pick",
          title: t("palette.stepFetch"),
          placeholder: t("palette.placeholderOption"),
          options: [
            option("prune", t("palette.fetchPrune"), "git fetch --prune", t("palette.fetchPruneDesc")),
            option("all", t("palette.fetchAll"), "git fetch --all --prune", t("palette.fetchAllDesc")),
          ],
        },
        run: ([mode]) => {
          void runRemoteOp("fetch", path, opId => invoke<string>("git_fetch", {
            path,
            pruneBranches: true,
            pruneTags: false,
            allRemotes: mode === "all",
            remote: null,
            opId,
          })).then(() => success(t)).catch(remoteFail(t));
        },
      },
    },
    {
      group: "git",
      icon: icon(Archive),
      hint: "git stash push",
      keywords: "stash save wegpacken sichern",
      flow: {
        id: "cmd:stash",
        title: t("palette.stash"),
        altLabel: t("palette.altMoreOptions"),
        step: args => args.length > 0 ? null : {
          kind: "input",
          title: t("palette.stepStashMessage"),
          placeholder: t("palette.placeholderStashMessage"),
          allowEmpty: true,
          submitLabel: message => message.trim() ? t("palette.stashSubmitMessage", { message: message.trim() }) : t("palette.stashSubmit"),
        },
        run: ([message], alt) => {
          if (alt) {
            ctx.dialogs.stash();
            return;
          }
          void store().stashPush(path, message.trim() || undefined).then(out => success(t, out, t("stash.toastCreatedFallback"))).catch(fail);
        },
      },
    },
  );

  if (ctx.stashes.length > 0) {
    const stashFlow = (id: string, title: string, hint: string, Icon: typeof Archive, keywords: string, action: "pop" | "apply" | "drop"): GitFlowEntry => ({
      group: "git",
      icon: icon(Icon),
      hint,
      keywords,
      flow: {
        id,
        title,
        inlineArgs: true,
        keywords: action,
        step: args => {
          if (args.length === 0) return pickStash();
          const stash = stashByIndex(args[0]);
          if (action === "drop" && args.length === 1 && stash) {
            return confirm(t("palette.stepConfirmStashDrop"), t("palette.dropStashConfirm", { name: stash.refname }), t("palette.dropStashAction", { name: stash.refname }));
          }
          return null;
        },
        run: ([index]) => {
          const stash = stashByIndex(index);
          if (!stash) return;
          const [pending, title] = action === "pop"
            ? [store().stashPop(path, stash.index, stash.hash), t("stash.toastPopFallback")]
            : action === "apply"
              ? [store().stashApply(path, stash.index, stash.hash), t("stash.toastApplyFallback")]
              : [store().stashDrop(path, stash.index, stash.hash).then(() => ""), undefined];
          void pending.then(out => success(t, out, title)).catch(fail);
        },
      },
    });
    entries.push(
      stashFlow("cmd:pop-stash", t("palette.popStash"), "git stash pop", ArchiveRestore, "stash pop zurueckholen zurückholen", "pop"),
      stashFlow("cmd:apply-stash", t("palette.applyStash"), "git stash apply", ArchiveRestore, "stash apply anwenden", "apply"),
      stashFlow("cmd:drop-stash", t("palette.dropStash"), "git stash drop", Trash2, "stash drop delete verwerfen loeschen löschen", "drop"),
    );
  }

  const tagTarget = ctx.selectedCommit ?? (ctx.headHash ? { hash: ctx.headHash, shortHash: ctx.headHash.slice(0, 7) } : { hash: "HEAD", shortHash: "HEAD" });
  if (ctx.commits.length > 0) {
    entries.push({
      group: "git",
      icon: icon(Tag),
      hint: "git tag",
      keywords: "create tag version release markieren",
      flow: {
        id: "cmd:create-tag",
        title: t("palette.createTag"),
        altLabel: t("palette.altMoreOptions"),
        step: args => args.length > 0 ? null : {
          kind: "input",
          title: t("palette.stepTagName"),
          placeholder: t("palette.placeholderTagName"),
          submitLabel: name => t("palette.createTagSubmit", { name: name.trim(), target: tagTarget.shortHash }),
          validate: value => nameProblem(t, value, tagTaken, "tag"),
        },
        run: ([name], alt) => {
          if (alt) {
            ctx.dialogs.tag(tagTarget.hash, tagTarget.shortHash);
            return;
          }
          void store().tagCommit(path, name.trim(), tagTarget.hash).then(() => success(t)).catch(fail);
        },
      },
    });
  }
  if (ctx.tags.length > 0) {
    entries.push({
      group: "git",
      icon: icon(Trash2),
      hint: "git tag -d",
      keywords: "delete tag loeschen löschen",
      flow: {
        id: "cmd:delete-tag",
        title: t("palette.deleteTag"),
        inlineArgs: true,
        keywords: "delete",
        step: args => {
          if (args.length === 0) return pickTag();
          if (args.length === 1) return confirm(t("palette.stepConfirmDelete"), t("palette.deleteTagConfirm", { name: args[0] }), t("palette.deleteAction", { name: args[0] }));
          return null;
        },
        run: ([name]) => {
          void store().deleteTag(path, name).then(() => success(t)).catch(fail);
        },
      },
    });
  }

  if (ctx.commits.length > 0) {
    entries.push(
      {
        group: "git",
        icon: icon(GitBranchPlus),
        hint: "git cherry-pick",
        keywords: "cherry pick commit uebernehmen übernehmen",
        flow: {
          id: "cmd:cherry-pick",
          title: t("palette.cherryPick"),
          step: args => args.length > 0 ? null : pickCommit(t("palette.stepCommit")),
          run: ([hash]) => {
            const commit = ctx.commits.find(entry => entry.hash === hash);
            const opts = (commit?.parents.length ?? 0) > 1 ? { mainline: 1 } : undefined;
            void store().cherryPick(path, [hash], opts).then(out => success(t, out, finished(t, "Cherry-Pick"))).catch(fail);
          },
        },
      },
      {
        group: "git",
        icon: icon(RotateCcw),
        hint: "git revert",
        keywords: "revert commit rueckgaengig rückgängig",
        flow: {
          id: "cmd:revert",
          title: t("palette.revert"),
          step: args => args.length > 0 ? null : pickCommit(t("palette.stepCommit")),
          run: ([hash]) => {
            const commit = ctx.commits.find(entry => entry.hash === hash);
            void store().revertCommit(path, hash, (commit?.parents.length ?? 0) > 1).then(out => success(t, out, t("commitRow.revertToast"))).catch(fail);
          },
        },
      },
      {
        group: "git",
        icon: icon(Undo2),
        hint: "git reset",
        keywords: "reset soft mixed hard commit zuruecksetzen zurücksetzen",
        flow: {
          id: "cmd:reset",
          title: t("palette.reset"),
          altLabel: t("palette.altResetDialog"),
          step: args => {
            if (args.length === 0) return pickCommit(t("palette.stepResetTarget", { branch: ctx.currentBranch }));
            if (args.length === 1) {
              return {
                kind: "pick",
                title: t("palette.stepResetMode"),
                placeholder: t("palette.placeholderOption"),
                options: [
                  option("mixed", t("palette.resetMixed"), "git reset --mixed", t("palette.resetMixedDesc")),
                  option("soft", t("palette.resetSoft"), "git reset --soft", t("palette.resetSoftDesc")),
                  option("hard", t("palette.resetHard"), "git reset --hard", t("palette.resetHardDesc"), true),
                ],
              };
            }
            if (args.length === 2 && args[1] === "hard") {
              const short = args[0].slice(0, 7);
              return confirm(t("palette.stepConfirmHardReset"), t("palette.hardResetConfirm", { hash: short }), t("palette.hardResetAction", { hash: short }));
            }
            return null;
          },
          run: ([hash, mode], alt) => {
            if (alt || !mode) {
              ctx.dialogs.reset(hash);
              return;
            }
            void store().gitReset(path, hash, mode as "soft" | "mixed" | "hard", ctx.headHash ?? undefined).then(out => success(t, out, finished(t, "Reset"))).catch(fail);
          },
        },
      },
    );
  }

  if (ctx.headHash) {
    const head = ctx.headHash;
    entries.push({
      group: "git",
      icon: icon(GitCommitHorizontal),
      hint: "git commit --amend --no-edit",
      keywords: "amend last commit nachtraeglich nachträglich ergaenzen ergänzen",
      disabled: ctx.statusKnown && ctx.stagedCount === 0,
      flow: {
        id: "cmd:amend",
        title: t("palette.amend"),
        step: () => null,
        run: () => {
          void commitFullMessage(path, head)
            .then(message => store().amendCommit(path, message, head))
            .then(() => success(t))
            .catch(fail);
        },
      },
    });
  }

  const operation = (
    id: string,
    title: string,
    hint: string,
    Icon: typeof Play,
    run: () => Promise<unknown>,
    confirmMessage?: string,
    disabled?: boolean,
  ): GitFlowEntry => ({
    group: "git",
    icon: icon(Icon),
    hint,
    keywords: `${hint} ${title}`,
    disabled,
    flow: {
      id,
      title,
      step: args => confirmMessage && args.length === 0 ? confirm(t("palette.stepConfirm"), confirmMessage, title) : null,
      run: () => {
        void run().then(result => {
          const message = typeof result === "string" ? result : (result as { message?: string } | undefined)?.message;
          success(t, message);
        }).catch(fail);
      },
    },
  });

  if (ctx.mergeState?.in_progress) {
    entries.push(
      operation("cmd:merge-continue", t("palette.mergeContinue"), "git commit", Play, () => store().mergeCommit(path), undefined, ctx.mergeState.conflicted_paths.length > 0),
      operation("cmd:merge-abort", t("palette.mergeAbort"), "git merge --abort", CircleSlash, () => store().mergeAbort(path), t("palette.mergeAbortConfirm")),
    );
  }
  if (ctx.rebaseState?.in_progress) {
    entries.push(
      operation("cmd:rebase-continue", t("palette.rebaseContinue"), "git rebase --continue", Play, () => store().rebaseContinue(path), undefined, ctx.rebaseState.conflicted_paths.length > 0),
      operation("cmd:rebase-skip", t("palette.rebaseSkip"), "git rebase --skip", SkipForward, () => store().rebaseSkip(path)),
      operation("cmd:rebase-abort", t("palette.rebaseAbort"), "git rebase --abort", CircleSlash, () => store().rebaseAbort(path), t("palette.rebaseAbortConfirm")),
    );
  }
  if (ctx.cherryPickState?.in_progress) {
    entries.push(
      operation("cmd:cherry-pick-continue", t("palette.cherryPickContinue"), "git cherry-pick --continue", Play, () => store().cherryPickContinue(path), undefined, ctx.cherryPickState.conflicted_paths.length > 0),
      operation("cmd:cherry-pick-skip", t("palette.cherryPickSkip"), "git cherry-pick --skip", SkipForward, () => store().cherryPickSkip(path)),
      operation("cmd:cherry-pick-abort", t("palette.cherryPickAbort"), "git cherry-pick --abort", CircleSlash, () => store().cherryPickAbort(path), t("palette.cherryPickAbortConfirm")),
    );
  }

  entries.push(
    {
      group: "views",
      icon: icon(Locate),
      keywords: "navigate goto jump branch springen",
      flow: {
        id: "cmd:goto-branch",
        title: t("palette.gotoBranch"),
        inlineArgs: true,
        keywords: "goto navigate jump",
        step: args => args.length > 0 ? null : pickBranch(t("palette.stepBranch"), orderBranchesForPick(ctx.branches)),
        run: ([name]) => {
          const branch = ctx.branches.find(entry => entry.name === name);
          if (branch) ctx.focusRef(branch.tip);
        },
      },
    },
    {
      group: "views",
      icon: icon(Locate),
      keywords: "navigate goto jump commit hash springen",
      flow: {
        id: "cmd:goto-commit",
        title: t("palette.gotoCommit"),
        step: args => args.length > 0 ? null : pickCommit(t("palette.stepCommit")),
        run: ([hash]) => ctx.focusCommit(hash),
      },
    },
  );
  if (ctx.tags.length > 0) {
    entries.push({
      group: "views",
      icon: icon(Locate),
      keywords: "navigate goto jump tag springen",
      flow: {
        id: "cmd:goto-tag",
        title: t("palette.gotoTag"),
        inlineArgs: true,
        keywords: "goto navigate jump",
        step: args => args.length > 0 ? null : pickTag(),
        run: ([name]) => {
          const tag = ctx.tags.find(entry => entry.name === name);
          if (tag) ctx.focusRef(tag.commit);
        },
      },
    });
  }

  entries.push({
    group: "repo",
    icon: icon(Terminal),
    hint: "git …",
    keywords: "run git command custom terminal befehl ausfuehren ausführen",
    flow: {
      id: "cmd:run-git",
      title: t("palette.runGit"),
      step: args => args.length > 0 ? null : {
        kind: "input",
        title: t("palette.stepGitCommand"),
        placeholder: t("palette.placeholderGitCommand"),
        submitLabel: value => t("palette.runGitSubmit", { command: `git ${stripGit(value)}` }),
        validate: value => stripGit(value) ? null : t("palette.errorEmptyCommand"),
      },
      run: ([value]) => {
        const command = `git ${stripGit(value)}`;
        ctx.openTerminal(command, command);
      },
    },
  });

  for (const entry of entries) entry.flow.alias = ENGLISH_NAMES[entry.flow.id];
  return entries;
}

export function stripGit(value: string): string {
  return value.trim().replace(/^git(\s+|$)/, "").trim();
}
