import { readFileSync } from "node:fs";
import { normalizeHotkey } from "@tanstack/hotkeys";
import { beforeEach, describe, expect, it, vi } from "vitest";

import * as actions from "@/lib/app-menu-actions";
import {
  APP_MENU,
  menuItems,
  resolveAppMenu,
  runAppMenuCommand,
  type AppMenuCommand,
  type AppMenuNode,
  type AppMenuSurface,
  type MenuEntry,
} from "@/lib/app-menu";
import type { AppMenuState } from "@/lib/app-menu-state";
import { HOTKEY_DEFAULTS, resolveHotkeyBindings } from "@/lib/hotkey-prefs";
import { useRepoActions } from "@/lib/repo-actions";
import en from "@/locales/en.json";

const current = vi.hoisted(() => ({ state: null as unknown }));
vi.mock("@/lib/router", () => ({ router: {} }));
vi.mock("@/lib/app-menu-actions");
vi.mock("@/lib/app-menu-state", () => ({ readAppMenuState: () => current.state }));

const READY: AppMenuState = {
  platform: "mac",
  path: "/work/app",
  bare: false,
  unborn: false,
  branch: "main",
  busy: false,
  staged: true,
  unstaged: true,
  stashes: 1,
  operations: [],
  recentRepos: ["/work/other"],
  otherRepos: true,
  route: "/",
  tab: "commit",
  tabHotkeys: { commit: "sidebarSlot1", history: "sidebarSlot2" },
  terminal: false,
  sideBySide: false,
  uiScale: 1,
  activity: true,
  fetchPruneBranches: true,
  fetchPruneTags: false,
  pullStrategy: "merge",
  pushForceMode: "none",
  pushTagsMode: "none",
  pushAtomic: false,
  pushNoVerify: false,
  pushDryRun: false,
};
const NO_REPO: AppMenuState = { ...READY, path: null, branch: null, stashes: 0, tabHotkeys: {} };
const IN_PROGRESS: AppMenuState = {
  ...READY,
  operations: [
    { kind: "merge", conflicts: true },
    { kind: "rebase", conflicts: false },
    { kind: "cherryPick", conflicts: false },
  ],
};

type Item = Extract<MenuEntry, { kind: "item" }>;

const translate = (key: string) => key;

function resolve(state: AppMenuState, surface: AppMenuSurface = "bar", overrides = {}) {
  current.state = state;
  return resolveAppMenu(state, surface, translate, resolveHotkeyBindings(overrides));
}

function flatten(entries: readonly MenuEntry[]): MenuEntry[] {
  return entries.flatMap((entry) => (entry.kind === "submenu" ? [entry, ...flatten(entry.items)] : [entry]));
}

function items(state: AppMenuState, surface?: AppMenuSurface, overrides?: object): Map<string, Item> {
  const found = flatten(resolve(state, surface, overrides)).filter((entry): entry is Item => entry.kind === "item");
  return new Map(found.map((entry) => [entry.id, entry]));
}

function commands(state: AppMenuState): AppMenuCommand[] {
  const visit = (nodes: readonly AppMenuNode[]): AppMenuCommand[] =>
    nodes.flatMap((node) => {
      if (node === "separator" || "role" in node) return [];
      return "items" in node ? visit(menuItems(node, state)) : [node];
    });
  return visit(APP_MENU);
}

const hasKey = (key: string) =>
  typeof key.split(".").reduce<unknown>((node, part) => (node as Record<string, unknown> | undefined)?.[part], en) === "string";

beforeEach(() => vi.clearAllMocks());

