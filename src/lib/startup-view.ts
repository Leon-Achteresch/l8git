import type { SavedScroll } from "@/lib/repo-view-state";

const SAVE_DELAY_MS = 1500;
const MAX_NODES = 12_000;

export function startupViewKey(parts: readonly unknown[], dark: boolean): string {
  return (dark ? "d" : "l") + JSON.stringify(parts);
}

export function serializeView(root: HTMLElement): string | null {
  if (root.getElementsByTagName("*").length > MAX_NODES) return null;
  const copy = root.cloneNode(true) as HTMLElement;
  const live = root.getElementsByTagName("*");
  const saved = copy.getElementsByTagName("*");
  for (let i = 0; i < live.length; i++) {
    const { scrollTop, scrollLeft } = live[i];
    if (scrollTop || scrollLeft) saved[i].setAttribute("data-startup-scroll", `${scrollTop},${scrollLeft}`);
  }
  for (const element of copy.querySelectorAll("script,iframe,object,embed,video,audio,[data-transient],[data-sonner-toaster]")) element.remove();
  for (const element of copy.querySelectorAll("[id]:not(svg *)")) element.removeAttribute("id");
  return copy.innerHTML;
}

export function readScroll(root: Element): SavedScroll {
  const saved: SavedScroll = [];
  for (const element of root.getElementsByTagName("*")) {
    const { scrollTop, scrollLeft } = element;
    if (!scrollTop && !scrollLeft) continue;
    const at: number[] = [];
    for (let node = element; node !== root && node.parentElement; node = node.parentElement) {
      at.unshift([...node.parentElement.children].indexOf(node));
    }
    saved.push([at, scrollTop, scrollLeft]);
  }
  return saved;
}

export function applyScroll(root: Element, saved: SavedScroll) {
  for (const [at, top, left] of saved) {
    at.reduce<Element | undefined>((node, index) => node?.children[index], root)?.scrollTo({ top, left, behavior: "instant" });
  }
}

export function releaseHeldPress(): boolean {
  const press = window.__L8GIT_PRESS__;
  const target = press ? document.elementFromPoint(press.clientX, press.clientY) : null;
  if (!press || !target || target.closest('[aria-busy="true"]')) return false;
  delete window.__L8GIT_PRESS__;
  const taken = target.closest("[data-press]") && !target.dispatchEvent(new MouseEvent("mousedown", press));
  const place = taken ? null : target.closest<HTMLElement>('input, textarea, [tabindex="0"]');
  place?.focus({ focusVisible: place.matches("input, textarea") } as FocusOptions);
  return true;
}

export function viewIsLive(pathname: string): boolean {
  return pathname === "/";
}

export function debounceIdle(run: () => void): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      if (typeof requestIdleCallback === "function") requestIdleCallback(run, { timeout: 2000 });
      else run();
    }, SAVE_DELAY_MS);
  };
}
