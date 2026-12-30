import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

import { useRepoStore } from "@/lib/repo-store";
import { router } from "@/lib/router";

async function openRequested() {
  for (const path of await invoke<string[]>("take_open_requests")) {
    if (await useRepoStore.getState().addRepo(path)) await router.navigate({ to: "/" });
  }
}

export function armOpenRequests() {
  const run = () => void openRequested().catch((error) => console.error("[l8git] Could not open the folder", error));
  void listen("open-requests", run).then(run);
}