describe("app menu", () => {
  it("uses only label keys that exist", () => {
    for (const state of [READY, IN_PROGRESS, { ...READY, platform: "windows" }, { ...READY, platform: "linux" },
      { ...READY, pushForceMode: "lease" }, { ...READY, pushForceMode: "force" }] as AppMenuState[]) {
      for (const surface of ["bar", "button"] as const) {
        const missing = flatten(resolve(state, surface))
          .filter((entry) => entry.kind !== "separator" && !("id" in entry && entry.id.startsWith("file.recent:")))
          .map((entry) => (entry as { label: string }).label)
          .filter((key) => !hasKey(key));
        expect(missing).toEqual([]);
      }
    }
  });

  it.each(["bar", "button"] as const)("has unique ids and shortcuts in the %s", (surface) => {
    const entries = flatten(resolve(IN_PROGRESS, surface));
    const ids = entries.flatMap((entry) => ("id" in entry ? [entry.id] : []));
    const chords = [...items(IN_PROGRESS, surface).values()].flatMap(({ chord }) => (chord ? [normalizeHotkey(chord)] : []));
    expect(ids).toEqual([...new Set(ids)]);
    expect(chords).toEqual([...new Set(chords)]);
  });

  it("keeps fixed shortcuts apart from every configurable default", () => {
    const defaults = new Set(Object.values(HOTKEY_DEFAULTS).map((chord) => normalizeHotkey(chord)));
    const fixed = commands(READY).flatMap(({ accelerator, alternates = [] }) => (accelerator ? [accelerator, ...alternates] : []));
    expect(fixed).toContain("Mod+-");
    expect(fixed.filter((chord) => defaults.has(normalizeHotkey(chord)))).toEqual([]);
  });

  it("follows the user's shortcuts and gives up a fixed one the user took", () => {
    const changed = items(READY, "bar", { remotePush: "Mod+Shift+U", openRepo: "Mod+-" });
    expect(changed.get("repository.push")?.chord).toBe("Mod+Shift+U");
    expect(changed.get("file.open")?.chord).toBe("Mod+-");
    expect(changed.get("view.zoomOut")?.chord).toBeUndefined();
  });

  it("disables what is impossible instead of hiding it", () => {
    const enabled = (state: AppMenuState) =>
      new Set([...items(state).values()].filter((entry) => entry.enabled).map((entry) => entry.id));
    const all = items(READY);
    expect([...all.keys()]).toEqual([...items(NO_REPO).keys()]);
    expect([...all.values()].filter((entry) => !entry.enabled).map((entry) => entry.id)).toEqual(["view.actualSize"]);

    const withoutRepo = enabled(NO_REPO);
    for (const id of ["file.open", "file.clone", "file.init", "file.switch", "view.dashboard", "help.center", "app.settings"]) {
      expect(withoutRepo).toContain(id);
    }
    for (const id of ["file.close", "view.commit", "repository.push", "branch.new", "commit.amend", "edit.undoGit", "edit.find"]) {
      expect(withoutRepo).not.toContain(id);
    }

    const bare = enabled({ ...READY, bare: true });
    expect(bare).toContain("repository.fetch");
    for (const id of ["repository.pull", "repository.stageAll", "repository.stash", "branch.switch", "commit.reset"]) {
      expect(bare).not.toContain(id);
    }

    const busy = enabled({ ...READY, busy: true });
    for (const id of ["repository.fetch", "repository.pull", "repository.push", "repository.pushWith"]) {
      expect(busy).not.toContain(id);
    }

    const clean = enabled({ ...READY, staged: false, unstaged: false, stashes: 0 });
    for (const id of ["repository.stageAll", "repository.unstageAll", "repository.stash", "repository.popStash", "commit.amend"]) {
      expect(clean).not.toContain(id);
    }

    const unborn = enabled({ ...READY, unborn: true });
    expect(unborn).toContain("repository.stageAll");
    for (const id of ["repository.push", "branch.new", "commit.tag", "view.reflog", "edit.undoGit"]) {
      expect(unborn).not.toContain(id);
    }
  });

  it("puts a running operation first and blocks Continue until conflicts are resolved", () => {
    const repository = resolve(IN_PROGRESS).find((entry) => entry.id === "repository");
    expect(repository?.items.slice(0, 10).map((entry) => ("id" in entry ? entry.id : entry.kind))).toEqual([
      "repository.mergeContinue", "repository.mergeAbort", "separator",
      "repository.rebaseContinue", "repository.rebaseSkip", "repository.rebaseAbort", "separator",
      "repository.cherryPickContinue", "repository.cherryPickSkip", "repository.cherryPickAbort",
    ]);
    const mergeContinue = items(IN_PROGRESS).get("repository.mergeContinue");
    expect(mergeContinue?.enabled).toBe(false);
    mergeContinue?.run();
    expect(actions.continueOperation).not.toHaveBeenCalled();
    current.state = { ...READY, operations: [{ kind: "merge", conflicts: false }] };
    mergeContinue?.run();
    expect(actions.continueOperation).toHaveBeenCalledWith("/work/app", "merge");
  });

  it("offers during an operation only what git accepts", () => {
    const blocked = (kind: "merge" | "rebase" | "cherryPick") => {
      const during = items({ ...READY, operations: [{ kind, conflicts: false }] });
      return [...items(READY).values()].filter((entry) => entry.enabled && !during.get(entry.id)?.enabled).map((entry) => entry.id);
    };
    const rebases = ["branch.rebase", "branch.rebaseInteractive"];
    expect(blocked("rebase")).toEqual(["repository.pull", "repository.pullWith", ...rebases]);
    expect(blocked("merge")).toEqual([
      "repository.pull", "repository.pullWith", "branch.merge", ...rebases, "commit.amend", "commit.revert", "commit.cherryPick",
    ]);
    expect(blocked("cherryPick")).toEqual(blocked("merge"));
  });

  it("starts only guided steps the command palette knows", () => {
    const palette = readFileSync("src/components/app/palette/git-flows.tsx", "utf8")
      + readFileSync("src/components/app/app-command-palette.tsx", "utf8");
    for (const state of [READY, IN_PROGRESS]) {
      current.state = state;
      for (const command of commands(state)) runAppMenuCommand(command);
    }
    const flows = vi.mocked(actions.startFlow).mock.calls.map(([id]) => id);
    expect(flows.length).toBeGreaterThan(15);
    expect(flows.filter((id) => !palette.includes(`"${id}"`))).toEqual([]);
  });

  it("closes an open palette before a picked command runs", () => {
    useRepoActions.setState({ paletteRequest: null });
    items(NO_REPO).get("view.history")?.run();
    expect(useRepoActions.getState().paletteRequest).toBeNull();
    items(READY).get("view.history")?.run();
    expect(useRepoActions.getState().paletteRequest).toBe("close");
  });

  it("leaves system-only entries to the menu bar and keeps the lost header icons reachable", () => {
    const button = resolve(READY, "button");
    expect(button.map((entry) => entry.id)).toEqual(["file", "edit", "view", "repository", "branch", "commit", "help"]);
    expect(flatten(button).some((entry) => entry.kind === "native")).toBe(false);
    for (const { items: children } of button) {
      expect(children[0].kind).not.toBe("separator");
      expect(children[children.length - 1].kind).not.toBe("separator");
    }
    const reachable = items(READY, "button");
    for (const id of ["file.settings", "view.dashboard", "view.hub", "view.inbox", "view.activity", "help.center"]) {
      expect(reachable.get(id)?.enabled).toBe(true);
    }
  });
});
