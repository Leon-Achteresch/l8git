import type { ExternalToast, ToasterProps } from "sonner";

type ToastFn = typeof import("sonner").toast;
type QueuedCall = (realToast: ToastFn) => void;

let realToast: ToastFn | null = null;
let loadPromise: Promise<ToastFn> | null = null;
let toasterMounted = false;
let fallbackFlushTimer: ReturnType<typeof setTimeout> | null = null;
const queue: QueuedCall[] = [];
const mountListeners = new Set<() => void>();
let mountRequested = false;

function flushQueue(): void {
  if (!realToast || queue.length === 0) return;
  if (fallbackFlushTimer !== null) {
    clearTimeout(fallbackFlushTimer);
    fallbackFlushTimer = null;
  }
  const pending = queue.splice(0, queue.length);
  for (const fn of pending) fn(realToast);
}

export function markToasterMounted(): void {
  toasterMounted = true;
  flushQueue();
}

export function requestToasterMount(): void {
  if (mountRequested) return;
  mountRequested = true;
  for (const fn of mountListeners) fn();
  mountListeners.clear();
}

export function onToasterMountRequested(fn: () => void): () => void {
  if (mountRequested) {
    fn();
    return () => {};
  }
  mountListeners.add(fn);
  return () => {
    mountListeners.delete(fn);
  };
}

function ensureToast(call: QueuedCall): void {
  requestToasterMount();
  if (realToast && (toasterMounted || typeof document === "undefined")) {
    call(realToast);
    return;
  }
  queue.push(call);
  if (!loadPromise) {
    loadPromise = import("sonner").then((mod) => {
      realToast = mod.toast;
      if (toasterMounted || typeof document === "undefined") {
        flushQueue();
      } else if (fallbackFlushTimer === null) {
        // Safety fallback if a toast fires in a headless test without <Toaster>.
        fallbackFlushTimer = setTimeout(flushQueue, 250);
      }
      return mod.toast;
    });
  }
}

type ToastMessage = Parameters<ToastFn>[0];

function baseToast(message: ToastMessage, data?: ExternalToast) {
  ensureToast((t) => t(message, data));
}

export const toast = Object.assign(baseToast, {
  success(message: ToastMessage, data?: ExternalToast) {
    ensureToast((t) => t.success(message, data));
  },
  info(message: ToastMessage, data?: ExternalToast) {
    ensureToast((t) => t.info(message, data));
  },
  warning(message: ToastMessage, data?: ExternalToast) {
    ensureToast((t) => t.warning(message, data));
  },
  error(message: ToastMessage, data?: ExternalToast) {
    ensureToast((t) => t.error(message, data));
  },
  message(message: ToastMessage, data?: ExternalToast) {
    ensureToast((t) => t.message(message, data));
  },
  loading(message: ToastMessage, data?: ExternalToast) {
    ensureToast((t) => t.loading(message, data));
  },
  dismiss(id?: string | number) {
    if (realToast) realToast.dismiss(id);
    else if (loadPromise) ensureToast((t) => t.dismiss(id));
  },
});

export type { ToasterProps };
