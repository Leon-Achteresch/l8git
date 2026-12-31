import { expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  invoke: vi.fn<() => Promise<string[]>>(),
  listen: vi.fn(async (_event: string, _handler: () => void) => {}),
  addRepo: vi.fn(async (path: string) => (path === "/broken" ? null : path)),
  navigate: vi.fn(async () => {}),
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: mocks.invoke }));
vi.mock("@tauri-apps/api/event", () => ({ listen: mocks.listen }));
vi.mock("@/lib/repo-store", () => ({ useRepoStore: { getState: () => ({ addRepo: mocks.addRepo }) } }));
vi.mock("@/lib/router", () => ({ router: { navigate: mocks.navigate } }));

import { armOpenRequests } from "./open-requests";

it("opens folders given at launch and later, and shows only the ones that worked", async () => {
  mocks.invoke.mockResolvedValueOnce(["/one"]);
  armOpenRequests();
  await vi.waitFor(() => expect(mocks.navigate).toHaveBeenCalledOnce());
  mocks.invoke.mockResolvedValueOnce(["/broken", "/two"]);
  mocks.listen.mock.calls[0][1]();
  await vi.waitFor(() => expect(mocks.navigate).toHaveBeenCalledTimes(2));
  expect(mocks.addRepo.mock.calls.map(([path]) => path)).toEqual(["/one", "/broken", "/two"]);
});
