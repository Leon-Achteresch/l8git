export type Theme = "light" | "dark" | "system";

const STORAGE_KEY = "l8git.theme";
export const THEME_EVENT = "l8git:theme";

export function getStoredTheme(): Theme {
  const raw = localStorage.getItem(STORAGE_KEY);
  return raw === "light" || raw === "dark" || raw === "system" ? raw : "system";
}

export function setStoredTheme(theme: Theme) {
  localStorage.setItem(STORAGE_KEY, theme);
  window.dispatchEvent(new Event(THEME_EVENT));
}

export function resolveTheme(theme: Theme): "light" | "dark" {
  if (theme !== "system") return theme;
  return window.matchMedia("(prefers-color-scheme: dark)").matches
    ? "dark"
    : "light";
}

export function applyTheme(theme: Theme) {
  const resolved = resolveTheme(theme);
  const root = document.documentElement;
  root.classList.toggle("dark", resolved === "dark");
  root.style.colorScheme = resolved;
  void syncWindow(theme, resolved).catch((error) => console.warn("[l8git] Window theme failed", error));
}

const WINDOW_BG = { light: [245, 243, 238, 255], dark: [14, 14, 18, 255] } as const;

async function syncWindow(theme: Theme, resolved: "light" | "dark") {
  if (!("__TAURI_INTERNALS__" in window)) return;
  const { getCurrentWindow } = await import("@tauri-apps/api/window");
  const current = getCurrentWindow();
  await Promise.all([
    current.setTheme(theme === "system" ? null : theme),
    current.setBackgroundColor([...WINDOW_BG[resolved]]),
  ]);
}
