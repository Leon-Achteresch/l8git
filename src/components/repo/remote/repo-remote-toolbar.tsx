import { BranchMultiSelect } from '@/components/repo/commit/branch-multi-select';
import { CommitSearchField } from '@/components/repo/commit/commit-search-field';
import {
  openRepoInIde,
  openRepoInTerminal,
  revealRepoFolder,
  runRemoteAction,
  useRepoActions,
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
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { useRepoToolsStore, type RepoTool, type ToolAction } from '@/lib/repo-tools-store';
import { useTerminalStore } from '@/lib/terminal-store';
import { useRepoStore, type Branch } from '@/lib/repo-store';
import { useUiStore } from '@/lib/ui-store';
import { useWorkspacePrefs } from '@/lib/workspace-prefs';
import {
  ArrowDownToLine,
  ArrowUpToLine,
  ChevronDown,
  CloudDownload,
  Code2,
  FileClock,
  FolderOpen,
  History,
  Link,
  Loader2,
  Play,
  ScanSearch,
  SquareTerminal,
  Undo2,
  Wrench,
  Telescope,
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  FetchOptions,
  PullOptions,
  PushOptions,
  usePushRemotes,
  usePushTitle,
  usePushWarning,
  useSpinnerDelay,
} from './remote-options';
import { ToolbarButton } from './toolbar-button';
import { ToolbarGroup } from './toolbar-group';
import { SpinIcon } from "@/components/motion/kit";

const EMPTY_BRANCH_FILTER: ReadonlySet<string> = new Set();
const EMPTY_BRANCHES: readonly Branch[] = [];
const EMPTY_TOOLS: readonly RepoTool[] = [];

export function RepoRemoteToolbar({ path }: { path: string }) {
  const { t } = useTranslation();
  const reloadStatus = useRepoStore(s => s.reloadStatus);
  const pullCount = useRepoStore(s => s.upstreamSync[path]?.behind ?? 0);
  const pushCount = useRepoStore(s => s.upstreamSync[path]?.ahead ?? 0);
  const branches = useRepoStore(s => s.repos[path]?.branches ?? EMPTY_BRANCHES);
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
  const busy = useRepoActions(s => s.busy[path]);
  const openDialog = useRepoActions(s => s.openDialog);
  const showSpinner = useSpinnerDelay(!!busy);
  const { remotes, remote: pushRemote } = usePushRemotes(path);
  const pushTitle = usePushTitle(pushCount, remotes.length > 1 ? pushRemote : null);
  const pushWarning = usePushWarning();

  useEffect(() => {
    void reloadStatus(path);
  }, [path, reloadStatus]);

  const remoteDisabled = !!busy;
  const ideConfigured = ideLaunchCommand.trim().length > 0;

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
              menuContent={<FetchOptions />}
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
              menuContent={<PullOptions />}
              menuAriaLabel={t("toolbar.optionsAria")}
            />
            <ToolbarButton
              title={pushTitle}
              label={t("toolbar.pushLabel")}
              badge={pushCount}
              warnDot={pushWarning}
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
              menuContent={<PushOptions path={path} remotes={remotes} remote={pushRemote} />}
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
          <CommitSearchField path={path} />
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
