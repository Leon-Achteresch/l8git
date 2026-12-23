import { describe, expect, it, vi } from "vitest";

const sonnerMock = vi.hoisted(() => {
  const base = vi.fn();
  return Object.assign(base, {
    success: vi.fn(),
    info: vi.fn(),
    warning: vi.fn(),
    error: vi.fn(),
    message: vi.fn(),
    loading: vi.fn(),
    dismiss: vi.fn(),
  });
});

vi.mock("sonner", () => ({ toast: sonnerMock }));

describe("lazy toast proxy", () => {
  it("requests toaster mount and flushes queued calls once sonner loads and mounts", async () => {
    vi.resetModules();
    sonnerMock.error.mockClear();
    sonnerMock.success.mockClear();

    const { markToasterMounted, onToasterMountRequested, toast } = await import("@/lib/toast");
    const onMount = vi.fn();
    onToasterMountRequested(onMount);

    toast.error("boom", { description: "details" });
    expect(onMount).toHaveBeenCalledTimes(1);

    markToasterMounted();
    await vi.waitFor(() => {
      expect(sonnerMock.error).toHaveBeenCalledWith("boom", { description: "details" });
    });

    toast.success("ok");
    expect(sonnerMock.success).toHaveBeenCalledWith("ok", undefined);
  });
});
