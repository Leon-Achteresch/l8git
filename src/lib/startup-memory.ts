import { invoke } from "@tauri-apps/api/core";

import { useLocalePrefs } from "@/lib/locale-prefs";
import { useRepoStore } from "@/lib/repo-store";
import { packRepoViewState, saveRepoViewState } from "@/lib/repo-view-state";
import { router } from "@/lib/router";
import { debounceIdle, readScroll, serializeView, startupViewKey, viewIsLive } from "@/lib/startup-view";
import { getStoredTheme, THEME_EVENT } from "@/lib/theme";
import { useUiStore } from "@/lib/ui-store";
import { useWorkspacePrefs } from "@/lib/workspace-prefs";

const SAVES_MARKUP = !/Mac/i.test(navigator.platform);
const LAYOUT_KEYS = ["sidebarTab", "sidebarWidth", "gridSidebarWidth"] as const;

function isDark() {
  return document.documentElement.classList.contains("dark");
}

function currentView() {
  const { activePath, paths } = useRepoStore.getState();
  const ui = useUiStore.getState();
  const { shellLayout, uiDensity, uiScale } = useWorkspacePrefs.getState();
  const locale = useLocalePrefs.getState().locale;
  return startupViewKey(
    [activePath, paths.length, ...LAYOUT_KEYS.map((key) => ui[key]), shellLayout, uiDensity, uiScale, locale],
    isDark(),
  );
}

function currentResume() {
  const { activePath } = useRepoStore.getState();
  const root = document.getElementById("root");
  if (!activePath || !root) return null;
  saveRepoViewState(activePath, { startScroll: readScroll(root) });
  return packRepoViewState(activePath);
}

function currentState() {
  const theme = getStoredTheme();
  return {
    repo: useRepoStore.getState().activePath,
    hideT3Checkpoints: useWorkspacePrefs.getState().hideT3Checkpoints,
    theme: theme === "system" ? null : theme,
    view: currentView(),
  };
}

let sent = "";

export async function saveLastView() {
  const root = document.getElementById("root");
  const live = SAVES_MARKUP && root && viewIsLive(router.state.location.pathname);
  const state = currentState();
  const key = JSON.stringify(state);
  if (key === sent && !live) return;
  sent = key;
  await invoke("startup_remember", {
    state,
    html: live ? serializeView(root) : null,
    resume: live ? currentResume() : null,
  }).catch(() => {});
}

export function armStartupMemory() {
  const root = document.documentElement;
  window.__L8GIT_LIVE_VIEW__ = () => {
    const live = viewIsLive(router.state.location.pathname);
    if (live) root.setAttribute("data-picture", "");
    return JSON.stringify({ state: currentState(), live, resume: live ? currentResume() : null });
  };
  window.addEventListener("focus", () => root.removeAttribute("data-picture"));
  const save = () => void saveLastView();
  const schedule = debounceIdle(save);
  useRepoStore.subscribe((state, previous) => {
    if (state.activePath !== previous.activePath || state.paths !== previous.paths) schedule();
  });
  useUiStore.subscribe((state, previous) => {
    if (LAYOUT_KEYS.some((key) => state[key] !== previous[key])) schedule();
  });
  useWorkspacePrefs.subscribe(schedule);
  useLocalePrefs.subscribe(schedule);
  window.addEventListener(THEME_EVENT, schedule);
  new MutationObserver(schedule).observe(root, { attributeFilter: ["class"] });
  if (SAVES_MARKUP) {
    window.addEventListener("blur", save);
    root.addEventListener("mouseleave", save);
  }
  schedule();
}
