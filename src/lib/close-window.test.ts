import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { closeWindow } from "./close-window";

const { close, saveLastView } = vi.hoisted(() => ({ close: vi.fn(async () => {}), saveLastView: vi.fn<() => Promise<void>>() }));
vi.mock("@tauri-apps/api/window", () => ({ getCurrentWindow: () => ({ close }) }));
vi.mock("@/lib/startup-memory", () => ({ saveLastView }));

beforeEach(() => {
  vi.useFakeTimers();
  close.mockClear();
});
afterEach(() => void vi.useRealTimers());

it("closes as soon as the last view is saved", async () => {
  let done = () => {};
  saveLastView.mockReturnValue(new Promise((resolve) => (done = resolve)));
  const closing = closeWindow();
  await vi.advanceTimersByTimeAsync(20);
  expect(close).not.toHaveBeenCalled();
  done();
  await closing;
  expect(close).toHaveBeenCalledOnce();
});

it("closes even when saving hangs or fails", async () => {
  saveLastView.mockReturnValue(new Promise(() => {}));
  const closing = closeWindow();
  await vi.advanceTimersByTimeAsync(300);
  await closing;
  expect(close).toHaveBeenCalledOnce();

  saveLastView.mockRejectedValue(new Error("disk full"));
  await closeWindow();
  expect(close).toHaveBeenCalledTimes(2);
});
