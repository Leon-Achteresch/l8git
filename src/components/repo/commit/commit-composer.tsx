import { flushCommitDrafts, useCommitMessagePrefs } from "@/lib/commit-message-prefs";
import { consumeCommitFocusRequest } from "@/lib/commit-focus";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Button } from "@/components/ui/button";
import {
  DropdownMenuCheckboxItem,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
} from "@/components/ui/dropdown-menu";
import {
  shortSigningKey,
  signingFormatLabel,
  type SigningInfo,
} from "@/lib/git-signing";
import { cn } from "@/lib/utils";
import { Loader2, Sparkles, X } from "lucide-react";
import { memo, useCallback, useEffect, useId, useRef, useState, type HTMLAttributes, type RefObject } from "react";
import { useTranslation } from "react-i18next";
import { SpinIcon } from "@/components/motion/kit";
import {
  splitCommitMessage,
  updateConventionalSubject,
  type CommitPreflightReason,
  type CommitType,
} from "@/lib/commit-message";
import {
  CoAuthorPreview,
  CommitCleanupNotes,
  CommitMessageHints,
  CommitTemplateItems,
  CommitTrailerEditor,
  CommitTypeItems,
  useCommitMessageEdits,
  useCommitMessageHints,
} from "./commit-message-guidance";
import { GIT_TONE } from "./git-tone";
import { MenuSubmenu, OverflowMenu } from "./overflow-menu";
import { RemovableChip } from "./removable-chip";

const AI_LANGUAGES = [
  { label: "English", short: "EN" },
  { label: "Deutsch", short: "DE" },
  { label: "Français", short: "FR" },
  { label: "Español", short: "ES" },
  { label: "Italiano", short: "IT" },
  { label: "Português", short: "PT" },
  { label: "中文", short: "ZH" },
  { label: "日本語", short: "JA" },
] as const;

const SUBJECT_LIMIT = 72;

function languageShort(lang: string): string {
  return (
    AI_LANGUAGES.find((l) => l.label.toLowerCase() === lang.toLowerCase())?.short ??
    lang.slice(0, 2).toUpperCase()
  );
}

type CommitMenuProps = {
  busy: boolean;
  amendMode: boolean;
  canAmend: boolean;
  canPush: boolean;
  canStash: boolean;
  canUndo: boolean;
  hasStagedFiles: boolean;
  aiReady: boolean;
  effectiveLanguage: string;
  repoAiLanguage: string | undefined;
  globalAiLanguage: string;
  onCommitAndPush: () => void;
  onGenerateAi: () => void;
  onSetLanguage: (lang: string | undefined) => void;
  onToggleAmend: () => void;
  onStash: () => void;
  onUndo: () => void;
  onSplitCommits?: () => void;
  onExportPatch?: (staged: boolean) => void;
  onApplyPatch?: () => void;
  onExplainIgnore: () => void;
};

type CommitComposerProps = Omit<CommitMenuProps, "busy" | "canPush" | "hasStagedFiles"> & {
  path: string;
  previewMessage?: string;
  setCommitError: (error: string | null) => void;
  onSubjectChange: (value: string) => void;
  onBodyChange: (value: string) => void;
  committing: boolean;
  draftsReady: boolean;
  amendHash?: string;
  amendMayBePublished: boolean;
  blockReason: CommitPreflightReason | null;
  commitAttempted: boolean;
  commitError: string | null;
  cleanTree: boolean;
  stageFirst: boolean;
  commitFiles: number;
  currentBranch: string | null;
  aiGenerating: boolean;
  stagedFiles: number;
  signingInfo: SigningInfo | null;
  onCommit: () => void;
};

