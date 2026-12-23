import { platform } from "@/lib/platform";

export function invoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  return platform().invoke<T>(cmd, args);
}

export function channel<T>(onMessage: (message: T) => void): unknown {
  return platform().channel<T>(onMessage);
}

export function disposeChannel(value: unknown): void {
  if (!value || typeof value !== "object") return;
  const candidate = value as { dispose?: () => void; onmessage?: unknown };
  if (typeof candidate.dispose === "function") {
    candidate.dispose();
  } else if ("onmessage" in candidate) {
    candidate.onmessage = () => {};
  }
}

export function listen(event: string, callback: (payload: unknown) => void): () => void {
  return platform().listen(event, callback);
}
