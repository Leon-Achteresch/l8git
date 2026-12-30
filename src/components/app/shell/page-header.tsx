import { ArrowLeft } from "lucide-react";
import type { ReactNode } from "react";

import { NO_DRAG, ShellTopBar } from "@/components/app/shell/shell-chrome";
import { Button } from "@/components/ui/button";

export function PageHeader({
  title,
  detail,
  closeLabel,
  onClose,
  children,
}: {
  title: string;
  detail?: ReactNode;
  closeLabel: string;
  onClose: () => void;
  children?: ReactNode;
}) {
  return (
    <ShellTopBar macInset className="h-11 gap-2 px-2">
      <Button type="button" variant="ghost" size="icon-sm" title={closeLabel} aria-label={closeLabel} onClick={onClose} style={NO_DRAG}>
        <ArrowLeft className="size-4" />
      </Button>
      <h2 className="shrink-0 text-[0.8125rem] font-semibold">{title}</h2>
      <div className="flex min-w-0 flex-1 items-center gap-2 truncate text-xs text-muted-foreground">{detail}</div>
      <div className="flex shrink-0 items-center gap-1" style={NO_DRAG}>
        {children}
      </div>
    </ShellTopBar>
  );
}
