import "./lib/preload-font";
import "./lib/platform/tauri";

import React from "react";
import ReactDOM from "react-dom/client";
import { RouterProvider } from "@tanstack/react-router";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { HotkeysProvider } from "@tanstack/react-hotkeys";

import "./lib/i18n";
import "./index.css";
import { setNativeMenus } from "./lib/native-menu-mode";
import { router } from "./lib/router";
import { prepareStartupRepository } from "./lib/use-repo-rehydrate";
import { armStartupServicesFallback } from "./lib/startup-services";

void import("./lib/theme").then(({ applyTheme, getStoredTheme }) => {
  applyTheme(getStoredTheme());
});

/** The AI provider key lives in the OS keyring, never in localStorage. */
function loadAiKey() {
  return import("@/lib/secure-storage").then(({ secureGet, AI_KEY_KEYRING_KEY }) =>
    secureGet(AI_KEY_KEYRING_KEY)
      .then((key) => {
        if (!key) return;
        return import("@/lib/commit-prefs").then(({ useCommitPrefs }) => {
          useCommitPrefs.getState().setAiProviderApiKey(key);
        });
      })
      .catch(() => {}),
  );
}

const root = ReactDOM.createRoot(document.getElementById("root") as HTMLElement);

if (isTauri()) {
  setNativeMenus(/mac/i.test(navigator.platform));
  void invoke("pty_close_all").catch(() => {});

  prepareStartupRepository();
  armStartupServicesFallback();
  void loadAiKey();
}

void import("./lib/agents-desktop");

root.render(
  <React.StrictMode>
    <HotkeysProvider
      defaultOptions={{
        hotkey: { preventDefault: true, conflictBehavior: "warn" },
      }}
    >
      <RouterProvider router={router} />
    </HotkeysProvider>
  </React.StrictMode>,
);
