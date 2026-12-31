import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const checkForAppUpdate = vi.fn();
const armNotifications = vi.fn();
const armStartupMemory = vi.fn();
const invoke = vi.fn(async (_command: string) => {});
const removeCover = vi.fn();
const busy = vi.fn((_selector: string): object | null => null);
const startAppMenu = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ isTauri: () => true, invoke }));
vi.mock("@/lib/app-updater", () => ({ checkForAppUpdate }));
vi.mock("@/lib/notifications-wiring", () => ({ armNotifications }));
vi.mock("@/lib/startup-memory", () => ({ armStartupMemory }));
vi.mock("@/lib/open-requests", () => ({ armOpenRequests: vi.fn() }));
vi.mock("@/lib/repo-warmup", () => ({ armRepoWarmup: vi.fn() }));
vi.mock("@/lib/window-behavior", () => ({ armWindowBehavior: vi.fn() }));
vi.mock("@/lib/app-menu-start", () => ({ startAppMenu }));

describe("startup services", () => {
  let frames: Map<number, FrameRequestCallback>;
  let idle: (() => void) | undefined;
  let nextFrame: number;
  let page: EventTarget;
  const paint = () => {
    const pending = [...frames.values()];
    frames.clear();
    pending.forEach(callback => { callback(0); });
  };
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    frames = new Map();
    idle = undefined;
    nextFrame = 0;
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
      frames.set(++nextFrame, callback);
      return nextFrame;
    });
    vi.stubGlobal("cancelAnimationFrame", (id: number) => frames.delete(id));
    vi.stubGlobal("requestIdleCallback", (callback: () => void) => { idle = callback; return 1; });
    vi.stubGlobal("cancelIdleCallback", () => { idle = undefined; });
    page = new EventTarget();
    vi.stubGlobal("addEventListener", page.addEventListener.bind(page));
    vi.stubGlobal("window", {});
    vi.stubGlobal("document", { getElementById: () => ({ remove: removeCover }), querySelector: busy });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("crosses a paint before arming services and starts only once across route remounts", async () => {
    const { scheduleStartupServices } = await import("./startup-services");
    scheduleStartupServices();
    scheduleStartupServices();
    expect(frames.size).toBe(1);
    expect(idle).toBeUndefined();
    paint();
    expect(idle).toBeUndefined();
    paint();
    expect(checkForAppUpdate).not.toHaveBeenCalled();
    idle?.();
    await vi.waitFor(() => expect(armNotifications).toHaveBeenCalledOnce());
    expect(checkForAppUpdate).toHaveBeenCalledOnce();
    scheduleStartupServices();
    paint();
    paint();
    idle?.();
    expect(armNotifications).toHaveBeenCalledOnce();
  });

  it("cancels a StrictMode probe without preventing the real mount", async () => {
    const { scheduleStartupServices } = await import("./startup-services");
    const cancel = scheduleStartupServices();
    paint();
    cancel();
    paint();
    expect(idle).toBeUndefined();
    const cancelIdle = scheduleStartupServices();
    paint();
    paint();
    const stale = idle;
    cancelIdle();
    stale?.();
    expect(checkForAppUpdate).not.toHaveBeenCalled();
    scheduleStartupServices();
    paint();
    paint();
    idle?.();
    await vi.waitFor(() => expect(checkForAppUpdate).toHaveBeenCalledOnce());
  });

  it("handles each failed service independently without an unhandled rejection", async () => {
    const updateFailure = new Error("Update startup failed");
    const notificationFailure = new Error("Notification startup failed");
    checkForAppUpdate.mockRejectedValueOnce(updateFailure);
    armNotifications.mockImplementationOnce(() => { throw notificationFailure; });
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const { scheduleStartupServices } = await import("./startup-services");
    scheduleStartupServices();
    paint();
    paint();
    idle?.();
    await vi.waitFor(() => expect(error).toHaveBeenCalledTimes(2));
    expect(error).toHaveBeenCalledWith("[l8git] Update service startup failed", updateFailure);
    expect(error).toHaveBeenCalledWith("[l8git] Notification service startup failed", notificationFailure);
  });

  it("uncovers the live view once, after its first paint", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { armStartupServicesFallback, scheduleStartupServices } = await import("./startup-services");
    armStartupServicesFallback();
    scheduleStartupServices();
    paint();
    expect(removeCover).not.toHaveBeenCalled();
    paint();
    expect(removeCover).toHaveBeenCalledOnce();
    expect(invoke).toHaveBeenCalledWith("startup_painted");
    await vi.advanceTimersByTimeAsync(5000);
    expect(removeCover).toHaveBeenCalledOnce();
    expect(armStartupMemory).toHaveBeenCalledOnce();
  });

  it("keeps the start picture while the live view is still loading, but not forever", async () => {
    const { scheduleStartupServices } = await import("./startup-services");
    busy.mockReturnValue({});
    scheduleStartupServices();
    for (let i = 0; i < 5; i++) paint();
    expect(removeCover).not.toHaveBeenCalled();
    busy.mockReturnValue(null);
    paint();
    expect(removeCover).not.toHaveBeenCalled();
    paint();
    expect(removeCover).toHaveBeenCalledOnce();
  });

  it.each(["contextmenu", "keydown"])("uncovers a busy view as soon as the user acts (%s)", async (type) => {
    const { scheduleStartupServices } = await import("./startup-services");
    busy.mockReturnValue({});
    scheduleStartupServices();
    for (let i = 0; i < 5; i++) paint();
    page.dispatchEvent(new Event(type));
    paint();
    expect(removeCover).not.toHaveBeenCalled();
    paint();
    expect(removeCover).toHaveBeenCalledOnce();
    busy.mockReturnValue(null);
  });

  it("puts the scroll places back with the first content and again right before the live view is shown", async () => {
    const { restoreBeforeReveal, scheduleStartupServices } = await import("./startup-services");
    const restore = vi.fn(() => expect(removeCover).not.toHaveBeenCalled());
    restoreBeforeReveal(restore);
    busy.mockReturnValue({});
    scheduleStartupServices();
    paint();
    expect(restore).toHaveBeenCalledOnce();
    busy.mockReturnValue(null);
    paint();
    paint();
    expect(restore).toHaveBeenCalledTimes(2);
    expect(removeCover).toHaveBeenCalledOnce();
  });

  describe("a press on the start picture", () => {
    let seen: string[];
    let loading: boolean;
    beforeEach(() => {
      seen = [];
      loading = true;
      const row = {
        closest: (selector: string) => (selector.includes("busy") ? (loading ? row : null) : row),
        dispatchEvent: (event: MouseEvent) => seen.push(`${event.type} ${event.clientX}`),
        matches: () => false,
        focus: () => seen.push("focus"),
      };
      removeCover.mockImplementation(() => seen.push("shown"));
      busy.mockReturnValue({});
      vi.stubGlobal("MouseEvent", class { constructor(public type: string, init: object) { Object.assign(this, init); } });
      vi.stubGlobal("window", { __L8GIT_PRESS__: { clientX: 7, clientY: 9 } });
      Object.assign(document, { elementFromPoint: () => row });
    });
    afterEach(() => {
      removeCover.mockReset();
      busy.mockReturnValue(null);
    });

    it("reaches the row at once and shows the live view together with its details", async () => {
      const { scheduleStartupServices } = await import("./startup-services");
      loading = false;
      scheduleStartupServices();
      expect(seen).toEqual(["mousedown 7", "focus"]);
      expect(window).not.toHaveProperty("__L8GIT_PRESS__");
      paint();
      paint();
      expect(seen).toEqual(["mousedown 7", "focus"]);
      busy.mockImplementation((selector: string) => (selector.includes("data-diff-scroller") ? null : {}));
      paint();
      paint();
      expect(seen).toEqual(["mousedown 7", "focus", "shown"]);
    });

    it("shows the live view soon after the press even when the details take long", async () => {
      const { scheduleStartupServices } = await import("./startup-services");
      loading = false;
      scheduleStartupServices();
      for (let i = 0; i < 12; i++) paint();
      expect(seen).toEqual(["mousedown 7", "focus", "shown"]);
    });

    it("waits until the row is there and at its scroll place, and keeps the new details unscrolled", async () => {
      const { restoreBeforeReveal, scheduleStartupServices } = await import("./startup-services");
      restoreBeforeReveal(() => seen.push("scroll"));
      scheduleStartupServices();
      for (let i = 0; i < 5; i++) paint();
      expect(seen).toEqual(["scroll"]);
      loading = false;
      paint();
      busy.mockReturnValue(null);
      paint();
      paint();
      expect(seen).toEqual(["scroll", "mousedown 7", "focus", "shown"]);
    });

    it("is dropped when its place never finishes loading", async () => {
      const { scheduleStartupServices } = await import("./startup-services");
      scheduleStartupServices();
      for (let i = 0; i < 70; i++) paint();
      expect(seen).toEqual(["shown"]);
      expect(window).not.toHaveProperty("__L8GIT_PRESS__");
    });
  });

  it("leaves the scroll places alone once the user acts", async () => {
    const { restoreBeforeReveal, scheduleStartupServices } = await import("./startup-services");
    const restore = vi.fn();
    restoreBeforeReveal(restore);
    scheduleStartupServices();
    page.dispatchEvent(new Event("keydown"));
    paint();
    paint();
    expect(removeCover).toHaveBeenCalledOnce();
    expect(restore).toHaveBeenCalledOnce();
  });

  it("uncovers a view that stays busy", async () => {
    const { scheduleStartupServices } = await import("./startup-services");
    busy.mockReturnValue({});
    scheduleStartupServices();
    for (let i = 0; i < 70; i++) paint();
    expect(removeCover).toHaveBeenCalledOnce();
    busy.mockReturnValue(null);
  });

  it("uncovers a view that never reaches a frame", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { armStartupServicesFallback } = await import("./startup-services");
    armStartupServicesFallback();
    await vi.advanceTimersByTimeAsync(3000);
    expect(removeCover).toHaveBeenCalledOnce();
  });

  it("starts services when a hidden or failed view never reaches a frame", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { armStartupServicesFallback } = await import("./startup-services");
    armStartupServicesFallback();
    armStartupServicesFallback();
    await vi.advanceTimersByTimeAsync(4999);
    expect(checkForAppUpdate).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await vi.dynamicImportSettled();
    expect(checkForAppUpdate).toHaveBeenCalledOnce();
    expect(armNotifications).toHaveBeenCalledOnce();
  });

  it("clears the fallback once the visible view starts services", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { armStartupServicesFallback, scheduleStartupServices } = await import("./startup-services");
    armStartupServicesFallback();
    scheduleStartupServices();
    paint();
    paint();
    idle?.();
    await vi.dynamicImportSettled();
    expect(checkForAppUpdate).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(5000);
    expect(armNotifications).toHaveBeenCalledOnce();
  });
});
