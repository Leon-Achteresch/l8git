import { MentionTextarea } from "@/components/repo/github/mention-textarea";
import { PrCreateAssist } from "@/components/repo/github/pr-create-assist";
import { accountScope, useGithubWorkspace } from "@/lib/github-expansion/store";
import { useGithubTarget } from "@/lib/github-ui/target";
import { Checkbox } from "@/components/ui/checkbox";
import { ChunkedList } from "@/components/ui/chunked-list";
import { ListRow } from "@/components/ui/list-row";
import { invoke } from "@tauri-apps/api/core";
import {
  Check,
  ChevronDown,
  GitBranch,
  GitPullRequest,
  Plus,
  Search,
  Sparkles,
  X,
} from "lucide-react";
import { AnimatePresence, m } from "motion/react";
import {
  type FormEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";

import { AiResultActions } from "@/components/ai/ai-result-actions";
import { AiSetupDialog } from "@/components/onboarding/ai-setup-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  OverlayPortal,
  useAnchorBox,
} from "@/components/ui/overlay-portal";
import { AiError } from "@/lib/ai/core";
import { generatePrDescription } from "@/lib/ai/explain-sources";
import { isAiConfigured } from "@/lib/ai-setup";
import { toastError } from "@/lib/error-toast";
import { usePrCapabilities } from "@/lib/pr-provider-store";
import type { Branch, PullRequest } from "@/lib/repo-store";
import { cn } from "@/lib/utils";

const SHELL_LAYOUT_ID = "pr-create-shell";
const SHELL_TRANSITION = {
  type: "spring" as const,
  stiffness: 380,
  damping: 34,
  mass: 0.85,
};

/** Draft key = account/repo scope + "pr-create"; local fallback when no GitHub account matches. */
function usePrDraftKey(path: string): string | null {
  const target = useGithubTarget(path);
  if (target && "account" in target) return JSON.stringify([accountScope(target.account, target.fullName), "pr-create"]);
  return target.reason === "loading" ? null : JSON.stringify(["local", path, "pr-create"]);
}

