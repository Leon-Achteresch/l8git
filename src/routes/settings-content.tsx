import { DataPortabilityCard } from "@/components/settings/data-portability-card";
import { LayoutPrefsCard } from "@/components/settings/layout-prefs-card";
import { SettingGroup, SettingRow, SettingSegments, SettingSelect, SettingSwitch, SettingText } from "@/components/settings/setting-row";
import { IS_WINDOWS } from "@/components/app/shell/shell-chrome";
import { ListRow } from "@/components/ui/list-row";
import { useRouter, useRouterState } from "@tanstack/react-router";
import { open } from "@tauri-apps/plugin-dialog";
import {
  AlertTriangle,
  ArrowLeft,
  Bell,
  ChevronRight,
  GitCommitHorizontal,
  Info,
  Keyboard,
  Package,
  Palette,
  PanelLeft,
  Plus,
  RefreshCw,
  Search,
  ShieldCheck,
  Sparkles,
  Terminal,
  Ticket,
  Users,
  User,
  X,
  Zap,
} from "lucide-react";
import { startTransition, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { deferredDialog } from "@/components/ui/deferred-dialog";
import { GitAccountRow } from "@/components/repo/git-account/git-account-row";

const AddGitAccount = deferredDialog(() =>
  import("@/components/repo/git-account/add-git-account").then((m) => m.AddGitAccount),
);
import { AnimationsCard } from "@/components/settings/animations-card";
import { BranchCleanupCard } from "@/components/settings/branch-cleanup-card";
import { RemoteServerCard } from "@/components/settings/remote-server-card";
import { GitSigningCard } from "@/components/settings/git-signing-card";
import { ExternalToolsCard } from "@/components/settings/external-tools-card";
import { externalToolsSupported } from "@/lib/external-tools";
import { HotkeysSection } from "@/components/settings/hotkeys-section";
import { JiraCard } from "@/components/settings/jira-card";
import { InterfaceElementsCard } from "@/components/settings/interface-elements-card";
import { NotificationsCard } from "@/components/settings/notifications-card";
import { MountLater } from "@/components/ui/mount-later";
import { SidebarCustomizeSection } from "@/components/settings/sidebar-customize-section";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Slider } from "@/components/ui/slider";
import { Textarea } from "@/components/ui/textarea";
import { checkForAppUpdate } from "@/lib/app-updater";
import { AiPromptSettings } from "@/components/ai/ai-prompt-settings";
import { useCommitPrefs, AI_PROVIDER_DEFAULT_MODELS } from "@/lib/commit-prefs";
import { useGitAccounts } from "@/lib/git-accounts";
import { useLocalePrefs } from "@/lib/locale-prefs";
import { APP_LOCALES } from "@/lib/locales";
import { useTheme } from "@/lib/use-theme";
import { cn } from "@/lib/utils";
import { useWorkspacePrefs } from "@/lib/workspace-prefs";
import { SpinIcon } from "@/components/motion/kit";
import { Eye as EyeData, EyeOff as EyeOffData } from "lucide";
import { MorphIcon } from "@/components/ui/morph-icon";

const UI_SCALE_STEPS = [0.7, 0.8, 0.9, 1.0, 1.1, 1.2, 1.35, 1.5] as const;

interface NavItemDef {
  id: string;
  label: string;
  icon: React.ElementType;
}

function SettingsSearch({ onQuery }: { onQuery: (query: string) => void }) {
  const { t } = useTranslation();
  const [query, setQuery] = useState("");
  const change = (value: string) => {
    setQuery(value);
    onQuery(value.trim().toLowerCase());
  };
  return (
    <div className="relative">
      <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
      <Input
        type="search"
        aria-label={t("audit.settingsSearch")}
        placeholder={t("audit.settingsSearch")}
        value={query}
        onChange={(e) => change(e.target.value)}
        className="h-8 pl-8 pr-7 text-xs"
      />
      {query && (
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          onClick={() => change("")}
          className="absolute right-1 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
        >
          <X className="size-3.5" />
        </Button>
      )}
    </div>
  );
}

