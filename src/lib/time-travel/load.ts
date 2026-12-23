import { formatBackendError } from "@/lib/backend-error";
import { channel, disposeChannel, invoke } from "@/lib/platform/ipc";
import type { TravelHistory } from "@/lib/time-travel/model";

export const isTimeTravelCanceled = (error: unknown) => String(error).includes("__TIME_TRAVEL_CANCELED__");

export function errorMessage(error: unknown, t: (key: string) => string): string {
  return String(error).includes("__TIME_TRAVEL_TOO_LARGE__") ? t("timeTravel.tooLarge") : formatBackendError(error);
}

export function loadTimeTravel(path: string, onProgress: (commits: number) => void) {
  const opId = crypto.randomUUID();
  const progress = channel<number>(onProgress);
  let done = false;
  const result = invoke<TravelHistory>("repo_time_travel", { path, opId, progress }).finally(() => {
    done = true;
    disposeChannel(progress);
  });
  return {
    result,
    cancel: () => {
      if (!done) void invoke("repo_time_travel_cancel", { opId }).catch(() => {});
    },
  };
}
