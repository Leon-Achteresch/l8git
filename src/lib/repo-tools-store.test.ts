import { beforeEach, expect, it, vi } from "vitest";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
import { useRepoToolsStore } from "./repo-tools-store";

const tool = (label: string) => [{ name: "lint", available: true, actions: [{ label, run: "bun run lint" }] }];

beforeEach(() => {
  invoke.mockReset();
  useRepoToolsStore.setState({ toolsByPath: {} });
});

it("keeps the stored tools when a reload returns the same manifest", async () => {
  invoke.mockImplementation(async () => tool("Lint"));
  await useRepoToolsStore.getState().loadTools("/repo");
  const first = useRepoToolsStore.getState().toolsByPath;
  await useRepoToolsStore.getState().loadTools("/repo");
  expect(first["/repo"]).toEqual(tool("Lint"));
  expect(useRepoToolsStore.getState().toolsByPath).toBe(first);
});

it("replaces the stored tools when the manifest changed", async () => {
  invoke.mockResolvedValueOnce(tool("Lint")).mockResolvedValueOnce(tool("Check"));
  await useRepoToolsStore.getState().loadTools("/repo");
  await useRepoToolsStore.getState().loadTools("/repo");
  expect(useRepoToolsStore.getState().toolsByPath["/repo"]).toEqual(tool("Check"));
});
