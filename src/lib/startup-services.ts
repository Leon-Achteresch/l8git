import { invoke, isTauri } from "@tauri-apps/api/core";

import { releaseHeldPress } from "@/lib/startup-view";

const MAX_HOLD_FRAMES = 60;
const PRESS_HOLD_FRAMES = 9;
const LOADING = '[aria-busy="true"]';
const LOADING_CONTENT = `${LOADING}:not([data-diff-scroller])`;

let started = false;
let scheduled = false;
let fallback: ReturnType<typeof setTimeout> | undefined;

function startServices() {
  if (started) return;
  started = true;
  scheduled = false;
  if (fallback !== undefined) clearTimeout(fallback);
  void import("@/lib/app-updater").then(m => m.checkForAppUpdate())
    .catch(error => console.error("[l8git] Update service startup failed", error));
  void import("@/lib/notifications-wiring").then(m => m.armNotifications())
    .catch(error => console.error("[l8git] Notification service startup failed", error));
  void import("@/lib/open-requests").then(m => m.armOpenRequests())
    .catch(error => console.error("[l8git] Opening folders failed", error));
  void import("@/lib/startup-memory").then(m => m.armStartupMemory())
    .catch(error => console.error("[l8git] Startup memory failed", error));
  void import("@/lib/repo-warmup").then(m => m.armRepoWarmup())
    .catch(error => console.error("[l8git] Loading the other repositories failed", error));
  void import("@/lib/window-behavior").then(m => m.armWindowBehavior())
    .catch(error => console.error("[l8git] Window behavior failed", error));
  void import("@/lib/app-menu-start").then(m => m.startAppMenu())
    .catch(error => console.error("[l8git] App menu startup failed", error));
}

let restore: (() => void) | undefined;

export function restoreBeforeReveal(run: () => void) {
  restore = run;
}

let revealed = false;
let revealFallback: ReturnType<typeof setTimeout> | undefined;

export function revealStartupView() {
  if (revealed || !isTauri()) return;
  revealed = true;
  clearTimeout(revealFallback);
  releaseHeldPress();
  delete window.__L8GIT_PRESS__;
  document.getElementById("startup-view")?.remove();
  void invoke("startup_painted").catch(() => {});
}

/** Keep updates/notifications available even if a view fails or the window starts hidden. */
export function armStartupServicesFallback() {
  if (!isTauri() || started || fallback !== undefined) return;
  fallback = setTimeout(startServices, 5000);
  if (!revealed) revealFallback = setTimeout(revealStartupView, 3000);
}

/** Called after the initial route commits. Idle time before that belongs to startup. */
export function scheduleStartupServices(): () => void {
  if (!isTauri() || started || scheduled) return () => {};
  scheduled = true;
  let frame = 0;
  let idle: number | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let disposed = false;
  const input = new AbortController();
  const run = () => {
    if (!disposed) startServices();
  };
  let acted = false;
  const act = () => {
    restore = undefined;
    acted = true;
  };
  let framesLeft = MAX_HOLD_FRAMES;
  let loading = LOADING;
  const passPress = () => {
    if (!releaseHeldPress()) return;
    restore = undefined;
    framesLeft = PRESS_HOLD_FRAMES;
    loading = LOADING_CONTENT;
  };
  const settle = () => {
    frame = requestAnimationFrame(() => {
      passPress();
      if (framesLeft-- > 0 && !acted && document.querySelector(loading)) return settle();
      restore?.();
      restore = undefined;
      frame = requestAnimationFrame(() => {
        input.abort();
        revealStartupView();
        if (typeof requestIdleCallback === "function") idle = requestIdleCallback(run, { timeout: 5000 });
        else timer = setTimeout(run, 0);
      });
    });
  };
  for (const type of ["contextmenu", "keydown"]) addEventListener(type, act, { capture: true, once: true, signal: input.signal });
  if (restore) restore();
  else passPress();
  settle();
  return () => {
    disposed = true;
    scheduled = false;
    input.abort();
    cancelAnimationFrame(frame);
    if (idle !== undefined) cancelIdleCallback(idle);
    if (timer !== undefined) clearTimeout(timer);
  };
}
