import { Button } from "@/components/ui/button";
import { SPRING_LAYOUT } from "@/lib/motion/ease";
import { integrationOf } from "@/lib/agent-integrations";
import { useTerminalActivity } from "@/lib/terminal/activity";
import { terminalLeafId } from "@/lib/terminal/leaf-id";
import type { TerminalTab } from "@/lib/terminal-store";
import { cn } from "@/lib/utils";
import { SquareTerminal, X } from "lucide-react";
import { m, useReducedMotionConfig } from "motion/react";

interface Props {
  path: string;
  tab: TerminalTab;
  active: boolean;
  layoutGroup: string;
  onSelect: () => void;
  onClose: () => void;
  closeLabel: string;
}

export function TerminalTabChip({
  path,
  tab,
  active,
  layoutGroup,
  onSelect,
  onClose,
  closeLabel,
}: Props) {
  const reduceMotion = useReducedMotionConfig();
  const TabIcon = integrationOf(tab)?.icon ?? SquareTerminal;
  const busy = useTerminalActivity(
    (s) => !!s.busy[terminalLeafId(path, tab.id)],
  );

  return (
    <div
      role="tab"
      aria-selected={active}
      className={cn(
        "group relative flex h-7 max-w-[168px] min-w-0 shrink-0 items-center gap-1 rounded-full pr-1 pl-2 text-[0.6875rem] transition-colors",
        active
          ? "text-foreground"
          : "text-muted-foreground hover:text-foreground",
      )}
    >
      {active && (
        <m.span
          layoutId={`${layoutGroup}-pill`}
          layoutDependency={tab.id}
          className="absolute inset-0 -z-10 rounded-full bg-background shadow-sm ring-1 ring-border/70"
          transition={SPRING_LAYOUT}
          aria-hidden
        />
      )}
      <Button
        type="button"
        variant="ghost"
        size="sm"
        onClick={onSelect}
        className="h-auto min-w-0 flex-1 justify-start gap-1.5 truncate px-0 text-left"
        title={tab.title}
      >
        <span className="relative flex size-3.5 shrink-0 items-center justify-center">
          <TabIcon
            className={cn(
              "size-3.5",
              active ? "text-foreground" : "text-muted-foreground/80",
            )}
          />
          {busy && (
            <m.span
              className="absolute -right-0.5 -top-0.5 size-1.5 rounded-full bg-git-branch"
              initial={reduceMotion ? { opacity: 0 } : { transform: "scale(0.4)", opacity: 0 }}
              animate={reduceMotion ? { opacity: 1 } : { transform: ["scale(1)", "scale(0.85)", "scale(1)"], opacity: 1 }}
              transition={{
                transform: { repeat: Infinity, duration: 1.2, ease: "easeInOut" },
                opacity: { duration: 0.2 },
              }}
              aria-hidden
            />
          )}
        </span>
        <span className="truncate font-medium tracking-tight">{tab.title}</span>
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        onClick={(e) => {
          e.stopPropagation();
          onClose();
        }}
        title={closeLabel}
        className={cn(
          "size-4 shrink-0 rounded-full p-0 opacity-0 hover:bg-foreground/10 group-hover:opacity-100 focus-visible:opacity-100",
          active && "opacity-60",
        )}
      >
        <X className="size-2.5" />
      </Button>
    </div>
  );
}
