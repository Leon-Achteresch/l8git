import type { ReactNode } from "react";

export function ListHeader({ title, detail, children }: { title: string; detail?: ReactNode; children?: ReactNode }) {
  return (
    <div className="flex h-10 shrink-0 items-center gap-2 border-b border-border/50 pr-2 pl-4">
      <h2 className="shrink-0 text-[0.8125rem] font-semibold">{title}</h2>
      <p className="min-w-0 flex-1 truncate text-xs text-muted-foreground tabular-nums">{detail}</p>
      <div className="flex shrink-0 items-center gap-0.5">{children}</div>
    </div>
  );
}
