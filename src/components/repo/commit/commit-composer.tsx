import { flushCommitDrafts, useCommitMessagePrefs } from "@/lib/commit-message-prefs";
import { consumeCommitFocusRequest } from "@/lib/commit-focus";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  shortSigningKey,
  signingFormatLabel,
  type SigningInfo,
} from "@/lib/git-signing";
import { cn } from "@/lib/utils";
import {
  Archive,
  Check,
  ChevronDown,
  FileDiff,
  FileDown,
  Search,
  Loader2,
  Pencil,
  Plus,
  ShieldCheck,
  Sparkles,
  Split,
  Undo2,
} from "lucide-react";
import { AnimatePresence, LayoutGroup, m } from "motion/react";
import { memo, useCallback, useEffect, useRef, useState, type KeyboardEvent } from "react";
import { useTranslation } from "react-i18next";
import { SpinIcon } from "@/components/motion/kit";
import { CommitMessageGuidance } from "./commit-message-guidance";
import { splitCommitMessage, type CommitPreflightReason } from "@/lib/commit-message";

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

function languageShort(lang: string): string {
  return (
    AI_LANGUAGES.find((l) => l.label.toLowerCase() === lang.toLowerCase())?.short ??
    lang.slice(0, 2).toUpperCase()
  );
}

const spring = { type: "spring" as const, stiffness: 460, damping: 34, mass: 0.42 };

type CommitComposerProps = {
  path: string;
  previewMessage?: string;
  setCommitError: (error: string | null) => void;
  onSubjectChange: (value: string) => void;
  onBodyChange: (value: string) => void;
  canCommit: boolean;
  committing: boolean;
  draftsReady: boolean;
  amendMode: boolean;
  amendHash?: string;
  amendMayBePublished: boolean;
  canAmend: boolean;
  preflightReason: CommitPreflightReason | null;
  commitError: string | null;
  currentBranch: string | null;
  canStash: boolean;
  aiGenerating: boolean;
  stagedFiles: number;
  effectiveLanguage: string;
  repoAiLanguage: string | undefined;
  globalAiLanguage: string;
  canUndo: boolean;
  signingInfo: SigningInfo | null;
  onCommit: () => void;
  onGenerateAi: () => void;
  onSetLanguage: (lang: string | undefined) => void;
  onToggleAmend: () => void;
  onStash: () => void;
  onUndo: () => void;
  onSplitCommits?: () => void;
  onExportPatch?: (staged: boolean) => void;
  onApplyPatch?: () => void;
  onExplainIgnore?: () => void;
};

