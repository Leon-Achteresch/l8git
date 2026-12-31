import { beforeEach, expect, it, vi } from "vitest";

import { goTo, openCommandLog, openReflog, openTimeTravel, showBlame, showTab } from "@/lib/app-menu-actions";
import { useUiStore } from "@/lib/ui-store";

vi.mock("@/routeTree.gen", async () => {
  const { createRootRoute, createRoute } = await import("@tanstack/react-router");
  const root = createRootRoute();
  const page = (path: string) => createRoute({ getParentRoute: () => root, path });
  return { routeTree: root.addChildren([page("/"), page("/settings")]) };
});

const REPO = "/work/app";
const NONE = { reflogViewPath: null, timeTravelPath: null, commandLogOpen: false, blameEditorPath: null };
const openPages = () => {
  const { reflogViewPath, timeTravelPath, commandLogOpen, blameEditorPath } = useUiStore.getState();
  return { reflogViewPath, timeTravelPath, commandLogOpen, blameEditorPath };
};

beforeEach(() => useUiStore.getState().closePages());

it("leaves every full-screen page when the app jumps to a view", () => {
  for (const open of [() => openReflog(REPO), () => openTimeTravel(REPO), openCommandLog, () => showBlame(REPO)]) {
    for (const jump of [() => showTab("history"), () => goTo("/settings")]) {
      open();
      expect(openPages()).not.toEqual(NONE);
      jump();
      expect(openPages()).toEqual(NONE);
    }
  }
});

it("shows one full-screen page at a time", () => {
  openReflog(REPO);
  openTimeTravel(REPO);
  expect(openPages()).toEqual({ ...NONE, timeTravelPath: REPO });
  openCommandLog();
  expect(openPages()).toEqual({ ...NONE, commandLogOpen: true });
  showBlame(REPO);
  expect(openPages()).toEqual({ ...NONE, blameEditorPath: REPO });
});
