import { useEffect, useEffectEvent, useId, useState, type ReactNode } from "react";

import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";

type Option<T extends string> = { value: T; label: string };

type RowProps = { label: string; hint?: ReactNode };

type ChoiceProps<T extends string> = RowProps & {
  value: T;
  options: readonly Option<T>[];
  onChange: (value: T) => void;
};

export function SettingGroup({ title, children }: { title?: string; children: ReactNode }) {
  return (
    <div className="space-y-2">
      {title && <h3 className="px-1 text-[0.8125rem] font-semibold text-foreground">{title}</h3>}
      <div className="divide-y divide-border/60 rounded-xl border border-border/60 bg-card">{children}</div>
    </div>
  );
}

export function SettingRow({
  label,
  hint,
  labelId,
  htmlFor,
  children,
}: RowProps & { labelId?: string; htmlFor?: string; children: ReactNode }) {
  return (
    <div className="flex min-h-11 items-center justify-between gap-8 px-4 py-2.5">
      <div className="min-w-0 space-y-0.5">
        <Label id={labelId} htmlFor={htmlFor} className="text-[0.8125rem] font-normal text-foreground">
          {label}
        </Label>
        {hint && <p className="text-xs leading-snug text-muted-foreground">{hint}</p>}
      </div>
      <div className="flex shrink-0 items-center gap-3">{children}</div>
    </div>
  );
}

export function SettingSwitch({
  label,
  hint,
  checked,
  disabled,
  onChange,
}: RowProps & { checked: boolean; disabled?: boolean; onChange: (checked: boolean) => void }) {
  const id = useId();
  return (
    <SettingRow label={label} hint={hint} htmlFor={id}>
      <Switch id={id} checked={checked} disabled={disabled} onCheckedChange={onChange} />
    </SettingRow>
  );
}

export function SettingText({
  label,
  hint,
  value,
  placeholder,
  onChange,
  children,
}: RowProps & { value: string; placeholder?: string; onChange: (value: string) => void; children?: ReactNode }) {
  const id = useId();
  const [draft, setDraft] = useState(value);
  const save = useEffectEvent(() => {
    if (draft !== value) onChange(draft);
  });
  useEffect(() => setDraft(value), [value]);
  useEffect(() => () => save(), []);
  return (
    <SettingRow label={label} hint={hint} htmlFor={id}>
      <Input
        id={id}
        value={draft}
        placeholder={placeholder}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={() => save()}
        onKeyDown={(event) => event.key === "Enter" && event.currentTarget.blur()}
        className="h-7 w-44 font-mono text-xs"
        spellCheck={false}
        autoCapitalize="off"
        autoCorrect="off"
      />
      {children}
    </SettingRow>
  );
}

export function SettingSegments<T extends string>({ label, hint, value, options, onChange }: ChoiceProps<T>) {
  const id = useId();
  return (
    <SettingRow label={label} hint={hint} labelId={id}>
      <ToggleGroup
        type="single"
        variant="outline"
        size="sm"
        aria-labelledby={id}
        value={value}
        onValueChange={(next) => next && onChange(next as T)}
      >
        {options.map((option) => (
          <ToggleGroupItem key={option.value} value={option.value} className="px-3! text-xs font-normal">
            {option.label}
          </ToggleGroupItem>
        ))}
      </ToggleGroup>
    </SettingRow>
  );
}

export function SettingSelect<T extends string>({ label, hint, value, options, onChange }: ChoiceProps<T>) {
  const id = useId();
  return (
    <SettingRow label={label} hint={hint} labelId={id}>
      <Select value={value} onValueChange={(next) => onChange(next as T)}>
        <SelectTrigger size="sm" aria-labelledby={id} className="min-w-36 text-[0.8125rem]">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {options.map((option) => (
            <SelectItem key={option.value} value={option.value}>
              {option.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </SettingRow>
  );
}
