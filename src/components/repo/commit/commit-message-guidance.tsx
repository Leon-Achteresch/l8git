import { useCallback, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Check, ChevronDown, ChevronUp, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel,
  DropdownMenuSeparator, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  COMMIT_TYPES, addCommitBodyTemplate, addCommitTrailer, inspectCommitMessage,
  readConventionalSubject, updateConventionalSubject, type CommitType,
} from "@/lib/commit-message";
import { inspectCoAuthorDraft, type CoAuthorDraftLine } from "@/lib/commit-trailers";
import { cn } from "@/lib/utils";
import { GIT_TONE } from "./git-tone";

const BODY_TEMPLATES = ["summary", "behavior", "breaking"] as const;
type BodyTemplate = (typeof BODY_TEMPLATES)[number];

type MessageDraft = { subject: string; body: string };
type MessageEditors = { onSubjectChange: (subject: string) => void; onBodyChange: (body: string) => void };

export function useCommitMessageEdits({ subject, body, onSubjectChange, onBodyChange }: MessageDraft & MessageEditors) {
  const { t } = useTranslation();
  const latest = useRef({ subject, body });
  useLayoutEffect(() => {
    latest.current = { subject, body };
  });
  const selectType = useCallback(
    (type: CommitType | null) => onSubjectChange(updateConventionalSubject(latest.current.subject, { type })),
    [onSubjectChange],
  );
  const setBreaking = useCallback(
    (breaking: boolean) => onSubjectChange(updateConventionalSubject(latest.current.subject, { breaking })),
    [onSubjectChange],
  );
  const addTemplate = useCallback(
    (kind: BodyTemplate) => {
      const current = latest.current;
      onBodyChange(addCommitBodyTemplate(current.body, t(`commitGuidance.templates.${kind}.body`)));
      if (kind === "breaking" && readConventionalSubject(current.subject)) setBreaking(true);
    },
    [onBodyChange, setBreaking, t],
  );
  return { selectType, setBreaking, addTemplate };
}

export function useCommitMessageHints({ subject, body, bodyStartsAfterBlankLine = true, previewCoAuthors = true }: MessageDraft & {
  bodyStartsAfterBlankLine?: boolean;
  previewCoAuthors?: boolean;
}) {
  return useMemo(() => {
    const { insights, conventional } = inspectCommitMessage(subject, body);
    const coAuthors = previewCoAuthors ? inspectCoAuthorDraft(subject, body, bodyStartsAfterBlankLine) : [];
    return {
      insights,
      conventional,
      coAuthors,
      count: insights.length + coAuthors.filter((line) => line.formatHint || line.placementHint).length,
    };
  }, [subject, body, bodyStartsAfterBlankLine, previewCoAuthors]);
}

type MessageHints = ReturnType<typeof useCommitMessageHints>;

export function CommitTypeItems({ type, onSelect }: {
  type: string | undefined;
  onSelect: (type: CommitType | null) => void;
}) {
  const { t } = useTranslation();
  return (
    <>
      {COMMIT_TYPES.map((option) => (
        <DropdownMenuItem key={option} onSelect={() => onSelect(option)}>
          <span className="w-16 shrink-0 font-mono text-xs">{option}</span>
          <span className="text-xs text-muted-foreground">{t(`commitGuidance.types.${option}`)}</span>
          {option === type && <Check className="ml-auto size-3.5" />}
        </DropdownMenuItem>
      ))}
      {type !== undefined && (
        <>
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={() => onSelect(null)}>{t("commitGuidance.removeType")}</DropdownMenuItem>
        </>
      )}
    </>
  );
}

export function CommitTemplateItems({ onSelect }: { onSelect: (kind: BodyTemplate) => void }) {
  const { t } = useTranslation();
  return BODY_TEMPLATES.map((kind) => (
    <DropdownMenuItem key={kind} title={t("commitGuidance.editableTemplates")} onSelect={() => onSelect(kind)}>
      {t(`commitGuidance.templates.${kind}.label`)}
    </DropdownMenuItem>
  ));
}

