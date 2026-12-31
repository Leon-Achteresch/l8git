import { HotkeyManager, normalizeHotkey, type HotkeyChord } from "@tanstack/hotkeys";

import { APP_MENU, menuItems, runAppMenuCommand, type AppMenuCommand, type AppMenuNode } from "@/lib/app-menu";
import { readAppMenuState } from "@/lib/app-menu-state";
import { resolveHotkeyBindings, useHotkeyPrefs, type HotkeyActionId } from "@/lib/hotkey-prefs";
import { nativeMenusEnabled } from "@/lib/native-menu-mode";
import { behindLayer } from "@/lib/open-layers";

const MENU_HOTKEYS: ReadonlySet<unknown> = new Set<HotkeyActionId>([
  "remotePush",
  "remotePull",
  "remoteFetch",
  "stashChanges",
  "commitFilter",
  "focusCommitMessage",
]);

function menuCommands(): AppMenuCommand[] {
  const state = readAppMenuState();
  const commands = (nodes: readonly AppMenuNode[]): AppMenuCommand[] =>
    nodes.flatMap((node) => {
      if (node === "separator" || "role" in node) return [];
      return "items" in node ? commands(menuItems(node, state)) : [node];
    });
  return commands(APP_MENU);
}

function menuChords(command: AppMenuCommand): string[] {
  const bindings = resolveHotkeyBindings(useHotkeyPrefs.getState().overrides);
  if (MENU_HOTKEYS.has(command.hotkey)) return [bindings[command.hotkey as HotkeyActionId]];
  if (!command.accelerator) return [];
  const bound = new Set(Object.values(bindings).map((chord) => normalizeHotkey(chord)));
  return [command.accelerator, ...(command.alternates ?? [])].filter((chord) => !bound.has(normalizeHotkey(chord)));
}

function registerMenuHotkeys() {
  const isMac = readAppMenuState().platform === "mac";
  return menuCommands().flatMap((command) =>
    menuChords(command).map((chord) =>
      HotkeyManager.getInstance().register(
        chord as HotkeyChord,
        (event) => {
          if (!isMac && event.target instanceof Element && event.target.closest(".xterm")) return;
          if ((command.hotkey && behindLayer(event)) || runAppMenuCommand(command)) event.preventDefault();
        },
        { preventDefault: false, ignoreDefaultPrevented: true },
      )),
  );
}

export async function startAppMenu() {
  let registrations = registerMenuHotkeys();
  useHotkeyPrefs.subscribe((state, previous) => {
    if (state.overrides === previous.overrides) return;
    for (const registration of registrations) registration.unregister();
    registrations = registerMenuHotkeys();
  });
  if (!nativeMenusEnabled()) return;
  const [{ startMenuBar }] = await Promise.all([import("@/lib/native-menu-bar"), import("@/lib/native-menu-collect")]);
  await startMenuBar();
}
