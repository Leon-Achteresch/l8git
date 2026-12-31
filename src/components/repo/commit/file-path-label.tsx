import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

export const PATH_DETAIL = "min-w-0 max-w-max grow basis-14 truncate text-xs text-muted-foreground";

export function FilePathLabel({
  path,
  title = path,
  folder = true,
  className,
  children,
}: {
  path: string;
  title?: string | null;
  folder?: boolean;
  className?: string;
  children?: ReactNode;
}) {
  const split = path.lastIndexOf("/");
  return (
    <span title={title ?? undefined} className={cn("flex max-h-5 min-w-0 flex-wrap items-baseline gap-x-2 gap-y-4 overflow-hidden", className)}>
      <span className="max-w-full shrink-0 truncate font-medium text-foreground">{path.slice(split + 1)}</span>
      {children}
      {folder && split > 0 && (
        <span dir="rtl" className={PATH_DETAIL}>
          <bdi>{path.slice(0, split)}</bdi>
        </span>
      )}
    </span>
  );
}
