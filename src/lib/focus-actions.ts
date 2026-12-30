import { readCommitHead } from "@/lib/commit-message-preflight";
import { toastError } from "@/lib/error-toast";
import { useRepoStore } from "@/lib/repo-store";
import { useUiStore } from "@/lib/ui-store";

const MESSAGE_FIELD = "#main-content [data-commit-message-input]";
const COMMIT_LIST = "#main-content [data-commit-listbox]";
const FOCUS_WAIT_MS = 3000;

export function focusSoon(find: () => HTMLElement | null, wanted: () => boolean) {
  const giveUpAt = performance.now() + FOCUS_WAIT_MS;
  const tryFocus = () => {
    if (!wanted()) return;
    const element = find();
    if (element) element.focus({ preventScroll: true });
    else if (performance.now() < giveUpAt) requestAnimationFrame(tryFocus);
  };
  tryFocus();
}

const tabIs = (tab: "commit" | "history") => () => useUiStore.getState().sidebarTab === tab;

export async function selectHead(path: string) {
  const current = useRepoStore.getState().repos[path]?.branches.find((b) => b.is_current && !b.is_remote);
  try {
    const hash = current?.tip || (await readCommitHead(path)).hash;
    useUiStore.getState().focusCommitFromBranchTip(path, hash);
    focusSoon(() => document.querySelector<HTMLElement>(COMMIT_LIST), tabIs("history"));
  } catch (error) {
    toastError(String(error));
  }
}

export function focusCommitMessage() {
  useUiStore.getState().setSidebarTab("commit");
  focusSoon(() => document.querySelector<HTMLElement>(MESSAGE_FIELD), tabIs("commit"));
}
