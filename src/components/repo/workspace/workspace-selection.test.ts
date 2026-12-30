import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => undefined, removeItem: () => undefined });
});

import { useRepoStore, type RepoInfo, type StatusEntry } from "@/lib/repo-store";
import { forgetRepoViewState, readRepoViewState } from "@/lib/repo-view-state";
import { useUiStore } from "@/lib/ui-store";
import { useWorkspacePrefs } from "@/lib/workspace-prefs";
import { lastWorkspaceTab, nextRowIndex, openingTab } from "./workspace-selection";

const commits = [{}] as RepoInfo["commits"];

describe("openingTab", () => {
  it("shows changes first, then the newest commit", () => {
    expect(openingTab({ commits }, 3, undefined)).toBe("commit");
    expect(openingTab({ commits }, 0, undefined)).toBe("history");
  });

  it("waits until the repository and its status are known", () => {
    expect(openingTab(undefined, 2, undefined)).toBeNull();
    expect(openingTab({ commits }, undefined, undefined)).toBeNull();
  });

  it("restores the last state of the session", () => {
    expect(openingTab({ commits }, 3, "history")).toBe("history");
    expect(openingTab(undefined, undefined, "commit")).toBe("commit");
  });

  it("handles repositories without a working copy or without commits", () => {
    expect(openingTab({ commits, is_bare: true }, undefined, "commit")).toBe("history");
    expect(openingTab({ commits: [] }, 0, undefined)).toBe("commit");
  });
});

describe("nextRowIndex", () => {
  it("moves by rows and pages and stops at both ends", () => {
    expect(nextRowIndex("ArrowDown", 0, 5, 2)).toBe(1);
    expect(nextRowIndex("ArrowDown", 4, 5, 2)).toBe(4);
    expect(nextRowIndex("ArrowUp", 0, 5, 2)).toBe(0);
    expect(nextRowIndex("PageDown", 1, 5, 2)).toBe(3);
    expect(nextRowIndex("PageUp", 1, 5, 2)).toBe(0);
    expect(nextRowIndex("Home", 3, 5, 2)).toBe(0);
    expect(nextRowIndex("End", 0, 5, 2)).toBe(4);
  });

  it("starts at the first row without a selection and ignores other keys and empty lists", () => {
    expect(nextRowIndex("ArrowDown", -1, 5, 2)).toBe(0);
    expect(nextRowIndex("a", 1, 5, 2)).toBeNull();
    expect(nextRowIndex("ArrowDown", -1, 0, 2)).toBeNull();
  });
});

describe("opening a repository", () => {
  const repo = (path: string) => ({ path, branch: "main", commits, branches: [], tags: [] }) as RepoInfo;
  const changed = [{ path: "a.txt" }] as StatusEntry[];
  const tab = () => useUiStore.getState().sidebarTab;

  beforeEach(() => {
    vi.useFakeTimers();
    ["/one", "/two"].forEach(forgetRepoViewState);
    useWorkspacePrefs.setState({ shellLayout: "focus" });
    useRepoStore.setState({ activePath: null, repos: { "/one": repo("/one"), "/two": repo("/two") }, status: {} });
    useUiStore.setState({ sidebarTab: "history", openingPath: null });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("waits for the status and then picks the changes", () => {
    useRepoStore.setState({ activePath: "/one" });
    expect(useUiStore.getState().openingPath).toBe("/one");
    useRepoStore.setState({ status: { "/one": changed } });
    expect(tab()).toBe("commit");
    expect(useUiStore.getState().openingPath).toBeNull();
  });

  it("keeps what the user picked while the status was loading", () => {
    useRepoStore.setState({ activePath: "/one" });
    useUiStore.getState().setSidebarTab("history");
    useRepoStore.setState({ status: { "/one": changed } });
    expect(tab()).toBe("history");
  });

  it("falls back to the newest commit when the status takes too long", () => {
    useRepoStore.setState({ activePath: "/one" });
    vi.runAllTimers();
    useRepoStore.setState({ status: { "/one": changed } });
    expect(tab()).toBe("history");
    expect(useUiStore.getState().openingPath).toBeNull();
  });

  it("remembers the state of every repository", () => {
    useRepoStore.setState({ activePath: "/one", status: { "/one": changed, "/two": [] } });
    expect(tab()).toBe("commit");
    useRepoStore.setState({ activePath: "/two" });
    expect(tab()).toBe("history");
    useRepoStore.setState({ status: { "/one": [], "/two": changed }, activePath: "/one" });
    expect(tab()).toBe("commit");
    useRepoStore.setState({ activePath: "/two" });
    expect(tab()).toBe("history");
  });

  it("leaves other panels and other layouts alone", () => {
    useUiStore.getState().setSidebarTab("pr");
    useRepoStore.setState({ activePath: "/one", status: { "/one": changed } });
    expect(tab()).toBe("pr");
    expect(lastWorkspaceTab("/one")).toBe("commit");
    useWorkspacePrefs.setState({ shellLayout: "rail" });
    useUiStore.getState().setSidebarTab("history");
    useRepoStore.setState({ activePath: "/two", status: { "/two": changed } });
    expect(tab()).toBe("history");
    expect(readRepoViewState("/two").workspaceTab).toBeUndefined();
  });
});
