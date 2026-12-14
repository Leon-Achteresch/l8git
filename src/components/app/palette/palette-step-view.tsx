import type { ReactNode } from "react";
import { CornerDownLeft, ShieldAlert, Undo2 } from "lucide-react";
import { useTranslation } from "react-i18next";

import { CommandEmpty, CommandGroup, CommandItem } from "@/components/ui/command";
import { CONFIRM_NO, CONFIRM_YES, rankOptions, type PaletteOption, type PaletteStep } from "@/lib/command-palette/flow";
import { cn } from "@/lib/utils";

export const INPUT_SUBMIT = "__submit__";
const PICK_RENDER_LIMIT = 200;

export function Highlight({ text, positions }: { text: string; positions?: readonly number[] }) {
  if (!positions?.length) return <>{text}</>;
  const hits = new Set(positions);
  const parts: ReactNode[] = [];
  let run = "";
  let marked = false;
  Array.from(text).forEach((char, index) => {
    const hit = hits.has(index);
    if (hit !== marked && run) {
      parts.push(marked ? <mark key={index} className="bg-transparent font-semibold text-primary">{run}</mark> : run);
      run = "";
    }
    marked = hit;
    run += char;
  });
  if (run) parts.push(marked ? <mark key="end" className="bg-transparent font-semibold text-primary">{run}</mark> : run);
  return <>{parts}</>;
}

export function firstStepValue(step: PaletteStep, token: string, query: string): string {
  if (step.kind === "confirm") return `opt:${token}:${CONFIRM_NO}`;
  if (step.kind === "input") return `${INPUT_SUBMIT}:${token}`;
  const first = rankOptions(query, step.options)[0]?.option ?? (query.trim() ? step.create?.(query) : null);
  return first ? `opt:${token}:${first.id}` : "";
}

export function PaletteRowMeta({ hint, detail, shortcut }: { hint?: string; detail?: string; shortcut?: string }) {
  return (
    <>
      {detail && <span className="shrink-0 truncate text-[0.625rem] text-muted-foreground">{detail}</span>}
      {hint && <span aria-hidden className="hidden shrink-0 font-mono text-[0.625rem] text-muted-foreground/70 sm:inline">{hint}</span>}
      {shortcut && (
        <kbd aria-hidden className="shrink-0 rounded-md border border-border/60 bg-background/80 px-1 py-px font-sans text-[0.625rem] text-muted-foreground">
          {shortcut}
        </kbd>
      )}
    </>
  );
}

function OptionRow({ option, token, positions, onSelect }: { option: PaletteOption; token: string; positions?: number[]; onSelect: () => void }) {
  return (
    <CommandItem value={`opt:${token}:${option.id}`} onSelect={onSelect} className={cn(option.danger && "text-destructive data-selected:text-destructive")}>
      {option.icon ?? (option.danger ? <ShieldAlert className="size-3.5" /> : null)}
      <span className="min-w-0 flex-1 truncate text-xs">
        <Highlight text={option.label} positions={positions} />
      </span>
      <PaletteRowMeta hint={option.hint} detail={option.detail} />
    </CommandItem>
  );
}

export function PaletteStepView({
  step,
  query,
  token,
  onPick,
}: {
  step: PaletteStep;
  query: string;
  token: string;
  onPick: (id: string, label: string) => void;
}) {
  const { t } = useTranslation();

  if (step.kind === "confirm") {
    return (
      <CommandGroup heading={step.message}>
        <CommandItem value={`opt:${token}:${CONFIRM_NO}`} onSelect={() => onPick(CONFIRM_NO, t("palette.cancel"))}>
          <Undo2 className="size-3.5" />
          <span className="min-w-0 flex-1 truncate text-xs">{t("palette.cancel")}</span>
        </CommandItem>
        <CommandItem
          value={`opt:${token}:${CONFIRM_YES}`}
          onSelect={() => onPick(CONFIRM_YES, step.confirmLabel)}
          className="text-destructive data-selected:text-destructive"
        >
          <ShieldAlert className="size-3.5" />
          <span className="min-w-0 flex-1 truncate text-xs font-medium">{step.confirmLabel}</span>
        </CommandItem>
      </CommandGroup>
    );
  }

  if (step.kind === "input") {
    const value = query.trim();
    const problem = !value && !step.allowEmpty ? null : step.validate?.(query) ?? null;
    const ready = (value || step.allowEmpty) && !problem;
    return (
      <CommandGroup>
        <CommandItem value={`${INPUT_SUBMIT}:${token}`} disabled={!ready} onSelect={() => onPick(query, value)}>
          <CornerDownLeft className="size-3.5" />
          <span className="min-w-0 flex-1 truncate text-xs">
            {problem ?? (value || step.allowEmpty ? step.submitLabel(query) : step.placeholder)}
          </span>
        </CommandItem>
      </CommandGroup>
    );
  }

  const ranked = rankOptions(query, step.options);
  const created = query.trim() && !step.options.some(option => option.label === query.trim()) ? step.create?.(query) ?? null : null;
  return (
    <>
      {ranked.length === 0 && !created && <CommandEmpty>{step.empty ?? t("appSearch.empty")}</CommandEmpty>}
      <CommandGroup>
        {ranked.slice(0, PICK_RENDER_LIMIT).map(({ option, match }) => (
          <OptionRow key={option.id} option={option} token={token} positions={match.positions} onSelect={() => onPick(option.id, option.label)} />
        ))}
        {created && <OptionRow option={created} token={token} onSelect={() => onPick(created.id, created.label)} />}
      </CommandGroup>
    </>
  );
}
