import { DropdownMenu as MenuPrimitive } from "radix-ui";
import { ChevronRight, Ellipsis } from "lucide-react";
import type { ComponentProps, ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";

export function OverflowMenu({
  label,
  side,
  disabled,
  onCloseAutoFocus,
  children,
}: {
  label: string;
  side?: "top" | "bottom";
  disabled?: boolean;
  onCloseAutoFocus?: ComponentProps<typeof DropdownMenuContent>["onCloseAutoFocus"];
  children: ReactNode;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="subtle"
          size="icon-sm"
          disabled={disabled}
          aria-label={label}
          title={label}
        >
          <Ellipsis aria-hidden />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        side={side}
        collisionPadding={8}
        onCloseAutoFocus={(event) => {
          if (document.activeElement && document.activeElement !== document.body) event.preventDefault();
          else onCloseAutoFocus?.(event);
        }}
        className="min-w-52"
      >
        {children}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function MenuSubmenu({
  label,
  value,
  disabled,
  className,
  children,
}: {
  label: string;
  value?: string;
  disabled?: boolean;
  className?: string;
  children: ReactNode;
}) {
  return (
    <MenuPrimitive.Sub>
      <MenuPrimitive.SubTrigger
        disabled={disabled}
        className="flex cursor-pointer items-center gap-4 rounded-md py-1 pr-1.5 pl-7 text-sm outline-hidden select-none focus:bg-accent focus:text-accent-foreground data-[state=open]:bg-accent data-disabled:pointer-events-none data-disabled:opacity-50"
      >
        {label}
        <span className="ml-auto flex items-center gap-1 text-xs text-muted-foreground">
          {value}
          <ChevronRight className="size-3.5" aria-hidden />
        </span>
      </MenuPrimitive.SubTrigger>
      <MenuPrimitive.Portal>
        <MenuPrimitive.SubContent
          collisionPadding={8}
          sideOffset={4}
          className={cn(
            "z-[80] max-h-(--radix-dropdown-menu-content-available-height) min-w-40 overflow-y-auto rounded-lg bg-popover p-1 text-popover-foreground shadow-lg ring-1 ring-border",
            className,
          )}
        >
          {children}
        </MenuPrimitive.SubContent>
      </MenuPrimitive.Portal>
    </MenuPrimitive.Sub>
  );
}
