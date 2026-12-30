import { lazy, startTransition, Suspense, useCallback, useEffect, useState, type CSSProperties } from "react";
import { Search } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useHotkeys } from "@tanstack/react-hotkeys";
import { Button } from "@/components/ui/button";
import { useHotkeyBindings } from "@/lib/hotkey-prefs";
import { useRepoActions } from "@/lib/repo-actions";
import { useEverTrue } from "@/lib/use-ever-true";
import { cn } from "@/lib/utils";
import type { PaletteMode, PaletteRequest } from "./app-command-palette";

const AppCommandPalette = lazy(() => import("./app-command-palette").then(m => ({ default: m.AppCommandPalette })));
const IS_MAC = typeof navigator !== "undefined" && /Mac|iPhone|iPad|iPod/i.test(navigator.platform);
const MOD_KEY = IS_MAC ? "⌘" : "Ctrl";

export function AppHeaderSearch({ variant = "pill" }: { variant?: "pill" | "wide" | "icon" } = {}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [request, setRequest] = useState<PaletteRequest>({ mode: "search", flowId: null, nonce: 0 });
  const used = useEverTrue(open);
  const bindings = useHotkeyBindings();
  const show = useCallback((mode: PaletteMode, flowId: string | null = null) => {
    const update = () => {
      setRequest(previous => ({ mode, flowId, nonce: previous.nonce + 1 }));
      setOpen(true);
    };
    if (used) update();
    else startTransition(update);
  }, [used]);
  const requested = useRepoActions(s => s.paletteRequest);
  useEffect(() => {
    if (!requested) return;
    useRepoActions.getState().clearPaletteRequest();
    if (requested === "close") setOpen(false);
    else show(requested.mode, requested.flowId);
  }, [requested, show]);
  const toggle = (mode: PaletteMode) => () => {
    if (open && request.mode === mode) setOpen(false);
    else show(mode);
  };
  const options = (name: string) => ({ preventDefault: true, meta: { name: t(name) } });
  const outsideTerminal = (name: string, action: () => void) => ({
    callback: (event: KeyboardEvent) => {
      if (!IS_MAC && event.target instanceof Element && event.target.closest(".xterm")) return;
      event.preventDefault();
      action();
    },
    options: { preventDefault: false, meta: { name: t(name) } },
  });
  useHotkeys([
    { hotkey: bindings.commandPalette, callback: toggle("search"), options: options("hotkeys.commandPalette") },
    { hotkey: bindings.commandPaletteCommands, ...outsideTerminal("hotkeys.commandPaletteCommands", toggle("commands")) },
    { hotkey: bindings.commandPaletteCommandsAlt, ...outsideTerminal("hotkeys.commandPaletteCommandsAlt", toggle("commands")) },
    { hotkey: bindings.paletteCheckout, ...outsideTerminal("hotkeys.paletteCheckout", () => show("commands", "cmd:checkout")) },
    { hotkey: bindings.paletteCreateBranch, ...outsideTerminal("hotkeys.paletteCreateBranch", () => show("commands", "cmd:create-branch")) },
    { hotkey: bindings.paletteSwitchRepo, ...outsideTerminal("hotkeys.paletteSwitchRepo", () => show("commands", "cmd:switch-repo")) },
  ]);

  return <>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        onClick={() => show("search")}
        style={{ WebkitAppRegion: "no-drag" } as CSSProperties}
        aria-label={t("appSearch.triggerPlaceholder")}
        title={`${t("appSearch.triggerPlaceholder")} (${MOD_KEY}K)`}
        className={cn(
          "gap-2 text-muted-foreground hover:bg-muted hover:text-foreground",
          variant === "pill" && "h-7 max-w-[220px] rounded-full border border-border/60 bg-muted/40 px-2.5",
          variant === "wide" && "h-8 w-full max-w-[380px] justify-start rounded-xl border border-border/50 bg-foreground/[0.035] px-2.5",
          variant === "icon" && "size-8 rounded-xl p-0",
        )}
      >
        <Search className="size-3.5 shrink-0" strokeWidth={1.75} />
        {variant !== "icon" && (
          <>
            <span
              className={cn(
                "min-w-0 truncate text-[0.6875rem] font-normal",
                variant === "pill" ? "hidden lg:inline" : "flex-1 text-left text-xs",
              )}
            >
              {t("appSearch.triggerPlaceholder")}
            </span>
            <kbd
              className={cn(
                "rounded-md bg-background/80 px-1 py-px font-sans text-[0.625rem] text-muted-foreground/80",
                variant === "pill" ? "hidden lg:inline" : "ms-auto shrink-0",
              )}
            >
              {MOD_KEY}K
            </kbd>
          </>
        )}
      </Button>

    <Suspense fallback={null}>{used && <AppCommandPalette open={open} setOpen={setOpen} request={request} />}</Suspense>
  </>;
}