function titleFromBranch(branch: string) {
  return branch
    .replace(/^origin\//, "")
    .replace(/[-_/]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function pickDefaultBase(branches: Branch[]): string {
  const preferred = ["main", "master", "develop", "trunk"];
  for (const name of preferred) {
    const remote = branches.find((b) => b.is_remote && b.name === `origin/${name}`);
    if (remote) return remote.name;
    const local = branches.find((b) => !b.is_remote && b.name === name);
    if (local) return local.name;
  }
  return branches.find((b) => b.is_remote)?.name ?? "";
}

function BranchDropdown({
  value,
  onChange,
  branches,
  label,
  disabled,
  ariaLabel,
  excludeName,
}: {
  value: string;
  onChange: (v: string) => void;
  branches: Branch[];
  label: string;
  disabled?: boolean;
  ariaLabel: string;
  excludeName?: string;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const containerRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLDivElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const box = useAnchorBox(open, triggerRef);

  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => {
      const t = e.target as Node;
      if (containerRef.current?.contains(t) || panelRef.current?.contains(t)) return;
      setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onDoc);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDoc);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  useEffect(() => {
    if (!open) setQuery("");
  }, [open]);

  const grouped = useMemo(() => {
    const q = query.trim().toLowerCase();
    const visible = branches.filter(
      (b) =>
        b.name !== excludeName &&
        (q === "" || b.name.toLowerCase().includes(q)),
    );
    return {
      local: visible.filter((b) => !b.is_remote),
      remote: visible.filter((b) => b.is_remote),
    };
  }, [branches, query, excludeName]);

  function pick(name: string) {
    onChange(name);
    setOpen(false);
  }

  return (
    <div className="grid gap-1" ref={containerRef}>
      <Label className="text-xs text-muted-foreground">{label}</Label>
      <div className="relative" ref={triggerRef}>
        <Button
          type="button"
          variant="outline"
          onClick={() => !disabled && setOpen((o) => !o)}
          disabled={disabled}
          aria-haspopup="listbox"
          aria-expanded={open}
          aria-label={ariaLabel}
          className="w-full justify-start font-mono text-xs"
        >
          <GitBranch className="h-3.5 w-3.5 shrink-0 opacity-60" />
          <span className="min-w-0 flex-1 truncate">
            {value ? (
              value
            ) : (
              <span className="font-sans italic text-muted-foreground">
                {t("pr.pickBranch")}
              </span>
            )}
          </span>
          <m.span
            animate={{ rotate: open ? 180 : 0 }}
            transition={{ duration: 0.18 }}
            className="shrink-0 opacity-60"
          >
            <ChevronDown className="h-3 w-3" />
          </m.span>
        </Button>
        <OverlayPortal>
        <AnimatePresence>
          {open ? (
            <m.div
              ref={panelRef}
              initial={{ opacity: 0, y: -6, scale: 0.97 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: -6, scale: 0.97 }}
              transition={{ duration: 0.16, ease: "easeOut" }}
              role="listbox"
              className="fixed z-[80] mt-1 overflow-hidden rounded-lg border border-border bg-popover shadow-xl"
              style={{
                transformOrigin: "top center",
                top: box?.bottom ?? 0,
                left: box?.left ?? 0,
                width: box?.width,
              }}
            >
              <div className="flex items-center gap-1.5 border-b border-border/60 px-2 py-1.5">
                <Search className="h-3 w-3 opacity-50" />
                <Input
                  variant="bare"
                  inputSize="xs"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder={t("pr.branchFilterPlaceholder")}
                  autoFocus
                />
              </div>
              <div className="max-h-64 overflow-auto py-1">
                {grouped.local.length === 0 && grouped.remote.length === 0 ? (
                  <div className="px-3 py-3 text-center text-xs text-muted-foreground">
                    {t("pr.noMatchingBranches")}
                  </div>
                ) : (
                  <>
                    <BranchSection
                      title={t("branchMenu.sectionLocal")}
                      branches={grouped.local}
                      value={value}
                      onPick={pick}
                    />
                    <BranchSection
                      title={t("branchMenu.sectionRemote")}
                      branches={grouped.remote}
                      value={value}
                      onPick={pick}
                    />
                  </>
                )}
              </div>
            </m.div>
          ) : null}
        </AnimatePresence>
        </OverlayPortal>
      </div>
    </div>
  );
}

const BRANCH_ROW_REM = 1.75;

function BranchSection({
  title,
  branches,
  value,
  onPick,
}: {
  title: string;
  branches: Branch[];
  value: string;
  onPick: (name: string) => void;
}) {
  const { t } = useTranslation();
  if (branches.length === 0) return null;
  return (
    <div className="px-1 pb-1">
      <div className="px-2 pt-1 pb-0.5 text-[0.625rem] font-medium uppercase tracking-wider text-muted-foreground/70">
        {title}
      </div>
      <ChunkedList
        as="div"
        className=""
        rowsClassName=""
        gap="0px"
        rowRem={BRANCH_ROW_REM}
        items={branches}
        getKey={(b) => b.name}
        renderItem={(b) => {
          const active = value === b.name;
          return (
            <ListRow
              key={b.name}
              size="sm"
              role="option"
              aria-selected={active}
              active={active}
              onClick={() => onPick(b.name)}
              className="font-mono"
            >
              <span
                className={cn(
                  "flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded border",
                  active
                    ? "border-primary bg-primary text-primary-foreground"
                    : "border-input bg-background",
                )}
              >
                {active ? <Check className="h-2.5 w-2.5" /> : null}
              </span>
              <span className="min-w-0 flex-1 truncate">{b.name}</span>
              {b.is_current ? (
                <span className="shrink-0 rounded bg-primary/15 px-1 text-[0.5625rem] font-semibold uppercase tracking-wider text-primary">
                  {t("pr.branchCurrentBadge")}
                </span>
              ) : null}
            </ListRow>
          );
        }}
      />
    </div>
  );
}

export function PullRequestCreateTrigger({ onOpen }: { onOpen: () => void }) {
  const { t } = useTranslation();
  return (
    <m.button
      layoutId={SHELL_LAYOUT_ID}
      layoutDependency={false}
      transition={SHELL_TRANSITION}
      type="button"
      onClick={onOpen}
      className="flex h-7 items-center gap-1 rounded-[min(var(--radius-md),12px)] border border-transparent bg-transparent px-2.5 text-[0.8rem] font-medium text-foreground/80 shadow-none transition-colors hover:bg-muted hover:text-foreground"
    >
      <m.span
        layout="position"
        layoutDependency={false}
        className="inline-flex items-center gap-1"
      >
        <Plus className="h-3.5 w-3.5" />
        <span>{t("pr.createNewButton")}</span>
      </m.span>
    </m.button>
  );
}

export function PullRequestCreatePanel({
  path,
  branches,
  currentBranch,
  initialHead,
  onClose,
  onCreated,
}: {
  path: string;
  branches: Branch[];
  currentBranch: string;
  initialHead?: string;
  onClose: () => void;
  onCreated?: (pr: PullRequest) => void;
}) {
  const { t } = useTranslation();
  const defaultBase = useMemo(() => pickDefaultBase(branches), [branches]);
  const initialHeadValue = (initialHead || currentBranch).trim();
  const draftKey = usePrDraftKey(path);
  const saved = useGithubWorkspace((s) => (draftKey ? s.drafts[draftKey] : undefined));
  const saveDraft = useGithubWorkspace((s) => s.saveDraft);
  const [head, setHead] = useState(saved?.head || initialHeadValue);
  const [base, setBase] = useState(saved?.base || defaultBase);
  const [title, setTitle] = useState(() => saved?.title ?? titleFromBranch(initialHeadValue));
  const [body, setBody] = useState(saved?.body ?? "");
  const [draft, setDraft] = useState(saved?.draft ?? false);
  const restoredRef = useRef(!!saved);
  // Restore once the account-scoped key resolves (remote lookup is async).
  useEffect(() => {
    if (!saved || restoredRef.current) return;
    restoredRef.current = true;
    setHead(saved.head || initialHeadValue);
    setBase(saved.base || defaultBase);
    setTitle(saved.title);
    setBody(saved.body);
    setDraft(saved.draft);
  }, [saved]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!draftKey) return;
    const id = window.setTimeout(() => saveDraft(draftKey, { title, body, base, head, draft }), 400);
    return () => window.clearTimeout(id);
  }, [draftKey, title, body, base, head, draft, saveDraft]);
  const [busy, setBusy] = useState(false);
  const [aiBusy, setAiBusy] = useState(false);
  const [aiStarted, setAiStarted] = useState(false);
  const [setupOpen, setSetupOpen] = useState(false);
  const aiAbortRef = useRef<AbortController | null>(null);
  const caps = usePrCapabilities(path);
  const canDraft = caps ? caps.can_draft : true;

  const titleRef = useRef(title);
  titleRef.current = title;
  const headRef = useRef(head);
  headRef.current = head;
  const baseRef = useRef(base);
  baseRef.current = base;

  const runAiDescription = useCallback(
    async (hint?: string) => {
      const headValue = headRef.current.trim();
      const baseValue = baseRef.current.trim();
      if (!headValue || !baseValue) {
        toastError(t("pr.pickBaseToast"));
        return;
      }
      aiAbortRef.current?.abort();
      const controller = new AbortController();
      aiAbortRef.current = controller;
      setAiBusy(true);
      setAiStarted(true);
      try {
        const result = await generatePrDescription(
          {
            repoPath: path,
            head: headValue,
            base: baseValue,
            withTitle: titleRef.current.trim().length === 0,
          },
          { hint, signal: controller.signal },
        );
        if (controller.signal.aborted) return;
        setBody(result.body);
        if (result.title && !titleRef.current.trim()) setTitle(result.title);
      } catch (cause) {
        if (cause instanceof AiError && cause.kind === "aborted") return;
        toastError(cause instanceof Error ? cause.message : String(cause));
      } finally {
        if (aiAbortRef.current === controller) {
          aiAbortRef.current = null;
          setAiBusy(false);
        }
      }
    },
    [path, t],
  );

  useEffect(() => () => aiAbortRef.current?.abort(), []);

  const startAiDescription = useCallback(() => {
    if (!isAiConfigured()) {
      setSetupOpen(true);
      return;
    }
    void runAiDescription();
  }, [runAiDescription]);

  useEffect(() => {
    if (!head && currentBranch) setHead(currentBranch);
  }, [head, currentBranch]);

  useEffect(() => {
    if (!base && defaultBase) setBase(defaultBase);
  }, [base, defaultBase]);

  function dismiss() {
    if (busy) return;
    onClose();
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    const titleValue = title.trim();
    if (!titleValue) {
      toastError(t("pr.titleRequiredToast"));
      return;
    }
    if (!head.trim()) {
      toastError(t("pr.pickCompareToast"));
      return;
    }
    if (!base.trim()) {
      toastError(t("pr.pickBaseToast"));
      return;
    }
    if (head.trim() === base.trim()) {
      toastError(t("pr.branchesDistinctToast"));
      return;
    }
    setBusy(true);
    try {
      const pr = await invoke<PullRequest>("pr_create", {
        path,
        title: titleValue,
        body,
        head: head.trim(),
        base: base.trim(),
        draft: canDraft && draft,
      });
      toast.success(t("pr.createdToast", { number: pr.number }));
      if (draftKey) saveDraft(draftKey, null);
      onCreated?.(pr);
      onClose();
    } catch (err) {
      toastError(String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <m.div
      layoutId={SHELL_LAYOUT_ID}
      transition={SHELL_TRANSITION}
      className="mx-3 mt-3 overflow-hidden rounded-xl border border-primary/30 bg-card shadow-lg ring-1 ring-primary/10"
    >
      <m.form
        onSubmit={(e) => void submit(e)}
        initial={{ opacity: 0, y: -4 }}
        animate={{
          opacity: 1,
          y: 0,
          transition: { delay: 0.12, duration: 0.22, ease: "easeOut" },
        }}
        exit={{ opacity: 0, transition: { duration: 0.1 } }}
        className="flex flex-col gap-3 p-3"
      >
        <header className="flex items-center justify-between gap-2">
          <h3 className="flex items-center gap-2 text-sm font-medium">
            <GitPullRequest className="h-4 w-4 text-primary" />
            {t("pr.createTitle")}
          </h3>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            onClick={dismiss}
            disabled={busy}
            aria-label={t("pr.closeAria")}
          >
            <X />
          </Button>
        </header>

        <div className="grid grid-cols-1 gap-2 sm:grid-cols-[1fr_auto_1fr] sm:items-end">
          <BranchDropdown
            label={t("pr.compareLabel")}
            ariaLabel={t("pr.chooseCompareAria")}
            value={head}
            onChange={setHead}
            branches={branches}
            disabled={busy}
            excludeName={base}
          />
          <div className="hidden pb-2 text-center text-xs text-muted-foreground sm:block">
            →
          </div>
          <BranchDropdown
            label={t("pr.baseLabel")}
            ariaLabel={t("pr.chooseBaseAria")}
            value={base}
            onChange={setBase}
            branches={branches}
            disabled={busy}
            excludeName={head}
          />
        </div>

        <div className="grid gap-1">
          <Label
            htmlFor="pr-create-title"
            className="text-xs text-muted-foreground"
          >
            {t("pr.titleLabel")}
          </Label>
          <Input
            id="pr-create-title"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            autoComplete="off"
            required
            disabled={busy}
          />
        </div>

        <div className="grid gap-1">
          <div className="flex items-center justify-between gap-2">
            <Label
              htmlFor="pr-create-body"
              className="text-xs text-muted-foreground"
            >
              {t("pr.descriptionLabel")}
            </Label>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-7 gap-1.5 text-primary hover:bg-primary/10 hover:text-primary"
              disabled={busy || aiBusy}
              onClick={startAiDescription}
            >
              <Sparkles className="h-3.5 w-3.5" />
              {t("pr.aiDescription")}
            </Button>
          </div>
          <PrCreateAssist path={path} head={head} base={base} body={body} onBody={setBody} />
          <MentionTextarea
            id="pr-create-body"
            path={path}
            value={body}
            onChange={setBody}
            rows={5}
            spellCheck
            placeholder={t("pr.bodyPlaceholder")}
            disabled={busy}
          />
          {draftKey && saved && <p className="text-[0.625rem] text-muted-foreground">{t("prCreate.draftSaved")}</p>}
          {aiStarted ? (
            <AiResultActions
              busy={aiBusy}
              disabled={busy}
              onRegenerate={() => void runAiDescription()}
              onRefine={(hint) => void runAiDescription(hint)}
              onCancel={() => {
                aiAbortRef.current?.abort();
                setAiBusy(false);
              }}
            />
          ) : null}
        </div>

        <div className="flex items-center justify-between gap-2 pt-1">
          {canDraft ? (
            <Label className="flex cursor-pointer items-center gap-2 text-xs text-muted-foreground">
              <Checkbox
                checked={draft}
                onCheckedChange={(value) => setDraft(value === true)}
                disabled={busy}
              />
              {t("pr.draftLabel")}
            </Label>
          ) : (
            <span />
          )}
          <div className="flex items-center gap-1.5">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={dismiss}
              disabled={busy}
            >
              {t("common.cancel")}
            </Button>
            <Button type="submit" size="sm" disabled={busy}>
              {busy ? t("pr.createSubmitBusy") : t("pr.submit")}
            </Button>
          </div>
        </div>
      </m.form>
      <AiSetupDialog
        open={setupOpen}
        onOpenChange={setSetupOpen}
        onReady={() => void runAiDescription()}
      />
    </m.div>
  );
}
