import { formatBackendError } from "@/lib/backend-error";
import { channel, disposeChannel, invoke } from "@/lib/platform/ipc";
import type { TravelHistory } from "@/lib/time-travel/model";

const CANCELED = "__TIME_TRAVEL_CANCELED__";
const CANCEL_RETRY_MS = 50;
let previous: Promise<unknown> = Promise.resolve();

export const isTimeTravelCanceled = (error: unknown) => String(error).includes(CANCELED);

export function errorMessage(error: unknown, t: (key: string) => string): string {
  return String(error).includes("__TIME_TRAVEL_TOO_LARGE__") ? t("timeTravel.tooLarge") : formatBackendError(error);
}

export function loadTimeTravel(path: string, onProgress: (commits: number) => void) {
  const opId = crypto.randomUUID();
  let state: "waiting" | "running" | "canceled" | "done" = "waiting";
  const run = async () => {
    if (state === "canceled") throw new Error(CANCELED);
    state = "running";
    const progress = channel<number>(onProgress);
    try {
      return await invoke<TravelHistory>("repo_time_travel", { path, opId, progress });
    } finally {
      state = "done";
      disposeChannel(progress);
    }
  };
  const result = previous.then(run);
  previous = result.catch(() => {});
  const cancel = async () => {
    if (state === "waiting") state = "canceled";
    if (state !== "running") return;
    const found = await invoke<boolean>("repo_time_travel_cancel", { opId }).catch(() => true);
    if (!found) setTimeout(() => void cancel(), CANCEL_RETRY_MS);
  };
  return { result, cancel: () => void cancel() };
}
