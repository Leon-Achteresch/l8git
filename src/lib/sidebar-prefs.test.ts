import { beforeEach, describe, expect, it, vi } from "vitest";

const setItem = vi.hoisted(() => {
  const write = vi.fn();
  vi.stubGlobal("localStorage", { getItem: () => null, setItem: write, removeItem: () => undefined });
  return write;
});

import { useSidebarPrefs } from "@/lib/sidebar-prefs";

beforeEach(() => {
  useSidebarPrefs.setState({ closedBranchGroups: [] });
  setItem.mockClear();
});

describe("setBranchGroupsOpen", () => {
  it("applies all groups of a section in one storage write", () => {
    useSidebarPrefs.getState().setBranchGroupsOpen({ "local:feat": false, "local:fix": false, "local:chore": true });
    expect(useSidebarPrefs.getState().closedBranchGroups).toEqual(["local:feat", "local:fix"]);
    expect(setItem).toHaveBeenCalledTimes(1);
  });

  it("reopens groups without touching other sections or duplicating entries", () => {
    useSidebarPrefs.setState({ closedBranchGroups: ["remote:feat", "local:feat", "local:fix"] });
    useSidebarPrefs.getState().setBranchGroupsOpen({ "local:feat": true, "local:fix": false });
    expect(useSidebarPrefs.getState().closedBranchGroups).toEqual(["remote:feat", "local:fix"]);
  });

  it("keeps the list identity when nothing changes", () => {
    const closed = ["local:feat"];
    useSidebarPrefs.setState({ closedBranchGroups: closed });
    useSidebarPrefs.getState().setBranchGroupsOpen({ "local:feat": false, "local:fix": true });
    expect(useSidebarPrefs.getState().closedBranchGroups).toBe(closed);
  });
});
