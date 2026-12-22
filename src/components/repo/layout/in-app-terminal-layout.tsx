import { lazy, Suspense, type ReactNode } from "react";
import { useHotkeys } from "@tanstack/react-hotkeys";
import { useTranslation } from "react-i18next";

import { useHotkeyBindings } from "@/lib/hotkey-prefs";
import { useTerminalStore } from "@/lib/terminal-store";
import { useEverTrue } from "@/lib/use-ever-true";

// Defer loading react-resizable-panels (~49 KB) until the user opens the
// embedded terminal for the first time, keeping startup lean.
const InAppTerminalSplit = lazy(() =>
  import("./in-app-terminal-split").then((module) => ({
    default: module.InAppTerminalSplit,
  })),
);

export function InAppTerminalLayout({
  path,
  children,
}: {
  path: string;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const terminalVisible = useTerminalStore((state) => !!state.visibleByPath[path]);
  const terminalEverUsed = useEverTrue(terminalVisible);
  const toggleVisible = useTerminalStore((state) => state.toggleVisible);
  const bindings = useHotkeyBindings();

  useHotkeys([
    {
      hotkey: bindings.terminalToggle,
      callback: () => toggleVisible(path),
      options: {
        enabled: !!path,
        ignoreInputs: false,
        meta: { name: t("hotkeys.terminalToggle") },
      },
    },
  ], { preventDefault: true });

  const plainContent = (
    <div className="relative flex h-full w-full min-h-0 flex-col overflow-hidden">
      {children}
    </div>
  );

  if (!terminalEverUsed) return plainContent;

  return (
    <Suspense fallback={plainContent}>
      <InAppTerminalSplit path={path} terminalVisible={terminalVisible}>
        {children}
      </InAppTerminalSplit>
    </Suspense>
  );
}
