import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { stageAll } from "@/lib/app-menu-actions";
import type { AppMenuState } from "@/lib/app-menu-state";

type Options = { id?: string; text?: string; items?: Options[]; action?: () => void };

const mock = vi.hoisted(() => ({
  state: {} as Record<string, unknown>,
  changed: (() => {}) as () => void,
  calls: [] as string[],
  roots: [] as { items: Options[] }[],
  language: "en",
  modal: false,
  document: { hidden: false },
}));
vi.stubGlobal("document", mock.document);
vi.mock("@/lib/open-layers", () => ({ modalOpen: () => mock.modal }));
vi.mock("@/lib/main-window", () => ({ focusMainWindow: () => void mock.calls.push("show window") }));
vi.mock("@/lib/router", () => ({ router: {} }));
vi.mock("@/lib/app-menu-actions");
vi.mock("@/lib/i18n", () => ({ default: { t: (key: string) => `${mock.language}:${key}` } }));
vi.mock("@/lib/app-menu-state", () => ({
  readAppMenuState: () => mock.state,
  watchAppMenuState: (onChange: () => void) => {
    mock.changed = onChange;
  },
}));
vi.mock("@tauri-apps/api/menu", () => {
  const handle = (options: Options) => ({
    get: async (id: string) => {
      const item = options.items?.find((child) => child.id === id);
      return item ? handle(item) : null;
    },
    close: async () => void mock.calls.push(`close ${options.id}`),
    setEnabled: async (on: boolean) => void mock.calls.push(`enabled ${options.id} ${on}`),
    setChecked: async (on: boolean) => void mock.calls.push(`checked ${options.id} ${on}`),
    setAsWindowsMenuForNSApp: async () => void mock.calls.push(`windows ${options.id}`),
    setAsHelpMenuForNSApp: async () => void mock.calls.push(`help ${options.id}`),
    setAsAppMenu: async () => {
      mock.calls.push(`install ${options.id}`);
      return handle({ id: "previous" });
    },
  });
  return {
    Menu: {
      new: async (options: { items: Options[] }) => {
        mock.roots.push(options);
        return handle({ id: `root${mock.roots.length}`, items: options.items });
      },
    },
  };
});

const STATE: AppMenuState = {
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
  recentRepos: [],
  otherRepos: false,
  route: "/",
  tab: "commit",
  tabHotkeys: {},
  sidebar: true,
  terminal: false,
  sideBySide: false,
  uiScale: 1,
  fetchPruneBranches: true,
  fetchPruneTags: false,
  pullStrategy: "merge",
  pushForceMode: "none",
  pushTagsMode: "none",
  pushAtomic: false,
  pushNoVerify: false,
  pushDryRun: false,
};

async function change(next: Partial<AppMenuState>, notifications = 1) {
  mock.calls = [];
  mock.state = { ...mock.state, ...next };
  for (let i = 0; i < notifications; i++) mock.changed();
  await vi.advanceTimersByTimeAsync(200);
  return mock.calls;
}

const find = (id: string, items = mock.roots[mock.roots.length - 1].items): Options | undefined =>
  items.flatMap((item) => [item, ...(item.items ? [find(id, item.items)] : [])]).find((item) => item?.id?.endsWith(`:${id}`));

beforeEach(async () => {
  vi.useFakeTimers();
  vi.resetModules();
  Object.assign(mock, { state: { ...STATE }, calls: [], roots: [], language: "en" });
  const { startMenuBar } = await import("@/lib/native-menu-bar");
  await startMenuBar();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("macOS menu bar", () => {
  it("installs the whole tree once and frees the default menu", () => {
    expect(mock.roots).toHaveLength(1);
    expect(mock.roots[0].items.map((item) => item.id)).toEqual([
      "bar1:app", "bar1:file", "bar1:edit", "bar1:view", "bar1:repository", "bar1:branch", "bar1:commit", "bar1:window", "bar1:help",
    ]);
    expect(mock.calls).toEqual(["install root1", "windows bar1:window", "help bar1:help", "close previous"]);
  });

  it("ignores changes that do not matter and updates single items in place", async () => {
    expect(await change({}, 5)).toEqual([]);
    expect(await change({ staged: false }, 5)).toEqual(["enabled bar1:repository.unstageAll false", "enabled bar1:commit.amend false"]);
    expect(await change({ tab: "history" })).toEqual(["checked bar1:view.commit false", "checked bar1:view.history true"]);
    expect(mock.roots).toHaveLength(1);
  });

  it("puts back a check mark that macOS toggled without a state change", async () => {
    mock.calls = [];
    find("view.commit")?.action?.();
    await vi.advanceTimersByTimeAsync(200);
    expect(mock.calls).toEqual(["checked bar1:view.commit true"]);
  });

  it("shows a hidden window first and leaves an open dialog alone", async () => {
    mock.calls = [];
    mock.document.hidden = true;
    find("repository.stageAll")?.action?.();
    expect(mock.calls).toEqual(["show window"]);
    expect(stageAll).toHaveBeenCalledOnce();
    mock.document.hidden = false;
    mock.modal = true;
    find("repository.stageAll")?.action?.();
    expect(stageAll).toHaveBeenCalledOnce();
    mock.modal = false;
    await vi.advanceTimersByTimeAsync(200);
  });

  it("rebuilds with fresh ids when texts or entries change", async () => {
    mock.language = "de";
    expect(await change({})).toEqual([
      "install root2", "windows bar2:window", "help bar2:help", "close previous", "close bar1:window", "close bar1:help", "close root1",
    ]);
    expect(find("file")?.text).toBe("de:appMenu.file");
    await change({ recentRepos: ["/work/other"] });
    expect(find("file.recent:/work/other")?.text).toBe("other");
    expect(mock.roots).toHaveLength(3);
  });
});
