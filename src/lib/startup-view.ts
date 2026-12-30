const SAVE_DELAY_MS = 1500;
const MAX_NODES = 12_000;
const OVERLAYS = '[role="dialog"],[role="alertdialog"],[role="menu"],[data-radix-popper-content-wrapper]';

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
  for (const element of copy.querySelectorAll("script,iframe,object,embed,video,audio")) element.remove();
  for (const element of copy.querySelectorAll("[id]:not(svg *)")) element.removeAttribute("id");
  return copy.innerHTML;
}

export function viewIsLive(pathname: string): boolean {
  return pathname === "/" && document.querySelector(OVERLAYS) === null;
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
