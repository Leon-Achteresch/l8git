import { BranchMultiSelect } from '@/components/repo/commit/branch-multi-select';
import {
  defaultPushRemote,
  openRepoInIde,
  openRepoInTerminal,
  revealRepoFolder,
  runRemoteAction,
  useRepoActions,
  type GitRemote,
} from '@/lib/repo-actions';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { PopIn } from '@/components/motion/pop-in';
import { useRepoToolsStore, type RepoTool, type ToolAction } from '@/lib/repo-tools-store';
import { useTerminalStore } from '@/lib/terminal-store';
import { Input } from '@/components/ui/input';
import {
  COMMIT_SEARCH_DEBOUNCE_MS,
  COMMIT_SEARCH_MIN_CHARS,
  useRepoStore,
  type Branch,
} from '@/lib/repo-store';
import { useUiStore } from '@/lib/ui-store';
import { cn } from '@/lib/utils';
import {
  useWorkspacePrefs,
  type PullStrategy,
  type PushForceMode,
  type PushTagsMode,
} from '@/lib/workspace-prefs';
import { invoke } from '@tauri-apps/api/core';
import {
  ArrowDownToLine,
  ArrowUpToLine,
  ChevronDown,
  ChevronUp,
  CloudDownload,
  Code2,
  FileClock,
  FolderOpen,
  History,
  Link,
  Loader2,
  Play,
  ScanSearch,
  Search,
  SquareTerminal,
  Undo2,
  Wrench,
  X,
  Telescope,
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ToolbarButton } from './toolbar-button';
import { ToolbarGroup } from './toolbar-group';
import { SpinIcon } from "@/components/motion/kit";

const SPINNER_DELAY_MS = 200;
const EMPTY_BRANCH_FILTER: ReadonlySet<string> = new Set();
const EMPTY_BRANCHES: readonly Branch[] = [];
const EMPTY_TOOLS: readonly RepoTool[] = [];