export function CommitMessageHints({ hints, subject }: { hints: MessageHints; subject: string }) {
  const { t } = useTranslation();
  return (
    <>
      {hints.insights.length > 0 ? (
        <ul className="list-disc space-y-1 pl-4 marker:text-git-modified">
          {hints.insights.map((insight) => (
            <li key={insight.code}>
              {t(`commitGuidance.insights.${insight.code}`, { count: insight.count, lines: insight.lines })}
            </li>
          ))}
        </ul>
      ) : (
        hints.count === 0 && <p>{t(subject.trim() ? "commitGuidance.goodMessage" : "commitGuidance.startHint")}</p>
      )}
      <p className="text-muted-foreground">{t("commitGuidance.nonBlocking")}</p>
    </>
  );
}

const TRAILERS = ["Refs", "Closes", "BREAKING CHANGE"] as const;

export function CommitTrailerEditor({ body, disabled, onBodyChange }: {
  body: string;
  disabled: boolean;
  onBodyChange: (body: string) => void;
}) {
  const { t } = useTranslation();
  const id = useId();
  const [trailerKey, setTrailerKey] = useState<(typeof TRAILERS)[number]>("Refs");
  const [value, setValue] = useState("");

  const append = () => {
    if (disabled || !value.trim()) return;
    onBodyChange(addCommitTrailer(body, trailerKey, value));
    setValue("");
  };

  return (
    <div className="flex items-center gap-1">
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button type="button" size="xs" variant="outline" className="shadow-none" disabled={disabled} aria-label={t("commitGuidance.trailerType")}>
            {trailerKey}<ChevronDown className="size-3" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" side="top" className="w-72">
          {TRAILERS.map((key) => {
            const hintId = key !== "BREAKING CHANGE" ? `${id}-${key}` : undefined;
            return (
              <DropdownMenuItem
                key={key}
                className="flex-col items-start gap-0.5 px-2 py-1.5"
                textValue={key}
                aria-label={key}
                aria-describedby={hintId}
                onSelect={() => setTrailerKey(key)}
              >
                <span>{key}</span>
                {hintId && (
                  <span id={hintId} className="text-xs text-muted-foreground">
                    {t(key === "Refs" ? "commitGuidance.refsIntent" : "commitGuidance.closesIntent")}
                  </span>
                )}
              </DropdownMenuItem>
            );
          })}
        </DropdownMenuContent>
      </DropdownMenu>
      <Input
        inputSize="xs"
        value={value}
        onChange={(event) => setValue(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter" && !event.metaKey && !event.ctrlKey && !event.nativeEvent.isComposing) {
            event.preventDefault();
            append();
          }
        }}
        disabled={disabled}
        aria-label={t("commitGuidance.trailerValue")}
        placeholder={t(trailerKey === "BREAKING CHANGE" ? "commitGuidance.migrationPlaceholder" : "commitGuidance.issuePlaceholder")}
        className="min-w-0 flex-1 bg-transparent shadow-none"
      />
      <Button type="button" variant="ghost" size="icon-xs" disabled={disabled || !value.trim()} onClick={append} aria-label={t("commitGuidance.addTrailer")}>
        <Plus className="size-3.5" />
      </Button>
    </div>
  );
}

export function CoAuthorPreview({ lines, disabled, onEdit }: {
  lines: readonly CoAuthorDraftLine[];
  disabled: boolean;
  onEdit: (line: CoAuthorDraftLine) => void;
}) {
  const { t } = useTranslation();
  if (lines.length === 0) return null;
  return (
    <section aria-label={t("commitGuidance.coAuthor.title")} className="space-y-1.5 border-t border-border/60 pt-2">
      <h3 className="font-medium">{t("commitGuidance.coAuthor.title")}</h3>
      <ul className="max-h-40 divide-y divide-border/60 overflow-y-auto">
        {lines.map((line) => {
          const location = line.field === "subject"
            ? t("commitGuidance.coAuthor.subject")
            : t("commitGuidance.coAuthor.bodyLine", { line: line.line });
          return (
            <li key={`${line.field}-${line.line}`} className="space-y-1 py-1.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-muted-foreground">{location}</span>
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  disabled={disabled}
                  aria-label={t("commitGuidance.coAuthor.editAt", { location })}
                  onClick={() => onEdit(line)}
                >
                  {t("commitGuidance.coAuthor.edit")}
                </Button>
              </div>
              <code className="block whitespace-pre-wrap break-all">{line.text}</code>
              {(line.placementHint || line.formatHint) && (
                <div className="space-y-0.5 border-l-2 border-git-modified pl-2">
                  {line.placementHint && <p>{t("commitGuidance.coAuthor.placement")}</p>}
                  {line.formatHint && <p>{t("commitGuidance.coAuthor.format")}</p>}
                </div>
              )}
            </li>
          );
        })}
      </ul>
      <p className="text-muted-foreground">{t("commitGuidance.coAuthor.attribution")}</p>
    </section>
  );
}

