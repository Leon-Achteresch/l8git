import { afterEach, beforeEach, expect, it, vi } from "vitest";

const store = <T extends object>(state: T) => Object.assign(() => state, { getState: () => state, subscribe: vi.fn() });
const invoke = vi.fn(async (_command: string, _args: { state: object }) => {});
const location = { pathname: "/" };
const ui = { sidebarTab: "commit", sidebarWidth: 256, sidebarCollapsed: false, commitsColumnWidth: 400 };
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
vi.mock("@/lib/router", () => ({ router: { state: { location } } }));
vi.mock("@/lib/repo-store", () => ({ useRepoStore: store({ activePath: "/repo", paths: ["/repo"] }) }));
vi.mock("@/lib/ui-store", () => ({ useUiStore: store(ui) }));
vi.mock("@/lib/workspace-prefs", () => ({
  useWorkspacePrefs: store({ shellLayout: "focus", uiDensity: "comfortable", uiScale: 1, hideT3Checkpoints: true }),
}));
vi.mock("@/lib/locale-prefs", () => ({ useLocalePrefs: store({ locale: "de" }) }));
vi.mock("@/lib/theme", () => ({ getStoredTheme: () => "dark", THEME_EVENT: "theme" }));
vi.mock("@/lib/repo-view-state", () => ({ packRepoViewState: () => "{}", saveRepoViewState: vi.fn() }));

beforeEach(() => {
  vi.useFakeTimers();
  const root = { classList: { contains: () => true }, setAttribute: vi.fn(), removeAttribute: vi.fn() };
  vi.stubGlobal("navigator", { platform: "MacIntel" });
  vi.stubGlobal("window", { addEventListener: vi.fn() });
  vi.stubGlobal("document", { documentElement: root, getElementById: () => ({ getElementsByTagName: () => [] }) });
  vi.stubGlobal("MutationObserver", class { observe() {} });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("hands the picture on quit the state that belongs to it, also right after a change", async () => {
  const { armStartupMemory } = await import("./startup-memory");
  armStartupMemory();
  vi.runAllTimers();
  const [, { state }] = invoke.mock.calls[0];
  expect(state).toMatchObject({ repo: "/repo", hideT3Checkpoints: true, theme: "dark" });

  ui.sidebarTab = "history";
  const page = JSON.parse(window.__L8GIT_LIVE_VIEW__!());
  expect(page).toMatchObject({ live: true, resume: "{}" });
  expect(page.state.view).toContain('"history"');

  location.pathname = "/settings";
  expect(JSON.parse(window.__L8GIT_LIVE_VIEW__!())).toEqual({ state: page.state, live: false, resume: null });
  expect(invoke).toHaveBeenCalledOnce();
});
