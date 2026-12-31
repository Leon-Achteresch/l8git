import type { ComponentProps, ReactNode } from "react";

import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { useCloseOnRepoSwitch } from "@/lib/open-layers";
import { cn } from "@/lib/utils";

const FIELD =
  "input:not(:disabled, [readonly], [tabindex='-1']), textarea:not(:disabled, [readonly])";
export const DIM_OVERLAY = "bg-black/50 backdrop-blur-[2px]";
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
  overlayClassName = "bg-black/40",
  children,
}: {
  label?: string;
  onClose: () => void;
  className?: string;
  overlayClassName?: string;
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
        instant
        overlayClassName={overlayClassName}
        onOpenAutoFocus={focusStart}
        className={cn(
          "inset-0 m-auto block h-fit border-border bg-card text-base text-foreground shadow-xl sm:max-w-md",
          className,
        )}
      >
        {children}
      </DialogContent>
    </Dialog>
  );
}

export function ModalTitle({ className, ...props }: ComponentProps<typeof DialogTitle>) {
  return <DialogTitle className={cn("leading-normal", className)} {...props} />;
}
