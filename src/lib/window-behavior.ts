import { getCurrentWindow } from "@tauri-apps/api/window";

import { repoLabel, useRepoStore } from "@/lib/repo-store";

const EDITABLE = "input, textarea, [contenteditable]:not([contenteditable='false']), .monaco-editor, .xterm";

const isEditable = (target: EventTarget | null) => target instanceof Element && target.closest(EDITABLE) !== null;

export function keepSystemMenuForText(event: MouseEvent) {
  if (event.defaultPrevented || isEditable(event.target)) return;
  const selection = window.getSelection();
  if (selection && !selection.isCollapsed && selection.containsNode(event.target as Node, true)) return;
  event.preventDefault();
}

export function keepPageUnselected(event: KeyboardEvent) {
  if (event.defaultPrevented || event.altKey || event.shiftKey || !(event.metaKey || event.ctrlKey)) return;
  if (event.key.toLowerCase() === "a" && !isEditable(event.target)) event.preventDefault();
}

export function windowTitle(activePath: string | null) {
  return activePath ? `${repoLabel(activePath)} – l8git` : "l8git";
}

export function armWindowBehavior() {
  if (!import.meta.env.DEV) window.addEventListener("contextmenu", keepSystemMenuForText);
  window.addEventListener("keydown", keepPageUnselected);
  let shown = "";
  const syncTitle = () => {
    const title = windowTitle(useRepoStore.getState().activePath);
    if (title === shown) return;
    shown = title;
    void getCurrentWindow().setTitle(title).catch((error) => console.error("[l8git] Window title failed", error));
  };
  useRepoStore.subscribe(syncTitle);
  syncTitle();
}
