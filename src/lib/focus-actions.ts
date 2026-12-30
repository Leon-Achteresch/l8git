import { readCommitHead } from "@/lib/commit-message-preflight";
import { toastError } from "@/lib/error-toast";
import { useRepoStore } from "@/lib/repo-store";
import { useUiStore } from "@/lib/ui-store";

const COMMIT_LIST = "#main-content [data-commit-listbox]";
const OVERLAY = '[role="dialog"], [role="alertdialog"], [role="menu"]';
const FOCUS_WAIT_MS = 30_000;

let waiting: MutationObserver | undefined;

export function outsideOverlay(run: () => void) {
  return (event: KeyboardEvent) => {
    if (!(event.target instanceof Element && event.target.closest(OVERLAY))) run();
  };
}

export function focusSoon(find: () => HTMLElement | null, wanted = () => true) {
  waiting?.disconnect();
  const from = document.activeElement;
  const settled = () => {
    const now = document.activeElement;
    if ((now !== from && now !== document.body) || !wanted()) return true;
    const element = find();
    element?.focus({ preventScroll: true });
    return element !== null;
  };
  if (settled()) return;
  const observer = new MutationObserver(() => {
    if (settled()) observer.disconnect();
  });
  observer.observe(document.body, { subtree: true, childList: true, attributeFilter: ["data-detail"] });
  setTimeout(() => observer.disconnect(), FOCUS_WAIT_MS);
  waiting = observer;
}

export async function selectHead(path: string) {
  const current = useRepoStore.getState().repos[path]?.branches.find((b) => b.is_current && !b.is_remote);
  try {
    const hash = current?.tip || (await readCommitHead(path)).hash;
    useUiStore.getState().focusCommitFromBranchTip(path, hash);
    focusSoon(() => document.querySelector<HTMLElement>(COMMIT_LIST), () => useUiStore.getState().sidebarTab === "history");
  } catch (error) {
    toastError(String(error));
  }
}