export function CommitCleanupNotes() {
  const { t } = useTranslation();
  return (
    <details className="space-y-1.5 border-t border-border/60 pt-2 text-muted-foreground">
      <summary className="cursor-pointer rounded-sm font-medium text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
        {t("commitGuidance.cleanup.title")}
      </summary>
      <p>{t("commitGuidance.cleanup.input")}</p>
      <p>{t("commitGuidance.cleanup.default")}</p>
      <ul className="space-y-0.5">
        {(["strip", "whitespace", "verbatim", "scissors"] as const).map((mode) => (
          <li key={mode}><code>{mode}</code>{" · "}{t(`commitGuidance.cleanup.${mode}`)}</li>
        ))}
      </ul>
      <p>{t("commitGuidance.cleanup.limits")}</p>
    </details>
  );
}

export function CommitMessageGuidance({ subject, body, onSubjectChange, onBodyChange, onEditCoAuthor, bodyStartsAfterBlankLine = true, disabled = false }: MessageDraft & MessageEditors & {
  onEditCoAuthor?: (line: CoAuthorDraftLine) => void;
  bodyStartsAfterBlankLine?: boolean;
  disabled?: boolean;
}) {
  const { t } = useTranslation();
  const id = useId();
  const [expanded, setExpanded] = useState(false);
  const hints = useCommitMessageHints({ subject, body, bodyStartsAfterBlankLine, previewCoAuthors: onEditCoAuthor !== undefined });
  const { selectType, addTemplate } = useCommitMessageEdits({ subject, body, onSubjectChange, onBodyChange });
  const type = hints.conventional?.type;

  return (
    <div className="space-y-1.5 text-[0.6875rem]">
      <div className="flex flex-wrap items-center gap-1">
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button type="button" size="xs" variant="ghost" disabled={disabled} aria-label={t("commitGuidance.typeLabel")}>
              <span className={cn(type && "font-mono text-primary")}>{type ?? t("commitGuidance.type")}</span>
              <ChevronDown className="size-3" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" side="top" className="max-h-80 overflow-y-auto">
            <DropdownMenuLabel>{t("commitGuidance.conventionalTitle")}</DropdownMenuLabel>
            <CommitTypeItems type={type} onSelect={selectType} />
          </DropdownMenuContent>
        </DropdownMenu>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button type="button" size="xs" variant="ghost" disabled={disabled}>
              {t("commitGuidance.structure")}
              <ChevronDown className="size-3" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" side="top">
            <CommitTemplateItems onSelect={addTemplate} />
          </DropdownMenuContent>
        </DropdownMenu>
        <Button
          type="button"
          size="xs"
          variant="subtle"
          className={cn("ml-auto", hints.count > 0 && GIT_TONE.modified)}
          aria-expanded={expanded}
          aria-controls={id}
          onClick={() => setExpanded(!expanded)}
          title={t("commitGuidance.nonBlocking")}
        >
          {hints.count > 0 ? t("commitGuidance.hints", { count: hints.count }) : t("commitGuidance.help")}
          {expanded ? <ChevronUp className="size-3" /> : <ChevronDown className="size-3" />}
        </Button>
      </div>
      {expanded && (
        <div id={id} className="space-y-2 rounded-lg bg-muted/40 px-2.5 py-2">
          <CommitMessageHints hints={hints} subject={subject} />
          {onEditCoAuthor && <CoAuthorPreview lines={hints.coAuthors} disabled={disabled} onEdit={onEditCoAuthor} />}
        </div>
      )}
    </div>
  );
}