export function Settings() {
  const { t } = useTranslation();
  const locale = useLocalePrefs((s) => s.locale);
  const setLocale = useLocalePrefs((s) => s.setLocale);
  const router = useRouter();
  const { theme, setTheme } = useTheme();

  const themeOptions = [
    { value: "light", label: t("settings.themeLight") },
    { value: "dark", label: t("settings.themeDark") },
    { value: "system", label: t("settings.themeSystem") },
  ] as const;

  const repoTerminalOptions = [
    { value: "default", label: t("settings.terminalDefault") },
    { value: "git_bash", label: t("settings.terminalGitBash") },
  ] as const;

  const aiProviders = [
    { value: "openai", label: "OpenAI", desc: t("settings.aiProviderOpenAiDesc") },
    { value: "anthropic", label: "Anthropic", desc: t("settings.aiProviderAnthropicDesc") },
    { value: "google", label: "Google", desc: t("settings.aiProviderGoogleDesc") },
    { value: "openrouter", label: "OpenRouter", desc: t("settings.aiProviderOpenRouterDesc") },
    { value: "ollama", label: "Ollama", desc: t("settings.aiProviderOllamaDesc") },
    { value: "compatible", label: t("settings.aiProviderCompatibleLabel"), desc: t("settings.aiProviderCompatibleDesc") },
  ] as const;

  const navItems = useMemo<NavItemDef[]>(
    () => [
      { id: "appearance", label: t("settings.navAppearance"), icon: Palette },
      { id: "commits", label: t("settings.navCommits"), icon: GitCommitHorizontal },
      { id: "accounts", label: t("settings.navAccounts"), icon: Users },
      { id: "workspace", label: t("settings.navWorkspace"), icon: Terminal },
      { id: "hotkeys", label: t("settings.navHotkeys"), icon: Keyboard },
      { id: "updates", label: t("settings.navUpdates"), icon: Package },
    ],
    [t],
  );
  const advancedItems = useMemo<NavItemDef[]>(
    () => [
      { id: "sidebar", label: t("settings.navSidebar"), icon: PanelLeft },
      { id: "animations", label: t("settings.navAnimations"), icon: Zap },
      { id: "notifications", label: t("settings.navNotifications"), icon: Bell },
      { id: "signing", label: t("settings.navSigning"), icon: ShieldCheck },
      { id: "ai", label: t("settings.navAi"), icon: Sparkles },
      { id: "jira", label: t("settings.navJira"), icon: Ticket },
      { id: "info", label: t("header.info"), icon: Info },
      { id: "about", label: t("header.about"), icon: User },
    ],
    [t],
  );

  const {
    accounts,
    helper,
    loading,
    refreshing,
    refresh,
    signIn,
    signInViaCredentialManager,
    signOut,
    addCustomHost,
    removeCustomHost,
  } = useGitAccounts();

  const [addOpen, setAddOpen] = useState(false);
  const [checkingForUpdates, setCheckingForUpdates] = useState(false);

  const messageTemplate = useCommitPrefs((s) => s.messageTemplate);
  const setMessageTemplate = useCommitPrefs((s) => s.setMessageTemplate);
  const showConventionalCommitIcons = useCommitPrefs((s) => s.showConventionalCommitIcons);
  const setShowConventionalCommitIcons = useCommitPrefs((s) => s.setShowConventionalCommitIcons);
  const showCommitDateGroups = useCommitPrefs((s) => s.showCommitDateGroups);
  const setShowCommitDateGroups = useCommitPrefs((s) => s.setShowCommitDateGroups);
  const fileTreeView = useCommitPrefs((s) => s.fileTreeView);
  const setFileTreeView = useCommitPrefs((s) => s.setFileTreeView);
  const aiOutputLanguage = useCommitPrefs((s) => s.aiOutputLanguage);
  const setAiOutputLanguage = useCommitPrefs((s) => s.setAiOutputLanguage);
  const aiProviderType = useCommitPrefs((s) => s.aiProviderType);
  const setAiProviderType = useCommitPrefs((s) => s.setAiProviderType);
  const aiProviderApiKey = useCommitPrefs((s) => s.aiProviderApiKey);
  const setAiProviderApiKey = useCommitPrefs((s) => s.setAiProviderApiKey);
  const aiProviderModel = useCommitPrefs((s) => s.aiProviderModel);
  const setAiProviderModel = useCommitPrefs((s) => s.setAiProviderModel);
  const aiProviderBaseUrl = useCommitPrefs((s) => s.aiProviderBaseUrl);
  const setAiProviderBaseUrl = useCommitPrefs((s) => s.setAiProviderBaseUrl);
  const graphLanePxMin = useCommitPrefs((s) => s.graphLanePxMin);
  const setGraphLanePxMin = useCommitPrefs((s) => s.setGraphLanePxMin);
  const graphLanePxMax = useCommitPrefs((s) => s.graphLanePxMax);
  const setGraphLanePxMax = useCommitPrefs((s) => s.setGraphLanePxMax);

  const [commitTemplateDraft, setCommitTemplateDraft] = useState(messageTemplate);
  const [aiLanguageDraft, setAiLanguageDraft] = useState(aiOutputLanguage);
  const [aiApiKeyDraft, setAiApiKeyDraft] = useState(aiProviderApiKey);
  const [aiModelDraft, setAiModelDraft] = useState(aiProviderModel);
  const [aiBaseUrlDraft, setAiBaseUrlDraft] = useState(aiProviderBaseUrl);
  const [aiApiKeyVisible, setAiApiKeyVisible] = useState(false);

  useEffect(() => { setCommitTemplateDraft(messageTemplate); }, [messageTemplate]);
  useEffect(() => { setAiLanguageDraft(aiOutputLanguage); }, [aiOutputLanguage]);
  useEffect(() => { setAiApiKeyDraft(aiProviderApiKey); }, [aiProviderApiKey]);
  useEffect(() => { setAiModelDraft(aiProviderModel); }, [aiProviderModel]);
  useEffect(() => { setAiBaseUrlDraft(aiProviderBaseUrl); }, [aiProviderBaseUrl]);

  const signedInAccounts = accounts.filter((a) => a.signed_in);
  const commitTemplateDirty = commitTemplateDraft !== messageTemplate;
  const aiLanguageDirty = aiLanguageDraft !== aiOutputLanguage;
  const aiProviderDirty = aiApiKeyDraft !== aiProviderApiKey || aiModelDraft !== aiProviderModel || aiBaseUrlDraft !== aiProviderBaseUrl;

  const ideLaunchCommand = useWorkspacePrefs((s) => s.ideLaunchCommand);
  const setIdeLaunchCommand = useWorkspacePrefs((s) => s.setIdeLaunchCommand);
  const repoTerminalKind = useWorkspacePrefs((s) => s.repoTerminalKind);
  const setRepoTerminalKind = useWorkspacePrefs((s) => s.setRepoTerminalKind);
  const hideT3Checkpoints = useWorkspacePrefs((s) => s.hideT3Checkpoints);
  const setHideT3Checkpoints = useWorkspacePrefs((s) => s.setHideT3Checkpoints);
  const embeddedTerminalCommand = useWorkspacePrefs((s) => s.embeddedTerminalCommand);
  const setEmbeddedTerminalCommand = useWorkspacePrefs((s) => s.setEmbeddedTerminalCommand);
  const terminalButtonMode = useWorkspacePrefs((s) => s.terminalButtonMode);
  const setTerminalButtonMode = useWorkspacePrefs((s) => s.setTerminalButtonMode);
  const uiScale = useWorkspacePrefs((s) => s.uiScale);
  const setUiScale = useWorkspacePrefs((s) => s.setUiScale);
  const focusLayout = useWorkspacePrefs((s) => s.shellLayout === "focus");
  const navLabels = useWorkspacePrefs((s) => s.navLabels);
  const setNavLabels = useWorkspacePrefs((s) => s.setNavLabels);
  const previewAiContext = useWorkspacePrefs((s) => s.previewAiContext);
  const setPreviewAiContext = useWorkspacePrefs((s) => s.setPreviewAiContext);

  const mainRef = useRef<HTMLDivElement>(null);
  const sectionRefs = useRef<Record<string, HTMLElement | null>>({});
  const queryRef = useRef("");
  const sectionsMountedRef = useRef(false);
  const [isSearching, setIsSearching] = useState(false);
  const locationHash = useRouterState({ select: (s) => s.location.hash });
  const [activeSection, setActiveSection] = useState(locationHash ? locationHash.replace(/^#/, "") : "appearance");
  const [advancedOpen, setAdvancedOpen] = useState(false);

  useEffect(() => {
    const id = locationHash.replace(/^#/, "");
    if (id) {
      setActiveSection(id);
    }
  }, [locationHash]);

  function handleSelectSection(id: string) {
    if (id === "info") {
      void router.navigate({ to: "/info" });
      return;
    }
    if (id === "about") {
      void router.navigate({ to: "/about" });
      return;
    }
    setActiveSection(id);
    if (mainRef.current) {
      mainRef.current.scrollTo({ top: 0, behavior: "smooth" });
    }
  }

  function setRef(id: string) {
    return (el: HTMLElement | null) => { sectionRefs.current[id] = el; };
  }

  async function pickIdeExecutable() {
    const selected = await open({ directory: false, multiple: false, title: t("settings.idePickTitle") });
    if (!selected || typeof selected !== "string") return;
    setIdeLaunchCommand(selected);
  }

  async function handleUpdateCheck() {
    setCheckingForUpdates(true);
    try {
      await checkForAppUpdate({ manual: true });
    } finally {
      setCheckingForUpdates(false);
    }
  }

  const aiKeyLoadedRef = useRef(false);
  const aiApiKeyDraftRef = useRef(aiApiKeyDraft);
  aiApiKeyDraftRef.current = aiApiKeyDraft;
  useEffect(() => {
    if (aiKeyLoadedRef.current || (!isSearching && activeSection !== "ai")) return;
    aiKeyLoadedRef.current = true;
    const startDraft = aiApiKeyDraftRef.current;
    const startStored = useCommitPrefs.getState().aiProviderApiKey;
    void import("@/lib/secure-storage").then(({ secureGet, AI_KEY_KEYRING_KEY }) =>
      secureGet(AI_KEY_KEYRING_KEY).then((v) => {
        if (v == null) return;
        if (
          aiApiKeyDraftRef.current !== startDraft ||
          useCommitPrefs.getState().aiProviderApiKey !== startStored
        ) {
          return;
        }
        setAiProviderApiKey(v);
        setAiApiKeyDraft(v);
      }).catch(() => {}),
    );
  }, [activeSection, isSearching, setAiProviderApiKey]);

  const allSectionsMeta = useMemo(() => [
    { id: "sidebar", title: t("settings.sidebarSectionTitle"), subtitle: t("settings.sidebarSectionSubtitle"), icon: PanelLeft },
    { id: "appearance", title: t("settings.appearanceTitle"), subtitle: t("settings.appearanceSubtitle"), icon: Palette },
    { id: "animations", title: t("settings.animationsSectionTitle"), subtitle: t("settings.animationsSectionSubtitle"), icon: Zap },
    { id: "notifications", title: t("settings.notificationsSectionTitle"), subtitle: t("settings.notificationsSectionSubtitle"), icon: Bell },
    { id: "hotkeys", title: t("settings.hotkeysSectionTitle"), subtitle: t("settings.hotkeysSectionSubtitle"), icon: Keyboard },
    { id: "commits", title: t("settings.commitsSectionTitle"), subtitle: t("settings.commitsSectionSubtitle"), icon: GitCommitHorizontal },
    { id: "signing", title: t("settings.signingSectionTitle"), subtitle: t("settings.signingSectionSubtitle"), icon: ShieldCheck },
    { id: "ai", title: t("settings.aiSectionTitle"), subtitle: t("settings.aiSectionSubtitle"), icon: Sparkles },
    { id: "jira", title: t("settings.jiraSectionTitle"), subtitle: t("settings.jiraSectionSubtitle"), icon: Ticket },
    { id: "workspace", title: t("settings.workspaceSectionTitle"), subtitle: t("settings.workspaceSectionSubtitle"), icon: Terminal },
    { id: "accounts", title: t("settings.accountsSectionTitle"), subtitle: t("settings.accountsSectionSubtitle"), icon: Users },
    { id: "updates", title: t("settings.updatesSectionTitle"), subtitle: t("settings.updatesSectionSubtitle"), icon: Package },
    { id: "info", title: t("header.info"), subtitle: "", icon: Info },
    { id: "about", title: t("header.about"), subtitle: "", icon: User },
  ], [t]);

  const [matchedSectionIds, setMatchedSectionIds] = useState<string[] | null>(null);

  const matchSections = useCallback(() => {
    const next = allSectionsMeta
      .filter((meta) => {
        const el = sectionRefs.current[meta.id];
        const text = `${el?.textContent ?? ""} ${meta.title} ${meta.subtitle}`;
        return text.toLowerCase().includes(queryRef.current);
      })
      .map((meta) => meta.id);
    setMatchedSectionIds((prev) => (prev?.join() === next.join() ? prev : next));
  }, [allSectionsMeta]);

  useLayoutEffect(() => {
    sectionsMountedRef.current = isSearching;
    if (isSearching) matchSections();
    else setMatchedSectionIds(null);
  }, [isSearching, matchSections]);

  const handleQuery = useCallback((query: string) => {
    queryRef.current = query;
    startTransition(() => {
      setIsSearching(query !== "");
      if (query && sectionsMountedRef.current) matchSections();
    });
  }, [matchSections]);

  function renderHeader(title: string) {
    return <h2 className="px-1 text-base font-semibold tracking-tight text-foreground">{title}</h2>;
  }

  function shouldShowSection(id: string) {
    return isSearching || activeSection === id;
  }

  function sectionClass(id: string, extra?: string) {
    const hidden = isSearching && matchedSectionIds !== null && !matchedSectionIds.includes(id);
    return cn("space-y-4", extra, hidden && "hidden");
  }

  const advancedShown = isSearching || advancedOpen || advancedItems.some(({ id }) => id === activeSection);

  function renderNavItems(items: NavItemDef[]) {
    const visible = isSearching && matchedSectionIds
      ? items.filter(({ id }) => matchedSectionIds.includes(id))
      : items;
    return visible.map(({ id, label, icon: ItemIcon }) => {
      const active = activeSection === id;
      return (
        <ListRow
          key={id}
          active={active}
          onClick={() => handleSelectSection(id)}
          className={cn(
            "flex w-full items-center gap-2.5 rounded-md px-3 py-1.5 text-sm",
            active ? "bg-accent font-medium text-accent-foreground" : "text-foreground hover:bg-muted/70",
          )}
        >
          <ItemIcon className="size-4 shrink-0 text-muted-foreground" />
          <span className="truncate">{label}</span>
        </ListRow>
      );
    });
  }

  return (
    <div className="flex h-full min-h-0 overflow-hidden bg-background">
      <aside className="flex min-h-0 w-60 shrink-0 flex-col border-r border-border/50 bg-sidebar">
        {!focusLayout && (
          <>
            <div className="flex h-14 shrink-0 items-center border-b border-border/50 px-4">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => router.history.back()}
                className="-ml-1 gap-2 text-muted-foreground hover:text-foreground"
              >
                <ArrowLeft className="h-4 w-4" />
                {t("settings.back")}
              </Button>
            </div>
            <p className="px-4 pt-4 text-base font-semibold tracking-tight">{t("settings.title")}</p>
          </>
        )}

        <div className="px-3 pb-3 pt-2.5">
          <SettingsSearch onQuery={handleQuery} />
        </div>

        <nav className="flex-1 overflow-y-auto px-2 pb-6">
          {renderNavItems(navItems)}
          <button
            type="button"
            aria-expanded={advancedShown}
            onClick={() => setAdvancedOpen(!advancedShown)}
            className="mt-3 flex w-full items-center gap-1.5 rounded-md px-3 py-1.5 text-xs text-muted-foreground hover:text-foreground"
          >
            <ChevronRight className={cn("size-3.5", advancedShown && "rotate-90")} />
            {t("settings.navAdvanced")}
          </button>
          {advancedShown && renderNavItems(advancedItems)}
        </nav>
      </aside>

      <main
        ref={mainRef}
        className="min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-contain"
      >
        <MountLater>
        <div className="mx-auto max-w-2xl space-y-6 px-6 py-6 [&_[data-slot=card-description]]:text-xs [&_[data-slot=card-title]]:text-[0.8125rem] [&_[data-slot=card-title]]:font-semibold [&_[data-slot=card]]:rounded-xl [&_[data-slot=card]]:shadow-none">
          {isSearching && matchedSectionIds?.length === 0 && (
            <div className="rounded-lg border border-dashed border-border bg-muted/20 p-8 text-center">
              <p className="text-sm text-muted-foreground">{t("audit.noResults")}</p>
            </div>
          )}

          {shouldShowSection("sidebar") && (
            <section id="sidebar" ref={setRef("sidebar")} className={sectionClass("sidebar")}>
              {renderHeader(t("settings.sidebarSectionTitle"))}
              <SettingGroup>
                <SettingSwitch label={t("audit.navLabels")} checked={navLabels} onChange={setNavLabels} />
              </SettingGroup>
            <MountLater steps={isSearching ? 0 : 1}>
              <SidebarCustomizeSection />
              </MountLater>
            </section>
          )}

          {shouldShowSection("appearance") && (
            <section id="appearance" ref={setRef("appearance")} className={sectionClass("appearance")}>
              {renderHeader(t("settings.appearanceTitle"))}
              <SettingGroup>
                <SettingSelect
                  label={t("settings.languageTitle")}
                  value={locale}
                  onChange={setLocale}
                  options={APP_LOCALES.map(({ code, nativeName }) => ({ value: code, label: nativeName }))}
                />
                <SettingSegments label={t("settings.themeTitle")} value={theme} onChange={setTheme} options={themeOptions} />
                <SettingRow label={t("settings.uiScaleTitle")} labelId="ui-scale">
                  <Slider
                    aria-labelledby="ui-scale"
                    min={0}
                    max={UI_SCALE_STEPS.length - 1}
                    step={1}
                    value={[UI_SCALE_STEPS.indexOf(UI_SCALE_STEPS.reduce((a, b) => (Math.abs(b - uiScale) < Math.abs(a - uiScale) ? b : a)))]}
                    onValueChange={([step]: number[]) => setUiScale(UI_SCALE_STEPS[step])}
                    className="w-40"
                  />
                  <span className="w-10 text-right text-xs tabular-nums text-muted-foreground">{Math.round(uiScale * 100)} %</span>
                </SettingRow>
              </SettingGroup>
              <LayoutPrefsCard />
              <InterfaceElementsCard />
            </section>
          )}

          {shouldShowSection("animations") && (
            <section id="animations" ref={setRef("animations")} className={sectionClass("animations")}>
              {renderHeader(t("settings.animationsSectionTitle"))}
              <AnimationsCard />
            </section>
          )}

          {shouldShowSection("notifications") && (
            <section id="notifications" ref={setRef("notifications")} className={sectionClass("notifications")}>
              {renderHeader(t("settings.notificationsSectionTitle"))}
              <NotificationsCard />
            </section>
          )}

          {shouldShowSection("hotkeys") && (
            <section id="hotkeys" ref={setRef("hotkeys")} className={sectionClass("hotkeys")}>
              {renderHeader(t("settings.hotkeysSectionTitle"))}
              <HotkeysSection />
            </section>
          )}

          {shouldShowSection("commits") && (
            <section id="commits" ref={setRef("commits")} className={sectionClass("commits")}>
              {renderHeader(t("settings.commitsSectionTitle"))}
              <SettingGroup>
                <SettingSwitch label={t("settings.fileTreeViewLabel")} hint={t("settings.fileTreeViewHint")} checked={fileTreeView} onChange={setFileTreeView} />
                <SettingSwitch label={t("settings.dateGroupsLabel")} hint={t("settings.dateGroupsHint")} checked={showCommitDateGroups} onChange={setShowCommitDateGroups} />
                <SettingSwitch label={t("settings.conventionalIconsLabel")} checked={showConventionalCommitIcons} onChange={setShowConventionalCommitIcons} />
                <SettingSwitch
                  label={t("settings.hideT3Label")}
                  hint={<>{t("settings.hideT3HintPart1")}<code>refs/t3/checkpoints/*</code>{t("settings.hideT3HintPart2")}</>}
                  checked={hideT3Checkpoints}
                  onChange={setHideT3Checkpoints}
                />
                <SettingRow label={t("settings.graphLaneWidthTitle")} labelId="graph-lane-width">
                  <Slider
                    aria-labelledby="graph-lane-width"
                    min={20}
                    max={240}
                    step={4}
                    minStepsBetweenThumbs={2}
                    value={[graphLanePxMin, graphLanePxMax]}
                    onValueChange={([min, max]: number[]) => {
                      setGraphLanePxMin(min);
                      setGraphLanePxMax(max);
                    }}
                    className="w-40"
                  />
                  <span className="w-20 text-right text-xs tabular-nums text-muted-foreground">{graphLanePxMin}–{graphLanePxMax} px</span>
                </SettingRow>
              </SettingGroup>

              <Card>
                <CardHeader>
                  <CardTitle>{t("settings.messageTitle")}</CardTitle>
                  <CardDescription>{t("settings.messageDesc")}</CardDescription>
                </CardHeader>
                <CardContent className="space-y-3">
                  <Textarea
                    value={commitTemplateDraft}
                    onChange={(e) => setCommitTemplateDraft(e.target.value)}
                    rows={6}
                    placeholder={t("settings.messagePlaceholder")}
                    className="min-h-[140px] font-mono text-sm"
                  />
                  <div className="flex justify-end">
                    <Button
                      type="button"
                      disabled={!commitTemplateDirty}
                      onClick={() => setMessageTemplate(commitTemplateDraft)}
                    >
                      {t("common.save")}
                    </Button>
                  </div>
                </CardContent>
              </Card>
            </section>
          )}

          {shouldShowSection("signing") && (
            <section id="signing" ref={setRef("signing")} className={sectionClass("signing")}>
              {renderHeader(t("settings.signingSectionTitle"))}
              <GitSigningCard />
            </section>
          )}

          {shouldShowSection("ai") && (
            <section id="ai" ref={setRef("ai")} className={sectionClass("ai")}>
              {renderHeader(t("settings.aiSectionTitle"))}

              <SettingGroup>
                <SettingSelect
                  label={t("settings.aiProviderTitle")}
                  hint={aiProviders.find(({ value }) => value === aiProviderType)?.desc}
                  value={aiProviderType}
                  onChange={setAiProviderType}
                  options={aiProviders}
                />
                <SettingSwitch label={t("audit.previewAi")} checked={previewAiContext} onChange={setPreviewAiContext} />
              </SettingGroup>
              <Card>
                <CardContent className="space-y-5">
                  {aiProviderType !== "ollama" && (
                    <div className="space-y-1.5">
                      <Label htmlFor="ai-api-key" className="text-sm font-medium">
                        {t("settings.aiApiKeyLabel")}
                      </Label>
                      <div className="flex gap-2">
                        <Input
                          id="ai-api-key"
                          type={aiApiKeyVisible ? "text" : "password"}
                          value={aiApiKeyDraft}
                          onChange={(e) => setAiApiKeyDraft(e.target.value)}
                          placeholder={t("settings.aiApiKeyPlaceholder")}
                          className="min-w-0 flex-1 font-mono text-sm"
                          spellCheck={false}
                          autoCorrect="off"
                          autoComplete="off"
                        />
                        <Button
                          type="button"
                          variant="outline"
                          size="icon"
                          onClick={() => setAiApiKeyVisible((v) => !v)}
                          aria-label={aiApiKeyVisible ? t("settings.aiApiKeyHide") : t("settings.aiApiKeyShow")}
                          className="shrink-0"
                        >
                          <MorphIcon icon={aiApiKeyVisible ? EyeOffData : EyeData} className="size-4" />
                        </Button>
                      </div>
                    </div>
                  )}

                  <div className="space-y-1.5">
                    <Label htmlFor="ai-model" className="text-sm font-medium">
                      {t("settings.aiModelLabel")}
                    </Label>
                    <Input
                      id="ai-model"
                      value={aiModelDraft}
                      onChange={(e) => setAiModelDraft(e.target.value)}
                      placeholder={AI_PROVIDER_DEFAULT_MODELS[aiProviderType]}
                      className="font-mono text-sm"
                      spellCheck={false}
                      autoCorrect="off"
                    />
                    <p className="text-xs text-muted-foreground">
                      {t("settings.aiModelHint", { default: AI_PROVIDER_DEFAULT_MODELS[aiProviderType] })}
                    </p>
                  </div>

                  {(aiProviderType === "ollama" || aiProviderType === "compatible") && (
                    <div className="space-y-1.5">
                      <Label htmlFor="ai-base-url" className="text-sm font-medium">
                        {t("settings.aiBaseUrlLabel")}
                      </Label>
                      <Input
                        id="ai-base-url"
                        value={aiBaseUrlDraft}
                        onChange={(e) => setAiBaseUrlDraft(e.target.value)}
                        placeholder={
                          aiProviderType === "ollama"
                            ? "http://localhost:11434/v1"
                            : "https://api.example.com/v1"
                        }
                        className="font-mono text-sm"
                        spellCheck={false}
                        autoCorrect="off"
                      />
                      <p className="text-xs text-muted-foreground">{t("settings.aiBaseUrlHint")}</p>
                    </div>
                  )}

                  <div className="flex justify-end">
                    <Button
                      type="button"
                      disabled={!aiProviderDirty}
                      onClick={() => {
                        const trimmedKey = aiApiKeyDraft.trim();
                        setAiProviderApiKey(trimmedKey);
                        setAiProviderModel(aiModelDraft.trim());
                        setAiProviderBaseUrl(aiBaseUrlDraft.trim());
                        void import("@/lib/secure-storage").then(({ secureSet, secureDelete, AI_KEY_KEYRING_KEY }) =>
                          trimmedKey
                            ? secureSet(AI_KEY_KEYRING_KEY, trimmedKey)
                            : secureDelete(AI_KEY_KEYRING_KEY),
                        );
                      }}
                    >
                      {t("common.save")}
                    </Button>
                  </div>
                </CardContent>
              </Card>

              <Card>
                <CardHeader>
                  <CardTitle>{t("settings.aiOutputTitle")}</CardTitle>
                  <CardDescription>{t("settings.aiOutputDesc")}</CardDescription>
                </CardHeader>
                <CardContent className="space-y-4">
                  <div className="space-y-1.5">
                    <Label htmlFor="ai-language" className="text-sm font-medium">
                      {t("settings.aiOutputLanguage")}
                    </Label>
                    <Input
                      id="ai-language"
                      value={aiLanguageDraft}
                      onChange={(e) => setAiLanguageDraft(e.target.value)}
                      placeholder="English"
                      className="font-mono text-sm"
                      spellCheck={false}
                      autoCorrect="off"
                    />
                    <p className="text-xs text-muted-foreground">{t("settings.aiOutputHint")}</p>
                  </div>
                  <div className="flex justify-end">
                    <Button
                      type="button"
                      disabled={!aiLanguageDirty}
                      onClick={() => setAiOutputLanguage(aiLanguageDraft)}
                    >
                      {t("common.save")}
                    </Button>
                  </div>
                </CardContent>
              </Card>

              <Card>
                <CardHeader>
                  <CardTitle>{t("settings.aiPromptsTitle")}</CardTitle>
                  <CardDescription>{t("settings.aiPromptsDesc")}</CardDescription>
                </CardHeader>
                <CardContent>
                  <AiPromptSettings />
                </CardContent>
              </Card>
            </section>
          )}

          {shouldShowSection("jira") && (
            <section id="jira" ref={setRef("jira")} className={sectionClass("jira")}>
              {renderHeader(t("settings.jiraSectionTitle"))}
              <JiraCard />
            </section>
          )}

          {shouldShowSection("workspace") && (
            <section id="workspace" ref={setRef("workspace")} className={sectionClass("workspace")}>
              {renderHeader(t("settings.workspaceSectionTitle"))}
              <SettingGroup>
                <SettingText
                  label={t("settings.ideTitle")}
                  hint={t("settings.ideDesc")}
                  value={ideLaunchCommand}
                  placeholder="cursor"
                  onChange={setIdeLaunchCommand}
                >
                  <Button type="button" variant="outline" size="sm" onClick={() => void pickIdeExecutable()}>
                    {t("common.select")}
                  </Button>
                </SettingText>
                {IS_WINDOWS && (
                  <SettingSegments label={t("settings.terminalInRepo")} value={repoTerminalKind} onChange={setRepoTerminalKind} options={repoTerminalOptions} />
                )}
              </SettingGroup>
              <SettingGroup title={t("settings.embeddedTerminalTitle")}>
                <SettingText
                  label={t("settings.embeddedTerminalCommandLabel")}
                  hint={t("settings.embeddedTerminalCommandHint")}
                  value={embeddedTerminalCommand}
                  placeholder="/bin/zsh -l"
                  onChange={setEmbeddedTerminalCommand}
                />
                <SettingSelect
                  label={t("settings.terminalButtonModeLabel")}
                  hint={t("settings.terminalButtonModeHint")}
                  value={terminalButtonMode}
                  onChange={setTerminalButtonMode}
                  options={[
                    { value: "embedded", label: t("settings.terminalButtonModeEmbedded") },
                    { value: "external", label: t("settings.terminalButtonModeExternal") },
                  ]}
                />
              </SettingGroup>

              {externalToolsSupported() && (
                <ExternalToolsCard />
              )}

              <BranchCleanupCard />

              <RemoteServerCard />

              <DataPortabilityCard />
            </section>
          )}

          {shouldShowSection("accounts") && (
            <section id="accounts" ref={setRef("accounts")} className={sectionClass("accounts")}>
              {renderHeader(t("settings.accountsSectionTitle"))}

              <Card>
                <CardHeader>
                  <CardTitle>{t("settings.accountsCardTitle")}</CardTitle>
                  <CardDescription>{t("settings.accountsCardDesc")}</CardDescription>
                  <CardAction>
                    <div className="flex items-center gap-1">
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        onClick={() => void refresh()}
                        aria-label={t("settings.refreshAria")}
                        disabled={loading || refreshing}
                      >
                        <SpinIcon icon={RefreshCw} active={loading || refreshing} />
                      </Button>
                      <Button
                        type="button"
                        variant="default"
                        size="icon-sm"
                        onClick={() => setAddOpen(true)}
                        aria-label={t("settings.addAccountAria")}
                      >
                        <Plus />
                      </Button>
                    </div>
                  </CardAction>
                </CardHeader>
                <CardContent className="space-y-3">
                  {!helper && !loading && !refreshing && (
                    <div className="flex items-start gap-2 rounded-lg border border-git-modified/40 bg-git-modified/10 p-3 text-xs text-git-modified">
                      <AlertTriangle className="mt-0.5 size-4 shrink-0" />
                      <div>{t("settings.noCredentialHelper")}</div>
                    </div>
                  )}

                  {helper && (
                    <p className="text-xs text-muted-foreground">
                      {t("settings.credentialHelper")}
                      <code className="rounded bg-muted px-1 py-0.5">{helper}</code>
                    </p>
                  )}

                  {signedInAccounts.length === 0 ? (
                    <div className="rounded-lg border border-dashed border-border bg-background/40 p-6 text-center">
                      <p className="text-sm text-muted-foreground">
                        {loading
                          ? t("settings.accountsLoading")
                          : refreshing
                            ? t("settings.accountsRefreshing")
                            : t("settings.accountsEmpty")}
                      </p>
                    </div>
                  ) : (
                    <div className="space-y-2">
                      {signedInAccounts.map((account) => (
                        <GitAccountRow
                          key={account.id}
                          account={account}
                          onSignOut={signOut}
                          onRemoveCustom={account.builtin ? undefined : removeCustomHost}
                        />
                      ))}
                    </div>
                  )}
                </CardContent>
              </Card>
            </section>
          )}

          {shouldShowSection("updates") && (
            <section id="updates" ref={setRef("updates")} className={sectionClass("updates", "pb-6")}>
              {renderHeader(t("settings.updatesSectionTitle"))}
              <SettingGroup>
                <SettingRow label={t("settings.updatesCardTitle")} hint={t("settings.updatesCardDesc")}>
                  <Button type="button" variant="outline" size="sm" className="gap-2" disabled={checkingForUpdates} onClick={() => void handleUpdateCheck()}>
                    {checkingForUpdates && <SpinIcon icon={RefreshCw} active className="size-3.5" />}
                    {t("settings.checkUpdates")}
                  </Button>
                </SettingRow>
              </SettingGroup>
            </section>
          )}
        </div>
        </MountLater>
      </main>

      <AddGitAccount
        open={addOpen}
        onClose={() => setAddOpen(false)}
        onSignIn={signIn}
        onSignInViaCredentialManager={signInViaCredentialManager}
        onAddCustomHost={addCustomHost}
        existingHosts={signedInAccounts.map((a) => a.host)}
      />
    </div>
  );
}
