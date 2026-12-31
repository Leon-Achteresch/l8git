import { validateHotkey } from "@tanstack/hotkeys";

import type { MenuEntry } from "@/lib/app-menu";
import { popupNativeMenu } from "@/lib/native-menu";
import { menuParts, setNativeMenus, type MenuPartKind } from "@/lib/native-menu-mode";

const INTERACTIVE = "a, button, input, select, textarea, [contenteditable]";
const MODIFIERS: Record<string, string> = { "⌘": "Mod+", "⇧": "Shift+", "⌥": "Alt+", "⌃": "Control+" };

const kindOf = (element: Element) => element.getAttribute("data-menu-part") as MenuPartKind | null;
const partIn = (element: Element, kind: MenuPartKind) => element.querySelector(`[data-menu-part="${kind}"]`);
const propsOf = (element: Element) => menuParts.get(element) ?? {};

function textOf(node: Node, spaced = false): string {
  if (node instanceof Text) return node.data;
  if (!(node instanceof HTMLElement) || node.getAttribute("aria-hidden") === "true" || kindOf(node) === "shortcut") return "";
  let text = "";
  let previous: Node | undefined;
  for (const child of node.childNodes) {
    const part = textOf(child);
    if (!part) continue;
    const texts = Number(child instanceof Text) + Number(previous instanceof Text);
    if (previous && (texts === 0 || (spaced && texts === 1))) text += " ";
    text += part;
    previous = child;
  }
  return text;
}

const labelOf = (element: Element) => textOf(element, true).replace(/\s+/g, " ").trim();

function chordOf(element: Element): string | undefined {
  const hints = partIn(element, "shortcut")?.textContent?.split("·") ?? [];
  const chords = hints.map((hint) => hint.replace(/[⌘⇧⌥⌃]/g, (symbol) => MODIFIERS[symbol]).replace(/\s/g, ""));
  return chords.reverse().find((chord) => validateHotkey(chord).valid);
}

function select(element: Element): boolean {
  const { checked, value, onCheckedChange, onSelect } = propsOf(element);
  const event = new Event("menu.itemSelect", { bubbles: true, cancelable: true });
  onSelect?.(event);
  onCheckedChange?.(checked !== true);
  const group = element.closest('[data-menu-part="radioGroup"]');
  if (group && value !== undefined) propsOf(group).onValueChange?.(value);
  return event.defaultPrevented;
}

function readItem(element: Element, checked?: boolean): MenuEntry[] | null {
  const { asChild, disabled, onClick } = propsOf(element);
  const label = labelOf(element);
  if (asChild || onClick || !label) return null;
  return [{
    kind: "item",
    id: "",
    label,
    chord: chordOf(element),
    enabled: !disabled,
    checked,
    run: () => select(element),
  }];
}

function readSubmenu(element: Element): MenuEntry[] | null {
  const { open, onOpenChange } = propsOf(element);
  const trigger = partIn(element, "subTrigger");
  const content = partIn(element, "subContent");
  const items = content && readEntries(content);
  if (open !== undefined || onOpenChange || !trigger || !items?.length) return null;
  return [{ kind: "submenu", id: "", label: labelOf(trigger), enabled: !propsOf(trigger).disabled, items }];
}

function readPart(element: Element): MenuEntry[] | null {
  switch (kindOf(element)) {
    case "item":
      return readItem(element);
    case "checkbox":
      return readItem(element, propsOf(element).checked === true);
    case "radio": {
      const group = element.closest('[data-menu-part="radioGroup"]');
      return group && readItem(element, propsOf(group).value === propsOf(element).value);
    }
    case "label":
      return [{ kind: "label", label: labelOf(element) }];
    case "separator":
      return [{ kind: "separator" }];
    case "sub":
      return readSubmenu(element);
    default: {
      const nested = readEntries(element);
      return nested?.length ? nested : null;
    }
  }
}

function readEntries(parent: Element): MenuEntry[] | null {
  const entries: MenuEntry[] = [];
  for (const node of parent.childNodes) {
    if (node instanceof Text && !node.data.trim()) continue;
    const read = node instanceof Element ? readPart(node) : null;
    if (!read) return null;
    entries.push(...read);
  }
  return entries;
}

export function collectMenu(root: Element): MenuEntry[] | null {
  const entries = root.querySelector(INTERACTIVE) ? null : readEntries(root);
  return entries?.length ? entries : null;
}

export async function popupCollectedMenu(root: Element, at: { x: number; y: number }): Promise<boolean> {
  const entries = collectMenu(root);
  if (!entries) return false;
  const picked = await popupNativeMenu(entries, at).catch((error) => {
    console.error("[l8git] Native menu failed", error);
    setNativeMenus(false);
    return null;
  });
  return picked !== null && picked?.run() !== true;
}
