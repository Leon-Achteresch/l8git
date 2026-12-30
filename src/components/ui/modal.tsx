import type { ReactNode } from "react";

import { Dialog, DialogContent } from "@/components/ui/dialog";
import { useCloseOnRepoSwitch } from "@/lib/open-layers";
import { cn } from "@/lib/utils";

const FIELD =
  "input:not(:disabled, [readonly], [tabindex='-1']), textarea:not(:disabled, [readonly])";
const SAFE_BUTTON = "button:not(:disabled, [data-variant='destructive'])";

function focusStart(event: Event) {
  event.preventDefault();
  const panel = event.currentTarget as HTMLElement;
  const start =
    panel.querySelector<HTMLElement>(FIELD) ??
    [...panel.querySelectorAll<HTMLElement>(SAFE_BUTTON)].pop() ??
    panel;
  start.focus();
}

export function Modal({
  label,
  onClose,
  className,
  children,
}: {
  label?: string;
  onClose: () => void;
  className?: string;
  children: ReactNode;
}) {
  useCloseOnRepoSwitch(true, onClose);
  return (
    <Dialog
      shielded
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent
        aria-describedby={undefined}
        {...(label ? { "aria-label": label, "aria-labelledby": undefined } : undefined)}
        showCloseButton={false}
        onOpenAutoFocus={focusStart}
        className={cn("block sm:max-w-md", className)}
      >
        {children}
      </DialogContent>
    </Dialog>
  );
}