export function RepoRemoteToolbar({ path }: { path: string }) {
  const { t } = useTranslation();
  const reloadStatus = useRepoStore(s => s.reloadStatus);
  const pullCount = useRepoStore(s => s.upstreamSync[path]?.behind ?? 0);
  const pushCount = useRepoStore(s => s.upstreamSync[path]?.ahead ?? 0);
  const lackUpstream = useRepoStore(s => s.hasUpstream[path] === false);
  const branches = useRepoStore(s => s.repos[path]?.branches ?? EMPTY_BRANCHES);
  const searchCommits = useRepoStore(s => s.searchCommits);
  const clearCommitSearch = useRepoStore(s => s.clearCommitSearch);
  const searchSlice = useRepoStore(s => s.commitSearchByPath[path]);
  const activePath = useRepoStore(s => s.activePath);
  const sidebarTab = useUiStore(s => s.sidebarTab);
  const requestCommitSearchMatchStep = useUiStore(
    s => s.requestCommitSearchMatchStep
  );
  const branchFilter =
    useUiStore(s => s.branchFilterByPath[path]) ?? EMPTY_BRANCH_FILTER;
  const setBranchFilter = useUiStore(s => s.setBranchFilter);
  const bisectActive = useRepoStore(s => !!s.bisect[path]?.active);
  const bisectDone = useRepoStore(s => !!s.bisect[path]?.done);
  const bisectSteps = useRepoStore(s => s.bisect[path]?.steps_remaining ?? null);
  const bisectVisible = useUiStore(s => s.bisectVisible);
  const setBisectVisible = useUiStore(s => s.setBisectVisible);
  const openBlameEditor = useUiStore(s => s.openBlameEditor);
  const openReflogView = useUiStore(s => s.openReflogView);
  const openTimeTravel = useUiStore(s => s.openTimeTravel);
  const ideLaunchCommand = useWorkspacePrefs(s => s.ideLaunchCommand);
  const terminalButtonMode = useWorkspacePrefs(s => s.terminalButtonMode);
  const setTerminalButtonMode = useWorkspacePrefs(s => s.setTerminalButtonMode);
  const terminalVisible = useTerminalStore(s => !!s.visibleByPath[path]);
  const toggleTerminal = useTerminalStore(s => s.toggleVisible);
  const openTerminalTab = useTerminalStore(s => s.openTab);
  const tools = useRepoToolsStore(s => (s.toolsByPath[path]?.length ? s.toolsByPath[path] : EMPTY_TOOLS));
  const loadTools = useRepoToolsStore(s => s.loadTools);
  const [pendingTool, setPendingTool] = useState<{
    label: string;
    run: string;
  } | null>(null);
  const fetchPruneBranches = useWorkspacePrefs(s => s.fetchPruneBranches);
  const setFetchPruneBranches = useWorkspacePrefs(s => s.setFetchPruneBranches);
  const fetchPruneTags = useWorkspacePrefs(s => s.fetchPruneTags);
  const setFetchPruneTags = useWorkspacePrefs(s => s.setFetchPruneTags);
  const pushForceMode = useWorkspacePrefs(s => s.pushForceMode);
  const setPushForceMode = useWorkspacePrefs(s => s.setPushForceMode);
  const pushTagsMode = useWorkspacePrefs(s => s.pushTagsMode);
  const setPushTagsMode = useWorkspacePrefs(s => s.setPushTagsMode);
  const pushAtomic = useWorkspacePrefs(s => s.pushAtomic);
  const setPushAtomic = useWorkspacePrefs(s => s.setPushAtomic);
  const pushNoVerify = useWorkspacePrefs(s => s.pushNoVerify);
  const setPushNoVerify = useWorkspacePrefs(s => s.setPushNoVerify);
  const pushDryRun = useWorkspacePrefs(s => s.pushDryRun);
  const setPushDryRun = useWorkspacePrefs(s => s.setPushDryRun);
  const pullStrategy = useWorkspacePrefs(s => s.pullStrategy);
  const setPullStrategy = useWorkspacePrefs(s => s.setPullStrategy);
  const busy = useRepoActions(s => s.busy[path]);
  const chosenRemote = useRepoActions(s => s.pushRemote[path]);
  const setPushRemote = useRepoActions(s => s.setPushRemote);
  const openDialog = useRepoActions(s => s.openDialog);
  const [showSpinner, setShowSpinner] = useState(false);
  const [draftQuery, setDraftQuery] = useState('');
  const [remotes, setRemotes] = useState<GitRemote[]>([]);
  const [defaultRemote, setDefaultRemote] = useState<string | null>(null);
  const pushRemote = remotes.some(r => r.name === chosenRemote) ? chosenRemote : defaultRemote;

  useEffect(() => {
    setDraftQuery('');
    clearCommitSearch(path);
  }, [path, clearCommitSearch]);

  useEffect(() => {
    let alive = true;
    setRemotes(current => (current.length ? [] : current));
    setDefaultRemote(null);
    void (async () => {
      try {
        const list = await invoke<GitRemote[]>('list_git_remotes', { path });
        const preferred = list.length > 1 ? await defaultPushRemote(path, list) : (list[0]?.name ?? null);
        if (!alive) return;
        setRemotes(list);
        setDefaultRemote(preferred);
      } catch {
        if (alive) {
          setRemotes([]);
          setDefaultRemote(null);
        }
      }
    })();
    return () => {
      alive = false;
    };
  }, [path, lackUpstream]);

  useEffect(() => {
    const q = draftQuery.trim();
    if (q.length > 0 && q.length < COMMIT_SEARCH_MIN_CHARS) {
      clearCommitSearch(path);
      return;
    }
    const timer = window.setTimeout(() => {
      void searchCommits(path, q);
    }, COMMIT_SEARCH_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [draftQuery, path, searchCommits, clearCommitSearch]);

  useEffect(() => {
    if (!busy) return;
    const id = window.setTimeout(() => setShowSpinner(true), SPINNER_DELAY_MS);
    return () => {
      window.clearTimeout(id);
      setShowSpinner(false);
    };
  }, [busy]);

  useEffect(() => {
    void reloadStatus(path);
  }, [path, reloadStatus]);

  const remoteDisabled = !!busy;
  const ideConfigured = ideLaunchCommand.trim().length > 0;

  const fetchMenu = useMemo(
    () => (
      <>
        <DropdownMenuLabel>{t("toolbar.fetchPruneSection")}</DropdownMenuLabel>
        <DropdownMenuCheckboxItem
          checked={fetchPruneBranches}
          onCheckedChange={(v) => setFetchPruneBranches(!!v)}
          onSelect={(e) => e.preventDefault()}
        >
          {t("toolbar.fetchPruneBranches")}
        </DropdownMenuCheckboxItem>
        <DropdownMenuCheckboxItem
          checked={fetchPruneTags}
          onCheckedChange={(v) => setFetchPruneTags(!!v)}
          onSelect={(e) => e.preventDefault()}
        >
          {t("toolbar.fetchPruneTags")}
        </DropdownMenuCheckboxItem>
      </>
    ),
    [fetchPruneBranches, fetchPruneTags, setFetchPruneBranches, setFetchPruneTags, t],
  );

  const pullMenu = useMemo(
    () => (
      <>
        <DropdownMenuLabel>{t("toolbar.pullStrategySection")}</DropdownMenuLabel>
        <DropdownMenuRadioGroup
          value={pullStrategy}
          onValueChange={(v) => setPullStrategy(v as PullStrategy)}
        >
          <DropdownMenuRadioItem value="merge" onSelect={(e) => e.preventDefault()}>
            {t("toolbar.pullStrategyMerge")}
          </DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="rebase" onSelect={(e) => e.preventDefault()}>
            {t("toolbar.pullStrategyRebase")}
          </DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="ff-only" onSelect={(e) => e.preventDefault()}>
            {t("toolbar.pullStrategyFfOnly")}
          </DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="autostash" onSelect={(e) => e.preventDefault()}>
            {t("toolbar.pullStrategyAutostash")}
          </DropdownMenuRadioItem>
        </DropdownMenuRadioGroup>
      </>
    ),
    [pullStrategy, setPullStrategy, t],
  );

  const pushMenu = useMemo(
    () => (
      <>
        {remotes.length > 1 && (
          <>
            <DropdownMenuLabel>{t("pushRemote.menuLabel")}</DropdownMenuLabel>
            <DropdownMenuRadioGroup
              value={pushRemote ?? ''}
              onValueChange={(v) => setPushRemote(path, v)}
            >
              {remotes.map((r) => (
                <DropdownMenuRadioItem
                  key={r.name}
                  value={r.name}
                  onSelect={(e) => e.preventDefault()}
                >
                  {r.name}
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
            <DropdownMenuSeparator />
          </>
        )}
        <DropdownMenuLabel>{t("toolbar.pushForceSection")}</DropdownMenuLabel>
        <DropdownMenuRadioGroup value={pushForceMode} onValueChange={(v) => setPushForceMode(v as PushForceMode)}>
          <DropdownMenuRadioItem value="none" onSelect={(e) => e.preventDefault()}>
            {t("toolbar.noForcePush")}
          </DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="lease" onSelect={(e) => e.preventDefault()}>
            {t("toolbar.forceLeaseOption")}
          </DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="force" onSelect={(e) => e.preventDefault()}>
            {t("toolbar.forceHardOption")}
          </DropdownMenuRadioItem>
        </DropdownMenuRadioGroup>
        <DropdownMenuSeparator />
        <DropdownMenuLabel>{t("toolbar.pushTagsSection")}</DropdownMenuLabel>
        <DropdownMenuRadioGroup value={pushTagsMode} onValueChange={(v) => setPushTagsMode(v as PushTagsMode)}>
          <DropdownMenuRadioItem value="none" onSelect={(e) => e.preventDefault()}>
            {t("toolbar.noTagsPush")}
          </DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="follow" onSelect={(e) => e.preventDefault()}>
            {t("toolbar.pushTagsReachable")}
          </DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="all" onSelect={(e) => e.preventDefault()}>
            {t("toolbar.pushTagsAllOption")}
          </DropdownMenuRadioItem>
        </DropdownMenuRadioGroup>
        <DropdownMenuSeparator />
        <DropdownMenuLabel>{t("toolbar.pushOptionsSection")}</DropdownMenuLabel>
        <DropdownMenuCheckboxItem
          checked={pushAtomic}
          onCheckedChange={(v) => setPushAtomic(!!v)}
          onSelect={(e) => e.preventDefault()}
        >
          {t("toolbar.atomicOption")}
        </DropdownMenuCheckboxItem>
        <DropdownMenuCheckboxItem
          checked={pushNoVerify}
          onCheckedChange={(v) => setPushNoVerify(!!v)}
          onSelect={(e) => e.preventDefault()}
        >
          {t("toolbar.skipPrePushHooks")}
        </DropdownMenuCheckboxItem>
        <DropdownMenuCheckboxItem
          checked={pushDryRun}
          onCheckedChange={(v) => setPushDryRun(!!v)}
          onSelect={(e) => e.preventDefault()}
        >
          {t("toolbar.dryRunOption")}
        </DropdownMenuCheckboxItem>
      </>
    ),
    [
      pushAtomic,
      pushDryRun,
      pushForceMode,
      pushNoVerify,
      pushRemote,
      pushTagsMode,
      remotes,
      setPushAtomic,
      setPushDryRun,
      setPushForceMode,
      setPushNoVerify,
      setPushRemote,
      setPushTagsMode,
      path,
      t,
    ],
  );

  const pushTitle = useMemo(() => {
    const parts: string[] = [];
    if (remotes.length > 1 && pushRemote) {
      parts.push(t("pushRemote.pushTo", { remote: pushRemote }));
    }
    if (pushCount > 0) parts.push(t("toolbar.pendingSuffix", { count: pushCount }));
    if (pushForceMode === "lease") parts.push(t("toolbar.forceWithLease"));
    else if (pushForceMode === "force") parts.push(t("toolbar.force"));
    if (pushTagsMode === "follow") parts.push(t("toolbar.followTags"));
    else if (pushTagsMode === "all") parts.push(t("toolbar.allTags"));
    if (pushDryRun) parts.push(t("toolbar.dryRun"));
    return parts.length > 0 ? t("toolbar.pushWithOptions", { parts: parts.join(", ") }) : t("toolbar.pushNormal");
  }, [
    pushCount,
    pushDryRun,
    pushForceMode,
    pushRemote,
    pushTagsMode,
    remotes,
    t,
  ]);

  const bisectToolbarTitle = useMemo(() => {
    if (!bisectActive) return t("toolbar.bisectToggleTitle");
    const stepsPart = bisectSteps != null ? t("toolbar.bisectSteps", { count: bisectSteps }) : "";
    return t("toolbar.bisectRunningTitle", { steps: stepsPart });
  }, [bisectActive, bisectSteps, t]);

  const terminalMenu = useMemo(
    () => (
      <>
        <DropdownMenuLabel>{t("toolbar.terminalSection")}</DropdownMenuLabel>
        <DropdownMenuRadioGroup
          value={terminalButtonMode}
          onValueChange={(v) =>
            setTerminalButtonMode(v === "external" ? "external" : "embedded")
          }
        >
          <DropdownMenuRadioItem value="embedded" onSelect={(e) => e.preventDefault()}>
            {t("toolbar.terminalModeEmbedded")}
          </DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="external" onSelect={(e) => e.preventDefault()}>
            {t("toolbar.terminalModeExternal")}
          </DropdownMenuRadioItem>
        </DropdownMenuRadioGroup>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={() => toggleTerminal(path)}>
          {t("toolbar.terminalToggleInApp")}
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => void openRepoInTerminal(path)}>
          {t("toolbar.terminalOpenExternal")}
        </DropdownMenuItem>
      </>
    ),
    [path, terminalButtonMode, setTerminalButtonMode, toggleTerminal, t],
  );

  // Repo-declared tools (.l8git/tools.json)
  useEffect(() => {
    void loadTools(path);
  }, [path, loadTools]);

  const toolGroups = useMemo(
    () => tools.filter((tool) => tool.available && tool.actions.length > 0),
    [tools],
  );

  const runTool = (action: ToolAction) => {
    // Runs in the embedded terminal so all console output + the exit code are shown.
    openTerminalTab(path, action.label, action.run);
  };

  const onSelectTool = (action: ToolAction) => {
    if (action.confirm) setPendingTool({ label: action.label, run: action.run });
    else runTool(action);
  };

  const trimmedQuery = draftQuery.trim();
  const queryTooShort =
    trimmedQuery.length > 0 && trimmedQuery.length < COMMIT_SEARCH_MIN_CHARS;
  const hitCount = searchSlice?.hits?.length ?? 0;
  const searchLoading =
    !queryTooShort && !!searchSlice?.loading && !!searchSlice.query.trim();
  const canStepSearchMatches =
    !!trimmedQuery &&
    hitCount > 0 &&
    sidebarTab === 'history' &&
    activePath === path;

  return (
    <>
      <div className='@container flex w-full flex-wrap items-center gap-x-2 gap-y-1.5 px-3 pb-1.5 pt-1'>
        <div className='flex min-w-0 flex-1 flex-wrap items-center gap-1.5'>
          <ToolbarGroup>
            <ToolbarButton
              title={t("toolbar.fetchTitle")}
              label={t("toolbar.fetchLabel")}
              disabled={remoteDisabled}
              isActive={busy === 'fetch'}
              onClick={() => void runRemoteAction(path, 'fetch')}
              icon={
                busy === 'fetch' && showSpinner ? (
                  <SpinIcon icon={Loader2} className='h-3.5 w-3.5 ' />
                ) : (
                  <CloudDownload className='h-3.5 w-3.5' />
                )
              }
              menuContent={fetchMenu}
              menuAriaLabel={t("toolbar.optionsAria")}
            />
            <ToolbarButton
              title={
                pullCount > 0 ? t("toolbar.pullTitlePending", { count: pullCount }) : t("toolbar.pullTitle")
              }
              label={t("toolbar.pullLabel")}
              badge={pullCount}
              disabled={remoteDisabled}
              isActive={busy === 'pull'}
              onClick={() => void runRemoteAction(path, 'pull')}
              icon={
                busy === 'pull' && showSpinner ? (
                  <SpinIcon icon={Loader2} className='h-3.5 w-3.5 ' />
                ) : (
                  <ArrowDownToLine className='h-3.5 w-3.5' />
                )
              }
              menuContent={pullMenu}
              menuAriaLabel={t("toolbar.optionsAria")}
            />
            <ToolbarButton
              title={pushTitle}
              label={t("toolbar.pushLabel")}
              badge={pushCount}
              warnDot={pushForceMode !== 'none' || pushNoVerify || pushDryRun}
              disabled={remoteDisabled}
              isActive={busy === 'push'}
              onClick={() => void runRemoteAction(path, 'push', { withPushOptions: true })}
              icon={
                busy === 'push' && showSpinner ? (
                  <SpinIcon icon={Loader2} className='h-3.5 w-3.5 ' />
                ) : (
                  <ArrowUpToLine className='h-3.5 w-3.5' />
                )
              }
              menuContent={pushMenu}
              menuAriaLabel={t("toolbar.optionsAria")}
            />
          </ToolbarGroup>

          <div className='flex min-w-0 items-center gap-0.5'>
            <ToolbarButton
              title={t("toolbar.editRemoteTitle")}
              onClick={() => openDialog('editRemote', path)}
              icon={<Link className='h-3.5 w-3.5' />}
            />
            <ToolbarButton
              title={t("toolbar.revealTitle")}
              onClick={() => void revealRepoFolder(path)}
              icon={<FolderOpen className='h-3.5 w-3.5' />}
            />
            <ToolbarButton
              title={t("toolbar.terminalTitle")}
              isActive={terminalButtonMode === 'embedded' && terminalVisible}
              onClick={() => {
                if (terminalButtonMode === 'embedded') {
                  toggleTerminal(path);
                } else {
                  void openRepoInTerminal(path);
                }
              }}
              icon={<SquareTerminal className='h-3.5 w-3.5' />}
              menuContent={terminalMenu}
              menuAriaLabel={t("toolbar.optionsAria")}
            />
            <ToolbarButton
              title={ideConfigured ? t("toolbar.ideOpenTitle") : t("toolbar.ideConfigureTitle")}
              disabled={!ideConfigured}
              onClick={() => void openRepoInIde(path)}
              icon={<Code2 className='h-3.5 w-3.5' />}
            />
            <ToolbarButton
              title={t("toolbar.blameTitle")}
              onClick={() => openBlameEditor(path)}
              icon={<FileClock className='h-3.5 w-3.5' />}
            />
            <ToolbarButton
              title={t("undo.buttonTitle")}
              onClick={() => openDialog('undo', path)}
              icon={<Undo2 className='h-3.5 w-3.5' />}
            />
            <ToolbarButton
              title={t("reflog.openTitle")}
              onClick={() => openReflogView(path)}
              icon={<History className='h-3.5 w-3.5' />}
            />
            <ToolbarButton
              title={t("timeTravel.openTitle")}
              onClick={() => openTimeTravel(path)}
              icon={<Telescope className='h-3.5 w-3.5' />}
            />
            <ToolbarButton
              title={bisectToolbarTitle}
              isActive={bisectVisible}
              badge={bisectActive && !bisectDone ? (bisectSteps ?? undefined) : undefined}
              onClick={() => setBisectVisible(!bisectVisible)}
              icon={<ScanSearch className='h-3.5 w-3.5' />}
            />
            {toolGroups.length > 0 && (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    type='button'
                    variant='ghost'
                    title={t("toolbar.toolsTitle")}
                    className='relative flex h-7 items-center gap-1 rounded-lg px-2 text-xs text-muted-foreground transition-all duration-200 hover:bg-primary/10 hover:text-primary'
                  >
                    <Wrench className='h-3.5 w-3.5' />
                    <ChevronDown className='size-3 opacity-60 transition-transform duration-200 in-data-[state=open]:rotate-180' />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align='start' className='min-w-52'>
                  {toolGroups.map((group, gi) => [
                    gi > 0 ? <DropdownMenuSeparator key={`sep-${gi}`} /> : null,
                    <DropdownMenuLabel key={`lbl-${gi}`}>
                      {group.name}
                    </DropdownMenuLabel>,
                    ...group.actions.map((action, ai) => (
                      <DropdownMenuItem
                        key={`${gi}-${ai}`}
                        onSelect={() => onSelectTool(action)}
                      >
                        <Play className='h-3.5 w-3.5' />
                        <span className='flex-1 truncate'>{action.label}</span>
                      </DropdownMenuItem>
                    )),
                  ])}
                </DropdownMenuContent>
              </DropdownMenu>
            )}
          </div>
        </div>

        <div className='flex min-w-0 w-full flex-[1_1_16rem] items-center gap-1 @[48rem]:w-auto @[48rem]:max-w-md @[48rem]:flex-none'>
          {branches.length > 0 && (
            <BranchMultiSelect
              branches={branches}
              selectedBranches={branchFilter}
              onSelectionChange={names => setBranchFilter(path, names)}
            />
          )}
          <div
            className={cn(
              'group relative min-w-0 flex-1 transition-[width] duration-300 ease-out sm:flex-none',
              trimmedQuery ? 'sm:w-72' : 'sm:w-44 sm:focus-within:w-72',
            )}
          >
            <Search
              aria-hidden
              className='pointer-events-none absolute left-2 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground/70 transition-colors duration-200 group-focus-within:text-foreground'
            />
            <Input
              value={draftQuery}
              onChange={(e) => setDraftQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && canStepSearchMatches) {
                  e.preventDefault();
                  requestCommitSearchMatchStep(path, e.shiftKey ? 'prev' : 'next');
                } else if (e.key === 'Escape' && draftQuery) {
                  setDraftQuery('');
                }
              }}
              placeholder={t("toolbar.commitSearchPlaceholder")}
              spellCheck={false}
              autoComplete="off"
              aria-label={t("toolbar.commitSearchAria")}
              className={cn('h-8 pl-7', trimmedQuery ? 'pr-[5.75rem]' : 'pr-2')}
            />
            {trimmedQuery && (
              <div className='absolute inset-y-0 right-1 flex items-center gap-0.5'>
                <PopIn>
                  <Button
                    type='button'
                    variant='ghost'
                    size='icon-xs'
                    className='h-6 w-5 rounded-md text-muted-foreground hover:text-destructive'
                    title={t("toolbar.searchClearAria")}
                    aria-label={t("toolbar.searchClearAria")}
                    onClick={() => setDraftQuery('')}
                  >
                    <X className='size-3' />
                  </Button>
                </PopIn>
                {queryTooShort ? (
                  <span
                    title={t("toolbar.searchMinCharsTitle", {
                      count: COMMIT_SEARCH_MIN_CHARS,
                    })}
                    className='flex h-[18px] min-w-[18px] items-center justify-center rounded-md bg-muted/70 px-1 text-[0.625rem] font-semibold tabular-nums text-muted-foreground'
                  >
                    {`${COMMIT_SEARCH_MIN_CHARS}+`}
                  </span>
                ) : searchLoading ? (
                  <SpinIcon icon={Loader2} className='mx-1 h-3 w-3 shrink-0 text-muted-foreground' />
                ) : (
                  <PopIn key={hitCount} title={t("toolbar.searchHitsTitle", { count: hitCount })}>
                    <span
                      className={cn(
                        'flex h-[18px] min-w-[18px] items-center justify-center rounded-md px-1 text-[0.625rem] font-semibold tabular-nums',
                        hitCount === 0
                          ? 'bg-destructive/10 text-destructive'
                          : 'bg-muted/70 text-muted-foreground',
                      )}
                    >
                      {hitCount > 99 ? '99+' : hitCount}
                    </span>
                  </PopIn>
                )}
                <Button
                  type='button'
                  variant='ghost'
                  size='icon-xs'
                  className='h-6 w-5 rounded-md text-muted-foreground hover:text-foreground'
                  disabled={!canStepSearchMatches}
                  title={t("toolbar.searchPrevTitle")}
                  aria-label={t("toolbar.searchPrevAria")}
                  onClick={() => requestCommitSearchMatchStep(path, 'prev')}
                >
                  <ChevronUp className='size-3' strokeWidth={2.25} />
                </Button>
                <Button
                  type='button'
                  variant='ghost'
                  size='icon-xs'
                  className='h-6 w-5 rounded-md text-muted-foreground hover:text-foreground'
                  disabled={!canStepSearchMatches}
                  title={t("toolbar.searchNextTitle")}
                  aria-label={t("toolbar.searchNextAria")}
                  onClick={() => requestCommitSearchMatchStep(path, 'next')}
                >
                  <ChevronDown className='size-3' strokeWidth={2.25} />
                </Button>
              </div>
            )}
          </div>
        </div>
      </div>
      <AlertDialog
        open={!!pendingTool}
        onOpenChange={(next) => {
          if (!next) setPendingTool(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {t("tools.confirmTitle", { label: pendingTool?.label ?? "" })}
            </AlertDialogTitle>
            <AlertDialogDescription className='font-mono text-xs'>
              {t("tools.confirmDesc", { run: pendingTool?.run ?? "" })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("common.cancel")}</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                if (pendingTool) {
                  openTerminalTab(path, pendingTool.label, pendingTool.run);
                }
                setPendingTool(null);
              }}
            >
              {t("tools.run")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
