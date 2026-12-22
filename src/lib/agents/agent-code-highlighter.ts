// Client for the agents highlighting worker.
//
// One worker for the whole surface, created on the first request and stopped
// after two idle minutes. Where workers are unavailable — a test runner, a
// stripped-down webview — the code is returned as plain, unstyled tokens.

import type {
  AgentCodeLanguage,
  AgentCodeTokenLines,
} from "@/lib/agents/agent-code-types";
import type {
  AgentCodeWorkerRequest,
  AgentCodeWorkerResponse,
} from "@/lib/agents/agent-code.worker";

type Pending = {
  resolve: (lines: AgentCodeTokenLines) => void;
  reject: (error: Error) => void;
};

export const AGENT_CODE_WORKER_IDLE_MS = 30_000;

let worker: Worker | null = null;
let workerUnavailable = false;
let nextRequestId = 0;
let idleTimer: ReturnType<typeof setTimeout> | null = null;
const pending = new Map<number, Pending>();

function stopWorkerWhenIdle(): void {
  if (idleTimer) clearTimeout(idleTimer);
  idleTimer = setTimeout(() => {
    idleTimer = null;
    if (pending.size > 0) return;
    worker?.terminate();
    worker = null;
  }, AGENT_CODE_WORKER_IDLE_MS);
}

function getWorker(): Worker | null {
  if (workerUnavailable) return null;
  if (worker) return worker;
  if (typeof Worker === "undefined") {
    workerUnavailable = true;
    return null;
  }
  let instance: Worker;
  try {
    instance = new Worker(new URL("./agent-code.worker.ts", import.meta.url), {
      type: "module",
      name: "agent-code-highlighter",
    });
  } catch {
    workerUnavailable = true;
    return null;
  }
  let answered = false;
  instance.onmessage = (event: MessageEvent<AgentCodeWorkerResponse>) => {
    answered = true;
    const entry = pending.get(event.data.id);
    if (!entry) return;
    pending.delete(event.data.id);
    if (pending.size === 0) stopWorkerWhenIdle();
    if ("error" in event.data) entry.reject(new Error(event.data.error));
    else entry.resolve(event.data.lines);
  };
  instance.onerror = () => {
    if (worker !== instance) return;
    // A worker that failed to boot will not recover; fall back for good rather
    // than leaving every later request hanging.
    if (!answered) workerUnavailable = true;
    instance.terminate();
    worker = null;
    for (const entry of pending.values()) entry.reject(new Error("highlighter worker failed"));
    pending.clear();
  };
  worker = instance;
  return worker;
}

function plainTokens(code: string): AgentCodeTokenLines {
  return code.split("\n").map((line) => (line ? [{ content: line, offset: 0 }] : []));
}

export function tokenizeAgentCode(
  code: string,
  language: AgentCodeLanguage,
): Promise<AgentCodeTokenLines> {
  const instance = getWorker();
  if (!instance) return Promise.resolve(plainTokens(code));

  if (idleTimer) {
    clearTimeout(idleTimer);
    idleTimer = null;
  }
  const id = nextRequestId++;
  const request: AgentCodeWorkerRequest = { id, code, language };
  return new Promise<AgentCodeTokenLines>((resolve, reject) => {
    pending.set(id, { resolve, reject });
    instance.postMessage(request);
  });
}
