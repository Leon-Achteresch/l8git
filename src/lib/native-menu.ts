import { LogicalPosition } from "@tauri-apps/api/dpi";
import {
  Menu,
  type CheckMenuItemOptions,
  type MenuItemOptions,
  type PredefinedMenuItemOptions,
  type SubmenuOptions,
} from "@tauri-apps/api/menu";
import { parseHotkey } from "@tanstack/hotkeys";

import type { MenuEntry } from "@/lib/app-menu";
import { withNativeMenuLock } from "@/lib/native-menu-mode";

type NativeItem = MenuItemOptions | CheckMenuItemOptions | PredefinedMenuItemOptions | SubmenuOptions;

const MAX_LABEL = 72;
const PICK_GRACE_MS = 120;
const CLOSE_DELAY_MS = 1000;

export function nativeLabel(label: string): string {
  const half = MAX_LABEL / 2;
  const short = label.length > MAX_LABEL ? `${label.slice(0, half)}…${label.slice(1 - half)}` : label;
  return short.replace(/&/g, "&&");
}

export function nativeAccelerator(chord: string | undefined): string | undefined {
  if (!chord) return undefined;
  const { ctrl, alt, shift, meta, key, code } = parseHotkey(chord, "mac");
  const main = code ?? (key === "+" ? "=" : key);
  if (!main || !(ctrl || alt || meta || /^F\d+$/.test(main))) return undefined;
  return [ctrl && "Ctrl", alt && "Alt", shift && "Shift", meta && "Cmd", main].filter(Boolean).join("+");
}

export type MenuPick = Extract<MenuEntry, { kind: "item" }>;

type ItemHooks = { id?: (id: string) => string; onPick: (entry: MenuPick) => void };

export function nativeItems(entries: readonly MenuEntry[], hooks: ItemHooks): NativeItem[] {
  return entries.map((entry): NativeItem => {
    if (entry.kind === "separator") return { item: "Separator" };
    const text = nativeLabel(entry.label);
    if (entry.kind === "label") return { text, enabled: false };
    if (entry.kind === "native") {
      return { item: entry.role === "About" ? { About: null } : entry.role, text };
    }
    const id = hooks.id?.(entry.id);
    if (entry.kind === "submenu") return { id, text, enabled: entry.enabled, items: nativeItems(entry.items, hooks) };
    const item: MenuItemOptions = {
      id,
      text,
      enabled: entry.enabled,
      accelerator: nativeAccelerator(entry.chord),
      action: () => hooks.onPick(entry),
    };
    return entry.checked === undefined ? item : { ...item, checked: entry.checked };
  });
}

let disarmPointerRepair = () => {};

function repairNextPointerDown() {
  disarmPointerRepair();
  let delivered = false;
  const onPointerDown = () => {
    delivered = true;
  };
  const onMouseDown = (event: MouseEvent) => {
    disarmPointerRepair();
    if (delivered) return;
    const { clientX, clientY, screenX, screenY, button, ctrlKey, shiftKey, altKey, metaKey } = event;
    const accepted = event.target?.dispatchEvent(new PointerEvent("pointerdown", {
      bubbles: true,
      cancelable: true,
      composed: true,
      view: window,
      pointerId: 1,
      pointerType: "mouse",
      isPrimary: true,
      buttons: button === 2 ? 2 : 1,
      clientX, clientY, screenX, screenY, button, ctrlKey, shiftKey, altKey, metaKey,
    }));
    if (accepted) return;
    event.preventDefault();
    event.stopImmediatePropagation();
  };
  window.addEventListener("pointerdown", onPointerDown, true);
  window.addEventListener("mousedown", onMouseDown, true);
  disarmPointerRepair = () => {
    window.removeEventListener("pointerdown", onPointerDown, true);
    window.removeEventListener("mousedown", onMouseDown, true);
  };
}

export async function popupNativeMenu(
  entries: readonly MenuEntry[],
  at: { x: number; y: number },
): Promise<MenuPick | undefined> {
  let settled = false;
  let picked: MenuPick | undefined;
  let announcePick = () => {};
  const pick = new Promise<void>((resolve) => {
    announcePick = resolve;
  });
  const onPick = (entry: MenuPick) => {
    if (settled) entry.run();
    else picked = entry;
    announcePick();
  };
  await withNativeMenuLock(async () => {
    const menu = await Menu.new({ items: nativeItems(entries, { onPick }) });
    try {
      repairNextPointerDown();
      await menu.popup(new LogicalPosition(at.x, at.y));
    } finally {
      setTimeout(() => void withNativeMenuLock(() => menu.close()), CLOSE_DELAY_MS);
    }
  });
  await Promise.race([pick, new Promise((resolve) => setTimeout(resolve, PICK_GRACE_MS))]);
  settled = true;
  return picked;
}