const AiControls = memo(function AiControls({
  effectiveLanguage,
  repoAiLanguage,
  globalAiLanguage,
  aiGenerating,
  disabled,
  onGenerateAi,
  onSetLanguage,
}: Pick<
  CommitComposerProps,
  "effectiveLanguage" | "repoAiLanguage" | "globalAiLanguage" | "aiGenerating" | "onGenerateAi" | "onSetLanguage"
> & { disabled: boolean }) {
  const { t } = useTranslation();
  return (
    <div className="flex shrink-0 items-center gap-0.5 pt-0.5">
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="xs"
            title={t("commitPanel.aiLanguageTitle")}
            className={cn(
              "font-mono tabular-nums",
              repoAiLanguage ? "opacity-100" : "opacity-40 hover:opacity-100",
            )}
          >
            {languageShort(effectiveLanguage)}
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" side="top">
          <DropdownMenuLabel>{t("commitPanel.aiLanguageLabel")}</DropdownMenuLabel>
          <DropdownMenuSeparator />
          <DropdownMenuItem
            onClick={() => onSetLanguage(undefined)}
            className={!repoAiLanguage ? "font-medium" : ""}
          >
            {t("commitPanel.aiLanguageDefault", {
              lang: languageShort(globalAiLanguage),
            })}
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          {AI_LANGUAGES.map(({ label, short }) => (
            <DropdownMenuItem
              key={label}
              onClick={() => onSetLanguage(label)}
              className={repoAiLanguage === label ? "font-medium" : ""}
            >
              <span className="w-7 text-muted-foreground">{short}</span>
              {label}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>

      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        title={t("commitPanel.aiTitle")}
        aria-label={t("commitPanel.aiAria")}
        disabled={disabled}
        onClick={onGenerateAi}
      >
        <AnimatePresence mode="wait" initial={false}>
          {aiGenerating ? (
            <m.span
              key="spin"
              initial={{ opacity: 0, scale: 0.7, rotate: -40 }}
              animate={{ opacity: 1, scale: 1, rotate: 0 }}
              exit={{ opacity: 0, scale: 0.7, rotate: 40 }}
              transition={{ duration: 0.15 }}
              className="flex"
            >
              <SpinIcon icon={Loader2} className="size-3.5" />
            </m.span>
          ) : (
            <m.span
              key="spark"
              initial={{ opacity: 0, scale: 0.7 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.7 }}
              transition={{ duration: 0.15 }}
              className="flex"
            >
              <Sparkles className="size-3.5" />
            </m.span>
          )}
        </AnimatePresence>
      </Button>
    </div>
  );
});

const CommitBadges = memo(function CommitBadges({
  stagedFiles,
  signingInfo,
}: Pick<CommitComposerProps, "stagedFiles" | "signingInfo">) {
  const { t } = useTranslation();
  const signingActive = !!signingInfo?.commitSign;
  const signingFormat = signingActive ? signingFormatLabel(signingInfo?.format) : "";
  const signingKey = shortSigningKey(signingInfo?.signingKey);
  const signingTitle = signingActive
    ? [
        t("commitPanel.signingTooltip", { format: signingFormat }),
        signingKey ? t("commitPanel.signingKeyTooltip", { key: signingKey }) : "",
        signingInfo && !signingInfo.toolAvailable
          ? t("commitPanel.signingToolMissing", { program: signingInfo.program })
          : "",
      ]
        .filter(Boolean)
        .join("\n")
    : "";

  return (
    <>
      <AnimatePresence initial={false}>
        {stagedFiles > 0 && (
          <m.span
            key="staged"
            initial={{ opacity: 0, scale: 0.85, x: -6 }}
            animate={{ opacity: 1, scale: 1, x: 0 }}
            exit={{ opacity: 0, scale: 0.85, x: -6 }}
            transition={spring}
            className="truncate rounded-full bg-muted/70 px-2 py-0.5 text-[0.625rem] font-medium tabular-nums text-muted-foreground"
            title={t("commitGuidance.stagedOnly")}
          >
            {t("commitPanel.stagedSummary", {
              count: stagedFiles,
              unit: stagedFiles === 1 ? t("common.file") : t("common.files"),
            })}
          </m.span>
        )}
      </AnimatePresence>

      <AnimatePresence initial={false}>
        {signingActive && (
          <m.span
            key="signing"
            initial={{ opacity: 0, scale: 0.85 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={{ opacity: 0, scale: 0.85 }}
            transition={spring}
            title={signingTitle}
            aria-label={signingTitle}
            className={cn(
              "inline-flex shrink-0 items-center gap-1 rounded-full px-1.5 py-0.5 text-[0.625rem] font-medium",
              signingInfo?.toolAvailable
                ? "bg-git-added/10 text-git-added"
                : "bg-git-modified/10 text-git-modified",
            )}
          >
            <ShieldCheck className="size-3" aria-hidden />
            {t("commitPanel.signingBadge", { format: signingFormat })}
          </m.span>
        )}
      </AnimatePresence>
    </>
  );
});

const CommitActions = memo(function CommitActions({
  canCommit,
  committing,
  busy,
  amendMode,
  canAmend,
  canStash,
  canUndo,
  currentBranch,
  preflightReason,
  hasStagedFiles,
  onCommit,
  onToggleAmend,
  onStash,
  onUndo,
  onSplitCommits,
  onExportPatch,
  onApplyPatch,
  onExplainIgnore,
}: Pick<
  CommitComposerProps,
  | "canCommit"
  | "committing"
  | "amendMode"
  | "canAmend"
  | "canStash"
  | "canUndo"
  | "currentBranch"
  | "preflightReason"
  | "onCommit"
  | "onToggleAmend"
  | "onStash"
  | "onUndo"
  | "onSplitCommits"
  | "onExportPatch"
  | "onApplyPatch"
  | "onExplainIgnore"
> & { busy: boolean; hasStagedFiles: boolean }) {
  const { t } = useTranslation();
  const shortcut = /Mac|iPhone|iPad/.test(navigator.userAgent) ? "⌘↵" : "Ctrl+Enter";
  const commitLabel = committing
    ? amendMode
      ? t("commitPanel.amendTitle")
      : t("commitPanel.commitTitle")
    : amendMode
      ? t("common.amend")
      : t("commitPanel.commitTo", { branch: currentBranch ?? "…" });

  return (
    <>
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        title={t("commitPanel.stashTitle")}
        aria-label={t("commitPanel.stashAria")}
        disabled={!canStash || busy}
        onClick={onStash}
      >
        <Archive />
      </Button>

      <div className="flex items-stretch">
        <m.button
          type="button"
          whileTap={canCommit && !committing ? { scale: 0.97 } : undefined}
          transition={spring}
          onClick={onCommit}
          disabled={!canCommit || committing}
          aria-label={commitLabel}
          aria-busy={committing || undefined}
          aria-keyshortcuts="Meta+Enter Control+Enter"
          title={
            committing
              ? commitLabel
              : !canCommit
                ? preflightReason ? t(`commitGuidance.preflight.${preflightReason}`) : t("commitPanel.commitDisabledHint")
                : `${commitLabel} (${shortcut})`
          }
          className={cn(
            "relative flex h-8 max-w-[220px] cursor-pointer items-center justify-center gap-1.5 overflow-hidden rounded-l-xl px-3 text-[0.78125rem] font-medium transition-all duration-150 outline-none focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:ring-offset-1 disabled:cursor-not-allowed",
            amendMode
              ? "bg-git-modified text-white hover:bg-git-modified disabled:bg-git-modified/50"
              : canCommit
                ? "bg-primary text-primary-foreground shadow-xs hover:bg-primary/90"
                : "bg-muted text-muted-foreground",
          )}
        >
          <AnimatePresence mode="wait" initial={false}>
            <m.span
              key={commitLabel}
              initial={{ y: 10, opacity: 0, filter: "blur(4px)" }}
              animate={{ y: 0, opacity: 1, filter: "blur(0px)" }}
              exit={{ y: -10, opacity: 0, filter: "blur(4px)" }}
              transition={{ duration: 0.16, ease: [0.22, 1, 0.36, 1] }}
              className="flex items-center gap-1.5 truncate"
            >
              {committing && <SpinIcon icon={Loader2} className="size-3.5 shrink-0" />}
              <span className="truncate">{commitLabel}</span>
              {!committing && <kbd className="ml-1 shrink-0 text-[0.625rem] font-normal opacity-60">{shortcut}</kbd>}
            </m.span>
          </AnimatePresence>
        </m.button>

        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              variant={amendMode ? "default" : canCommit ? "default" : "secondary"}
              size="icon"
              aria-label={t("commitPanel.commitOptions", { defaultValue: "Commit options" })}
              disabled={busy}
              className={cn(
                "h-8 w-7 shrink-0 rounded-l-none rounded-r-xl border-0 border-l",
                amendMode
                  ? "border-git-modified/40 bg-git-modified text-white hover:bg-git-modified"
                  : canCommit
                    ? "border-primary-foreground/15 bg-primary text-primary-foreground hover:bg-primary/90"
                    : "border-border/40",
              )}
            >
              <ChevronDown className="size-3.5" aria-hidden />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" side="top">
            {onExplainIgnore && (
              <DropdownMenuItem onClick={onExplainIgnore}>
                <Search className="size-3.5" />
                {t("ignoreExplanation.title")}
              </DropdownMenuItem>
            )}
            <DropdownMenuItem onClick={onToggleAmend} disabled={!amendMode && !canAmend}>
              <Pencil className="size-3.5" />
              {t("common.amend")}
              {amendMode && <Check className="ml-auto size-3.5 text-primary" />}
            </DropdownMenuItem>
            {onSplitCommits && (
              <DropdownMenuItem onClick={onSplitCommits}>
                <Split className="size-3.5" />
                {t("commitSplit.menuEntry")}
              </DropdownMenuItem>
            )}
            {canUndo && (
              <DropdownMenuItem onClick={onUndo}>
                <Undo2 className="size-3.5" />
                {t("commitPanel.undoLastCommit")}
              </DropdownMenuItem>
            )}
            {(onExportPatch || onApplyPatch) && <DropdownMenuSeparator />}
            {onExportPatch && (
              <>
                <DropdownMenuItem onClick={() => onExportPatch(false)}>
                  <FileDown className="size-3.5" />
                  {t("patches.exportChanges")}
                </DropdownMenuItem>
                <DropdownMenuItem onClick={() => onExportPatch(true)} disabled={!hasStagedFiles}>
                  <FileDown className="size-3.5" />
                  {t("patches.exportStaged")}
                </DropdownMenuItem>
              </>
            )}
            {onApplyPatch && (
              <DropdownMenuItem onClick={onApplyPatch}>
                <FileDiff className="size-3.5" />
                {t("patches.applyMenu")}
              </DropdownMenuItem>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </>
  );
});

export const CommitComposer = memo(function CommitComposer({
  path,
  previewMessage,
  setCommitError,
  onSubjectChange,
  onBodyChange,
  canCommit,
  committing,
  draftsReady,
  amendMode,
  amendHash,
  amendMayBePublished,
  canAmend,
  preflightReason,
  commitError,
  currentBranch,
  canStash,
  aiGenerating,
  stagedFiles,
  effectiveLanguage,
  repoAiLanguage,
  globalAiLanguage,
  canUndo,
  signingInfo,
  onCommit,
  onGenerateAi,
  onSetLanguage,
  onToggleAmend,
  onStash,
  onUndo,
  onSplitCommits,
  onExportPatch,
  onApplyPatch,
  onExplainIgnore,
}: CommitComposerProps) {
  const { t } = useTranslation();
  const message = useCommitMessagePrefs(s => previewMessage ?? s.drafts[path]?.message ?? "");
  const { subject, body } = splitCommitMessage(message);
  const subjectLen = Array.from(subject).length;
  useEffect(() => setCommitError(null), [message, setCommitError]);
  const [focused, setFocused] = useState(false);
  const [bodyOpen, setBodyOpen] = useState(false);
  const bodyRef = useRef<HTMLTextAreaElement>(null);
  const subjectRef = useRef<HTMLInputElement>(null);
  useEffect(() => flushCommitDrafts, []);
  useEffect(() => {
    if (!consumeCommitFocusRequest()) return;
    subjectRef.current?.focus();
  }, []);
  const showBody = bodyOpen || body.trim().length > 0;
  const busy = committing || aiGenerating || !draftsReady;

  useEffect(() => {
    if (bodyOpen) bodyRef.current?.focus();
  }, [bodyOpen]);

  const subjectTone =
    subjectLen > 72 ? "over" : subjectLen > 60 ? "warn" : subjectLen > 0 ? "ok" : "idle";

  const submit = useCallback(() => {
    flushCommitDrafts();
    onCommit();
  }, [onCommit]);

  const onKeyCommit = (e: KeyboardEvent) => {
    if (e.defaultPrevented || e.nativeEvent.isComposing) return;
    if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
      e.preventDefault();
      if (canCommit && !busy) submit();
    }
  };

  return (
    <LayoutGroup id="commit-composer">
      <m.div
        transition={spring}
        onKeyDown={onKeyCommit}
        onBlur={flushCommitDrafts}
        className={cn(
          "mx-2 mb-2 mt-1 overflow-hidden rounded-2xl border bg-background/80 shadow-[0_1px_0_rgba(255,255,255,0.04)_inset,0_8px_24px_-12px_rgba(0,0,0,0.35)] transition-[border-color,box-shadow] duration-300",
          focused
            ? "border-ring/50 shadow-[0_1px_0_rgba(255,255,255,0.06)_inset,0_10px_28px_-10px_rgba(0,0,0,0.4)]"
            : "border-border/50",
          amendMode && "border-git-modified/40",
        )}
      >
        <AnimatePresence initial={false}>
          {amendMode && (
            <m.div
              key="amend-banner"
              initial={{ height: 0, opacity: 0 }}
              animate={{ height: "auto", opacity: 1 }}
              exit={{ height: 0, opacity: 0 }}
              transition={spring}
              className="overflow-hidden"
            >
              <div
                role="status"
                className="flex items-center gap-2 bg-git-modified/10 px-3 py-1.5 text-[0.6875rem] font-medium text-git-modified"
              >
                <Pencil className="size-3 shrink-0" aria-hidden />
                <span className="min-w-0 flex-1 truncate">
                  {t("commitPanel.amendBanner")}
                  {amendHash && <span className="ml-1.5 font-mono opacity-70">{amendHash.slice(0, 8)}</span>}
                  {amendMayBePublished && <span className="ml-1.5">· {t("commitGuidance.mayBePublished")}</span>}
                </span>
                <Button type="button" size="xs" variant="ghost" disabled={busy} onClick={onToggleAmend}>
                  {t("common.cancel")}
                </Button>
              </div>
            </m.div>
          )}
        </AnimatePresence>

        <div className="flex items-start gap-1 px-2.5 pt-2.5">
          <Input
            ref={subjectRef}
            data-commit-message-input=""
            variant="bare"
            value={subject}
            onChange={(e) => onSubjectChange(e.target.value)}
            readOnly={busy}
            onKeyDown={(event) => {
              onKeyCommit(event);
              if (!event.defaultPrevented && event.key === "Enter" && !event.nativeEvent.isComposing && !event.altKey && !event.shiftKey) {
                event.preventDefault();
                setBodyOpen(true);
                bodyRef.current?.focus();
              }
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
            aria-label={t("commitPanel.messageLabel", { defaultValue: "Commit message" })}
            onFocus={() => setFocused(true)}
            onBlur={() => setFocused(false)}
            placeholder={t("commitPanel.messagePlaceholder")}
            className="flex-1 py-1 text-[0.8125rem] font-medium leading-snug tracking-tight placeholder:font-normal"
          />

          <AiControls
            effectiveLanguage={effectiveLanguage}
            repoAiLanguage={repoAiLanguage}
            globalAiLanguage={globalAiLanguage}
            aiGenerating={aiGenerating}
            disabled={stagedFiles === 0 || busy}
            onGenerateAi={onGenerateAi}
            onSetLanguage={onSetLanguage}
          />
        </div>

        <AnimatePresence initial={false} mode="popLayout">
          {showBody ? (
            <m.div
              key="body"
              initial={{ height: 0, opacity: 0 }}
              animate={{ height: "auto", opacity: 1 }}
              exit={{ height: 0, opacity: 0 }}
              transition={spring}
              className="overflow-hidden"
            >
              <div className="mx-2.5 mt-1 border-t border-border/40" />
              <Textarea
                ref={bodyRef}
                value={body}
                onChange={(e) => onBodyChange(e.target.value)}
                readOnly={busy}
                onKeyDown={onKeyCommit}
                aria-label={t("commitPanel.bodyLabel", { defaultValue: "Extended description" })}
                onFocus={() => {
                  setFocused(true);
                  setBodyOpen(true);
                }}
                onBlur={() => {
                  setFocused(false);
                  if (!body.trim()) setBodyOpen(false);
                }}
                placeholder={t("commitPanel.bodyPlaceholder")}
                rows={2}
                className="max-h-[min(28vh,14rem)] resize-none overflow-y-auto border-0 bg-transparent px-2.5 py-2 text-[0.78125rem] leading-relaxed shadow-none focus-visible:ring-0"
              />
            </m.div>
          ) : (
            <m.div
              key="body-toggle"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.12 }}
              className="px-2.5 pb-0.5"
            >
              <Button
                type="button"
                variant="ghost"
                size="xs"
                onClick={() => setBodyOpen(true)}
                disabled={busy}
                title={t("commitGuidance.descriptionShortcut")}
              >
                <Plus />
                {t("commitPanel.addDescription")}
              </Button>
            </m.div>
          )}
        </AnimatePresence>

        <CommitMessageGuidance
          subject={subject}
          body={body}
          onSubjectChange={onSubjectChange}
          onBodyChange={onBodyChange}
          onEditCoAuthor={({ field, start, text }) => {
            const input = field === "subject" ? subjectRef.current : bodyRef.current;
            input?.focus();
            input?.setSelectionRange(start, start + text.length);
          }}
          disabled={busy}
        />

        {commitError ? (
          <p role="alert" className="mx-2.5 mb-2 rounded-md bg-destructive/10 px-2 py-1.5 text-xs text-destructive">{commitError}</p>
        ) : preflightReason ? (
          <p className="px-3 pb-2 text-[0.6875rem] text-muted-foreground">{t(`commitGuidance.preflight.${preflightReason}`)}</p>
        ) : null}

        {signingInfo?.commitSign && !signingInfo.toolAvailable ? (
          <p className="px-3 pb-2 text-[0.6875rem] text-git-modified">{t("commitPanel.signingToolMissing", { program: signingInfo.program })}</p>
        ) : null}

        <m.div
          className="flex flex-wrap items-center gap-2 border-t border-border/40 px-2.5 py-2"
        >
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <CommitBadges stagedFiles={stagedFiles} signingInfo={signingInfo} />

            <AnimatePresence initial={false}>
              {subjectLen > 0 && (
                <m.span
                  key="chars"
                  initial={{ opacity: 0, scale: 0.8 }}
                  animate={{ opacity: 1, scale: 1 }}
                  exit={{ opacity: 0, scale: 0.8 }}
                  transition={spring}
                  className={cn(
                    "font-mono text-[0.625rem] tabular-nums transition-colors duration-200",
                    subjectTone === "over" && "text-destructive",
                    subjectTone === "warn" && "text-git-modified",
                    subjectTone === "ok" && "text-muted-foreground/45",
                  )}
                  title={t("commitGuidance.subjectCount", { count: subjectLen })}
                >
                  {subjectLen}/72
                </m.span>
              )}
            </AnimatePresence>
          </div>

          <CommitActions
            canCommit={canCommit}
            committing={committing}
            busy={busy}
            amendMode={amendMode}
            canAmend={canAmend}
            canStash={canStash}
            canUndo={canUndo}
            currentBranch={currentBranch}
            preflightReason={preflightReason}
            hasStagedFiles={stagedFiles > 0}
            onCommit={submit}
            onToggleAmend={onToggleAmend}
            onStash={onStash}
            onUndo={onUndo}
            onSplitCommits={onSplitCommits}
            onExportPatch={onExportPatch}
            onApplyPatch={onApplyPatch}
            onExplainIgnore={onExplainIgnore}
          />
        </m.div>
      </m.div>
    </LayoutGroup>
  );
});