const CommitMenu = memo(function CommitMenu({
  busy,
  amendMode,
  canAmend,
  canPush,
  canStash,
  canUndo,
  hasStagedFiles,
  aiReady,
  effectiveLanguage,
  repoAiLanguage,
  globalAiLanguage,
  type,
  breaking,
  hintCount,
  helpOpen,
  onCommitAndPush,
  onGenerateAi,
  onSetLanguage,
  onToggleAmend,
  onStash,
  onUndo,
  onSplitCommits,
  onExportPatch,
  onApplyPatch,
  onExplainIgnore,
  onSelectType,
  onSetBreaking,
  onAddTemplate,
  onSetHelpOpen,
  onCloseAutoFocus,
}: CommitMenuProps & {
  type: string | undefined;
  breaking: boolean;
  hintCount: number;
  helpOpen: boolean;
  onSelectType: (type: CommitType | null) => void;
  onSetBreaking: (breaking: boolean) => void;
  onAddTemplate: Parameters<typeof CommitTemplateItems>[0]["onSelect"];
  onSetHelpOpen: (open: boolean) => void;
  onCloseAutoFocus: (event: Event) => void;
}) {
  const { t } = useTranslation();
  return (
    <OverflowMenu label={t("commitPanel.commitOptions")} side="top" disabled={busy} onCloseAutoFocus={onCloseAutoFocus}>
      <DropdownMenuCheckboxItem checked={amendMode} disabled={!amendMode && !canAmend} onCheckedChange={onToggleAmend}>
        {t("commitPanel.amendTitle")}
      </DropdownMenuCheckboxItem>
      <DropdownMenuItem inset disabled={!canPush} onSelect={onCommitAndPush}>
        {t("commitPanel.commitAndPush")}
      </DropdownMenuItem>
      {onSplitCommits && (
        <DropdownMenuItem inset onSelect={onSplitCommits}>
          {t("commitSplit.menuEntry")}
        </DropdownMenuItem>
      )}
      <DropdownMenuItem inset disabled={!canStash} onSelect={onStash}>
        {t("commitPanel.stashTitle")}
      </DropdownMenuItem>
      {canUndo && (
        <DropdownMenuItem inset title={t("commitPanel.undoLastCommitTitle")} onSelect={onUndo}>
          {t("commitPanel.undoLastCommit")}
        </DropdownMenuItem>
      )}
      <DropdownMenuSeparator />
      <MenuSubmenu label={t("commitGuidance.conventionalTitle")} value={type}>
        <CommitTypeItems type={type} onSelect={onSelectType} />
      </MenuSubmenu>
      {type !== undefined && (
        <DropdownMenuCheckboxItem checked={breaking} title={t("commitGuidance.breakingHint")} onCheckedChange={onSetBreaking}>
          {t("commitGuidance.breaking")}
        </DropdownMenuCheckboxItem>
      )}
      <MenuSubmenu label={t("commitGuidance.structure")}>
        <CommitTemplateItems onSelect={onAddTemplate} />
      </MenuSubmenu>
      {!aiReady && (
        <DropdownMenuItem inset disabled={!hasStagedFiles} onSelect={onGenerateAi}>
          {t("commitPanel.aiTitle")}
        </DropdownMenuItem>
      )}
      <MenuSubmenu label={t("commitPanel.aiLanguageLabel")} value={languageShort(effectiveLanguage)}>
        <DropdownMenuRadioGroup value={repoAiLanguage ?? ""} onValueChange={(value) => onSetLanguage(value || undefined)}>
          <DropdownMenuRadioItem value="">
            {t("commitPanel.aiLanguageDefault", { lang: languageShort(globalAiLanguage) })}
          </DropdownMenuRadioItem>
          {AI_LANGUAGES.map(({ label }) => (
            <DropdownMenuRadioItem key={label} value={label}>{label}</DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </MenuSubmenu>
      <DropdownMenuCheckboxItem checked={helpOpen} onCheckedChange={onSetHelpOpen}>
        {t("commitGuidance.help")}
        {hintCount > 0 && (
          <span aria-hidden className="ml-auto pl-4 text-xs text-muted-foreground">
            {t("commitGuidance.hints", { count: hintCount })}
          </span>
        )}
      </DropdownMenuCheckboxItem>
      <DropdownMenuSeparator />
      {(onExportPatch || onApplyPatch) && (
        <MenuSubmenu label={t("patches.menu")}>
          {onExportPatch && (
            <>
              <DropdownMenuItem onSelect={() => onExportPatch(false)}>{t("patches.exportChanges")}</DropdownMenuItem>
              <DropdownMenuItem disabled={!hasStagedFiles} onSelect={() => onExportPatch(true)}>
                {t("patches.exportStaged")}
              </DropdownMenuItem>
            </>
          )}
          {onApplyPatch && <DropdownMenuItem onSelect={onApplyPatch}>{t("patches.applyMenu")}</DropdownMenuItem>}
        </MenuSubmenu>
      )}
      <DropdownMenuItem inset onSelect={onExplainIgnore}>{t("ignoreExplanation.title")}</DropdownMenuItem>
    </OverflowMenu>
  );
});

const CommitButton = memo(function CommitButton({
  label,
  title,
  files,
  committing,
  disabled,
  blocked,
  onCommit,
}: {
  label: string;
  title: string;
  files: number;
  committing: boolean;
  disabled: boolean;
  blocked: boolean;
  onCommit: () => void;
}) {
  return (
    <Button
      type="button"
      size="pill"
      variant={blocked ? "secondary" : "default"}
      disabled={disabled}
      aria-disabled={blocked || undefined}
      aria-busy={committing || undefined}
      aria-keyshortcuts="Meta+Enter Control+Enter"
      aria-label={label}
      title={title}
      onClick={onCommit}
      className={cn("h-9 max-w-72 text-[0.8125rem] shadow-none", blocked && "text-muted-foreground")}
    >
      {committing && <SpinIcon icon={Loader2} className="size-3.5" />}
      <span className="truncate">{label}</span>
      {files > 0 && (
        <span aria-hidden className="rounded-full bg-primary-foreground/15 px-1.5 text-xs">{files}</span>
      )}
    </Button>
  );
});

const SigningChip = memo(function SigningChip({ info }: { info: SigningInfo }) {
  const { t } = useTranslation();
  const format = signingFormatLabel(info.format);
  const key = shortSigningKey(info.signingKey);
  const missing = info.toolAvailable ? "" : t("commitPanel.signingToolMissing", { program: info.program });
  return (
    <RemovableChip
      label={missing || t("commitPanel.signingBadge", { format })}
      warning={!!missing}
      title={[t("commitPanel.signingTooltip", { format }), key && t("commitPanel.signingKeyTooltip", { key }), missing]
        .filter(Boolean)
        .join("\n")}
    />
  );
});

function MessageHelp({ ref, title, onClose, children }: HTMLAttributes<HTMLElement> & {
  ref: RefObject<HTMLElement | null>;
  title: string;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  return (
    <section
      ref={ref}
      tabIndex={-1}
      aria-label={title}
      className="max-h-[40vh] space-y-2 overflow-y-auto border-b border-border/60 px-3 pb-3 pt-1.5 text-xs outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring"
    >
      <div className="flex items-center justify-between">
        <h3 className="font-medium">{title}</h3>
        <Button type="button" variant="subtle" size="icon-sm" onClick={onClose} aria-label={t("common.close")} title={t("common.close")}>
          <X aria-hidden />
        </Button>
      </div>
      {children}
    </section>
  );
}

export const CommitComposer = memo(function CommitComposer({
  path,
  previewMessage,
  setCommitError,
  onSubjectChange,
  onBodyChange,
  committing,
  draftsReady,
  amendMode,
  amendHash,
  amendMayBePublished,
  blockReason,
  commitAttempted,
  commitError,
  cleanTree,
  stageFirst,
  commitFiles,
  currentBranch,
  aiGenerating,
  aiReady,
  stagedFiles,
  signingInfo,
  onCommit,
  onGenerateAi,
  onToggleAmend,
  ...menu
}: CommitComposerProps) {
  const { t } = useTranslation();
  const message = useCommitMessagePrefs((s) => previewMessage ?? s.drafts[path]?.message ?? "");
  const helpOpen = useCommitMessagePrefs((s) => s.guidanceExpanded);
  const setHelpOpen = useCommitMessagePrefs((s) => s.setGuidanceExpanded);
  const { subject, body } = splitCommitMessage(message);
  const subjectLength = Array.from(subject).length;
  const hints = useCommitMessageHints({ subject, body });
  const { selectType, setBreaking, addTemplate } = useCommitMessageEdits({ subject, body, onSubjectChange, onBodyChange });
  const conventional = hints.conventional;

  const [bodyOpen, setBodyOpen] = useState(false);
  const [typePicked, setTypePicked] = useState(false);
  const bodyRef = useRef<HTMLTextAreaElement>(null);
  const subjectRef = useRef<HTMLInputElement>(null);
  const helpRef = useRef<HTMLElement>(null);
  const focusAfterMenuRef = useRef<RefObject<HTMLElement | null> | null>(null);
  const hintId = useId();
  const showBody = bodyOpen || body.trim().length > 0;
  const busy = committing || aiGenerating || !draftsReady;

  useEffect(() => setCommitError(null), [message, setCommitError]);
  useEffect(() => flushCommitDrafts, []);
  useEffect(() => {
    if (consumeCommitFocusRequest()) subjectRef.current?.focus();
  }, []);
  useEffect(() => {
    if (bodyOpen) bodyRef.current?.focus();
  }, [bodyOpen]);
  useEffect(() => {
    if (!conventional) setTypePicked(false);
  }, [conventional]);

  const pickType = useCallback((type: CommitType | null) => {
    setTypePicked(type !== null);
    selectType(type);
    focusAfterMenuRef.current = subjectRef;
  }, [selectType]);
  const pickTemplate = useCallback((kind: Parameters<typeof addTemplate>[0]) => {
    addTemplate(kind);
    focusAfterMenuRef.current = bodyRef;
  }, [addTemplate]);
  const toggleHelp = useCallback((open: boolean) => {
    setHelpOpen(open);
    if (open) focusAfterMenuRef.current = helpRef;
  }, [setHelpOpen]);
  const onMenuCloseAutoFocus = useCallback((event: Event) => {
    const target = focusAfterMenuRef.current?.current;
    focusAfterMenuRef.current = null;
    if (!target) return;
    event.preventDefault();
    target.focus();
  }, []);
  const submit = useCallback(() => {
    flushCommitDrafts();
    onCommit();
  }, [onCommit]);

  const reason = blockReason &&
    t(blockReason === "emptyIndex" && cleanTree ? "commitPanel.cleanTitle" : `commitGuidance.preflight.${blockReason}`);
  const hint = commitAttempted && reason
    ? reason
    : subjectLength > SUBJECT_LIMIT ? t("commitGuidance.insights.longSubject", { count: subjectLength }) : null;
  const commitTo = t("commitPanel.commitTo", { branch: currentBranch ?? "…" });
  const label = amendMode ? t("common.amend") : stageFirst ? t("commitPanel.stageAllAndCommit") : commitTo;
  const shortcut = /Mac|iPhone|iPad/.test(navigator.userAgent) ? "⌘↵" : "Ctrl+Enter";
  const filesLabel = t("commitPanel.stagedSummary", { count: stagedFiles, unit: t(stagedFiles === 1 ? "common.file" : "common.files") });
  const picked = typePicked ? conventional : null;

  return (
    <div onBlur={flushCommitDrafts}>
      {helpOpen && (
        <MessageHelp ref={helpRef} title={t("commitGuidance.help")} onClose={() => setHelpOpen(false)}>
          <CommitMessageHints hints={hints} subject={subject} />
          <CommitTrailerEditor body={body} disabled={busy} onBodyChange={onBodyChange} />
          <CoAuthorPreview
            lines={hints.coAuthors}
            disabled={busy}
            onEdit={({ field, start, text }) => {
              const input = field === "subject" ? subjectRef.current : bodyRef.current;
              input?.focus();
              input?.setSelectionRange(start, start + text.length);
            }}
          />
          <CommitCleanupNotes />
        </MessageHelp>
      )}

      <div className="flex flex-col gap-2 px-3 py-2.5">
        {(picked || amendMode || signingInfo?.commitSign) && (
          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
            {picked && (
              <>
                <RemovableChip label={picked.type} disabled={busy} onRemove={() => selectType(null)} />
                <Input
                  inputSize="xs"
                  value={picked.scope}
                  onChange={(event) => onSubjectChange(updateConventionalSubject(subject, { scope: event.target.value }))}
                  disabled={busy}
                  aria-label={t("commitGuidance.scope")}
                  placeholder={t("commitGuidance.scope")}
                  className="w-32 rounded-full bg-transparent px-2.5 shadow-none"
                />
                {picked.breaking && (
                  <RemovableChip
                    label={t("commitGuidance.breaking")}
                    title={t("commitGuidance.breakingHint")}
                    warning
                    disabled={busy}
                    onRemove={() => setBreaking(false)}
                  />
                )}
              </>
            )}
            {amendMode && (
              <RemovableChip
                label={[t("commitPanel.amendBanner"), amendHash?.slice(0, 8), amendMayBePublished && t("commitGuidance.mayBePublished")]
                  .filter(Boolean)
                  .join(" · ")}
                warning={amendMayBePublished}
                disabled={busy}
                onRemove={onToggleAmend}
              />
            )}
            {signingInfo?.commitSign && <SigningChip info={signingInfo} />}
          </div>
        )}

        {commitError ? (
          <p id={hintId} role="alert" className="whitespace-pre-wrap break-words text-xs text-destructive">{commitError}</p>
        ) : hint ? (
          <p id={hintId} role="status" className={cn("text-xs", GIT_TONE.modified)}>{hint}</p>
        ) : null}

        <div className="flex flex-wrap items-end justify-end gap-2">
          <div className="min-w-0 flex-1 basis-[32rem] rounded-lg border border-border bg-background focus-within:border-ring">
            <div className="flex h-[2.125rem] items-center gap-1 pl-3 pr-1">
              <Input
                ref={subjectRef}
                data-commit-message-input=""
                variant="bare"
                value={subject}
                onChange={(event) => onSubjectChange(event.target.value)}
                readOnly={busy}
                onKeyDown={(event) => {
                  if (event.key !== "Enter" || event.nativeEvent.isComposing || event.altKey || event.shiftKey || event.metaKey || event.ctrlKey) return;
                  event.preventDefault();
                  setBodyOpen(true);
                  bodyRef.current?.focus();
                }}
                onPaste={(event) => {
                  const pasted = event.clipboardData.getData("text");
                  if (busy || !/[\r\n]/.test(pasted)) return;
                  event.preventDefault();
                  const parts = splitCommitMessage(pasted);
                  const start = event.currentTarget.selectionStart ?? subject.length;
                  const end = event.currentTarget.selectionEnd ?? start;
                  onSubjectChange(`${subject.slice(0, start)}${parts.subject}${subject.slice(end)}`);
                  if (parts.body) onBodyChange(body ? `${parts.body}\n\n${body}` : parts.body);
                  const caret = start + parts.subject.length;
                  requestAnimationFrame(() => subjectRef.current?.setSelectionRange(caret, caret));
                }}
                aria-keyshortcuts="Meta+Enter Control+Enter"
                aria-label={t("commitPanel.messageLabel")}
                aria-describedby={commitError || hint ? hintId : undefined}
                placeholder={t("commitPanel.messagePlaceholder")}
                className="min-w-0 flex-1 text-[0.8125rem] font-medium placeholder:font-normal"
              />
              {!showBody && subject.trim() && (
                <Button type="button" variant="subtle" size="xs" className="rounded-full" disabled={busy} onClick={() => setBodyOpen(true)}>
                  {t("commitPanel.addDescription")}
                </Button>
              )}
              {aiReady && (
                <Button
                  type="button"
                  variant="subtle"
                  size="icon-sm"
                  title={t("commitPanel.aiTitle")}
                  aria-label={t("commitPanel.aiAria")}
                  aria-busy={aiGenerating || undefined}
                  disabled={stagedFiles === 0 || busy}
                  onClick={onGenerateAi}
                >
                  {aiGenerating ? <SpinIcon icon={Loader2} className="size-3.5" /> : <Sparkles className="size-3.5" />}
                </Button>
              )}
            </div>
            {showBody && (
              <Textarea
                ref={bodyRef}
                value={body}
                onChange={(event) => onBodyChange(event.target.value)}
                readOnly={busy}
                aria-label={t("commitPanel.bodyLabel")}
                onFocus={() => setBodyOpen(true)}
                onBlur={() => {
                  if (!body.trim()) setBodyOpen(false);
                }}
                placeholder={t("commitPanel.bodyPlaceholder")}
                rows={2}
                className="max-h-[min(28vh,14rem)] min-h-14 resize-none overflow-y-auto rounded-none border-0 border-t border-border/60 bg-transparent px-3 text-[0.8125rem] leading-relaxed focus-visible:border-border/60 focus-visible:ring-0 md:text-[0.8125rem] dark:bg-transparent"
              />
            )}
          </div>
          <div className="flex min-w-0 items-center gap-1.5">
            <CommitMenu
              {...menu}
              busy={busy}
              amendMode={amendMode}
              aiReady={aiReady}
              canPush={blockReason === null && !stageFirst && !amendMayBePublished}
              hasStagedFiles={stagedFiles > 0}
              type={conventional?.type}
              breaking={!!conventional?.breaking}
              hintCount={hints.count}
              helpOpen={helpOpen}
              onGenerateAi={onGenerateAi}
              onToggleAmend={onToggleAmend}
              onSelectType={pickType}
              onSetBreaking={setBreaking}
              onAddTemplate={pickTemplate}
              onSetHelpOpen={toggleHelp}
              onCloseAutoFocus={onMenuCloseAutoFocus}
            />
            <CommitButton
              label={label}
              title={reason ?? [`${commitTo} (${shortcut})`, stagedFiles > 0 && filesLabel].filter(Boolean).join("\n")}
              files={commitFiles}
              committing={committing}
              disabled={busy}
              blocked={blockReason !== null && blockReason !== "missingSubject"}
              onCommit={submit}
            />
          </div>
        </div>
      </div>
    </div>
  );
});
