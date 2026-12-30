import { ChevronRight } from "lucide-react";
import type { ComponentProps } from "react";

import { AccordionTrigger } from "@/components/ui/accordion";
import { cn } from "@/lib/utils";

export function CompactSectionTrigger({
  label,
  count,
  className,
  ...props
}: { label: string; count: number } & ComponentProps<typeof AccordionTrigger>) {
  return (
    <AccordionTrigger
      className={cn(
        "group/trigger h-7 w-full min-w-0 max-w-full items-center justify-start gap-1.5 rounded-md px-2 py-0 text-xs font-medium text-muted-foreground hover:bg-foreground/[0.04] hover:text-foreground hover:no-underline focus-visible:ring-1 [&>span:last-child]:hidden!",
        className,
      )}
      {...props}
    >
      <ChevronRight className="size-3.5 shrink-0 text-muted-foreground group-aria-expanded/trigger:rotate-90" aria-hidden />
      <span className="min-w-0 truncate">{label}</span>
      <span className="shrink-0 font-normal tabular-nums text-muted-foreground">{count}</span>
    </AccordionTrigger>
  );
}
