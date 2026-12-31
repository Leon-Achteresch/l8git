import { Menu, type CheckMenuItem, type MenuItem, type Submenu } from "@tauri-apps/api/menu";

import { readAppMenu, type MenuEntry } from "@/lib/app-menu";
import { watchAppMenuState } from "@/lib/app-menu-state";
import { focusMainWindow } from "@/lib/main-window";
import { nativeItems, type MenuPick } from "@/lib/native-menu";
import { withNativeMenuLock } from "@/lib/native-menu-mode";
import { modalOpen } from "@/lib/open-layers";

type Handle = MenuItem | CheckMenuItem | Submenu;
type Sent = { parent: string | null; enabled: boolean; checked?: boolean };
type Bar = { prefix: string; shape: string; menu: Menu; sent: Map<string, Sent>; handles: Map<string, Handle> };

const SYNC_DELAY_MS = 150;

let bar: Bar | null = null;
let builds = 0;
let scheduled = false;

function shapeOf(entries: readonly MenuEntry[]): string {
  return JSON.stringify(entries, (key, value) => (key === "enabled" || key === "checked" ? undefined : value));
}

function statesOf(entries: readonly MenuEntry[], parent: string | null = null): [string, Sent][] {
  return entries.flatMap((entry): [string, Sent][] => {
    if (entry.kind === "item") return [[entry.id, { parent, enabled: entry.enabled, checked: entry.checked }]];
    if (entry.kind !== "submenu") return [];
    return [[entry.id, { parent, enabled: entry.enabled }], ...statesOf(entry.items, entry.id)];
  });
}

async function handleOf(current: Bar, id: string): Promise<Handle> {
  const known = current.handles.get(id);
  if (known) return known;
  const parentId = current.sent.get(id)?.parent;
  const parent = parentId ? ((await handleOf(current, parentId)) as Submenu) : current.menu;
  const handle = (await parent.get(current.prefix + id)) as Handle | null;
  if (!handle) throw new Error(`Menu item ${id} is missing`);
  current.handles.set(id, handle);
  return handle;
}

function onPick(entry: MenuPick) {
  const sent = bar?.sent.get(entry.id);
  if (sent?.checked !== undefined) sent.checked = !sent.checked;
  if (document.hidden) focusMainWindow();
  if (!modalOpen()) entry.run();
  scheduleSync();
}

async function release(resources: (Handle | Menu | null | undefined)[]) {
  for (const resource of resources) await resource?.close();
}

async function build(shape: string, entries: readonly MenuEntry[]) {
  const prefix = `bar${++builds}:`;
  const menu = await Menu.new({ items: nativeItems(entries, { id: (id) => prefix + id, onPick }) });
  const replaced = await menu.setAsAppMenu();
  const old = bar;
  bar = { prefix, shape, menu, sent: new Map(statesOf(entries)), handles: new Map() };
  await ((await handleOf(bar, "window")) as Submenu).setAsWindowsMenuForNSApp();
  await ((await handleOf(bar, "help")) as Submenu).setAsHelpMenuForNSApp();
  await release([replaced, ...(old?.handles.values() ?? []), old?.menu]);
}

async function patch(current: Bar, entries: readonly MenuEntry[]) {
  for (const [id, { enabled, checked }] of statesOf(entries)) {
    const sent = current.sent.get(id);
    if (!sent) continue;
    if (sent.enabled !== enabled) {
      await (await handleOf(current, id)).setEnabled(enabled);
      sent.enabled = enabled;
    }
    if (checked !== undefined && sent.checked !== checked) {
      await ((await handleOf(current, id)) as CheckMenuItem).setChecked(checked);
      sent.checked = checked;
    }
  }
}

async function sync() {
  const entries = readAppMenu("bar");
  const shape = shapeOf(entries);
  if (bar?.shape === shape) await patch(bar, entries);
  else await build(shape, entries);
}

function scheduleSync() {
  if (scheduled) return;
  scheduled = true;
  setTimeout(() => {
    withNativeMenuLock(() => {
      scheduled = false;
      return sync();
    }).catch((error) => console.error("[l8git] Menu bar update failed", error));
  }, SYNC_DELAY_MS);
}

export async function startMenuBar() {
  watchAppMenuState(scheduleSync);
  await withNativeMenuLock(sync);
}
