import { readCommitHead } from "@/lib/commit-message-preflight";
import { toastError } from "@/lib/error-toast";
import { behindLayer } from "@/lib/open-layers";
import { useRepoStore } from "@/lib/repo-store";
import { useUiStore } from "@/lib/ui-store";

const COMMIT_LIST = "#main-content [data-commit-listbox]";
const FOCUS_WAIT_MS = 30_000;
const TAKES_LETTERS =
  'input, textarea, select, [contenteditable], [role="combobox"], [role="textbox"], [role="tree"], [role="listbox"]:not([data-commit-listbox])';

let waiting: MutationObserver | undefined;

export function outsideOverlay(run: () => void) {
  return (event: KeyboardEvent) => {
    if (!behindLayer(event)) run();
  };
}

export const LETTER_KEY = { ignoreInputs: false, preventDefault: false } as const;

export function letterKey(run: () => void) {
  return (event: KeyboardEvent) => {
    const typing = !event.metaKey && !event.ctrlKey && event.target instanceof Element && event.target.closest(TAKES_LETTERS);
    if (typing || behindLayer(event)) return;
    event.preventDefault();
    run();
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
