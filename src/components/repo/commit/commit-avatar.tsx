import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { avatarSrc } from "@/lib/avatar-src";
import { initials } from "@/lib/format";
import { useEffect, useMemo, useRef, useState } from "react";

type Size = "xs" | "sm" | "md";

const SIZE_CLASSES: Record<Size, string> = {
  xs: "h-5 w-5 shrink-0",
  sm: "h-6 w-6 shrink-0",
  md: "h-8 w-8 shrink-0",
};

const FALLBACK_CLASSES: Record<Size, string> = {
  xs: "bg-muted text-muted-foreground font-medium text-[0.5625rem]",
  sm: "bg-muted text-muted-foreground font-medium text-[0.625rem]",
  md: "bg-muted text-muted-foreground font-medium text-xs",
};

type Phase = "primary" | "fallback" | "off";

// Rows remount avatars while scrolling. An image that just failed (e.g. a Gravatar
// 404) is not requested again for every row; it is retried after a minute, or
// right away once the network comes back.
const FAILED_RETRY_MS = 60_000;
const failedAt = new Map<string, number>();
window.addEventListener("online", () => failedAt.clear());
const usable = (src: string | undefined) => {
  if (!src) return undefined;
  const failed = failedAt.get(src);
  if (failed === undefined) return src;
  if (Date.now() - failed < FAILED_RETRY_MS) return undefined;
  failedAt.delete(src);
  return src;
};

export function CommitAvatar({
  url,
  fallbackUrl,
  name,
  size = "md",
}: {
  url: string | null | undefined;
  fallbackUrl?: string | null | undefined;
  name: string;
  size?: Size;
}) {
  const first = useMemo(() => avatarSrc(url?.trim() || undefined, 64), [url]);
  const fallbackSlot =
    fallbackUrl === undefined
      ? { mode: "none" as const }
      : {
          mode: "chain" as const,
          src:
            typeof fallbackUrl === "string" && fallbackUrl.trim()
              ? fallbackUrl.trim()
              : undefined,
        };
  const secondRaw = fallbackSlot.mode === "chain" ? fallbackSlot.src : undefined;
  const second = useMemo(() => avatarSrc(secondRaw, 64), [secondRaw]);
  const [phaseState, setPhaseState] = useState<{ first: string | undefined; phase: Phase }>({
    first,
    phase: "primary",
  });
  const pendingSecondRef = useRef(false);

  // Derive the active phase synchronously when `first` changes so pooled rows
  // never perform an extra useEffect re-render on recycle.
  const phase: Phase = phaseState.first === first ? phaseState.phase : "primary";
  if (phaseState.first !== first) {
    pendingSecondRef.current = false;
  }

  useEffect(() => {
    if (!pendingSecondRef.current || !second) return;
    pendingSecondRef.current = false;
    setPhaseState({ first, phase: "fallback" });
  }, [first, second]);

  // A URL known to fail is skipped as if its error had just fired. Checked once per
  // URL, so a re-render after the retry window doesn't swap a showing fallback back.
  const firstUsable = useMemo(() => usable(first), [first]);
  const secondUsable = useMemo(() => usable(second), [second]);
  const activeSrc: string | undefined =
    phase === "primary"
      ? (firstUsable ?? (first ? secondUsable : undefined))
      : phase === "fallback"
        ? secondUsable
        : undefined;

  return (
    <Avatar className={SIZE_CLASSES[size]}>
      {activeSrc ? (
        <AvatarImage
          key={activeSrc}
          src={activeSrc}
          alt={name}
          onLoadingStatusChange={(s) => {
            if (s !== "error") return;
            failedAt.set(activeSrc, Date.now());
            setPhaseState((prev) => {
              const p = prev.first === first ? prev.phase : "primary";
              if (p === "primary") {
                if (second) return { first, phase: "fallback" };
                if (fallbackSlot.mode === "chain") {
                  pendingSecondRef.current = true;
                }
                return { first, phase: "off" };
              }
              if (p === "fallback") return { first, phase: "off" };
              return prev;
            });
          }}
        />
      ) : null}
      <AvatarFallback className={FALLBACK_CLASSES[size]}>
        {initials(name)}
      </AvatarFallback>
    </Avatar>
  );
}
