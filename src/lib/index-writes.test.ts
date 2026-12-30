import { describe, expect, it, vi } from "vitest";

import { indexWrite, indexWritesDone } from "./index-writes";

const deferred = () => {
  let resolve!: () => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<void>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
};

describe("index writes", () => {
  it("waits for every open write of the repository and then reports a failed one", async () => {
    const first = deferred();
    const second = deferred();
    const failed = indexWrite("/a", first.promise).catch((error: Error) => error.message);
    void indexWrite("/a", second.promise);
    let outcome = "";
    const all = indexWritesDone("/a").then(() => { outcome = "done"; }, (error: Error) => { outcome = error.message; });
    first.reject(new Error("locked"));
    expect(await failed).toBe("locked");
    expect(outcome).toBe("");
    second.resolve();
    await all;
    expect(outcome).toBe("locked");
  });

  it("keeps a failed write in view for a moment, because the user cannot have read the error yet", async () => {
    vi.useFakeTimers();
    try {
      await expect(indexWrite("/c", Promise.reject(new Error("locked")))).rejects.toThrow("locked");
      await vi.advanceTimersByTimeAsync(500);
      await expect(indexWritesDone("/c")).rejects.toThrow("locked");
      await vi.advanceTimersByTimeAsync(600);
      await expect(indexWritesDone("/c")).resolves.toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not wait for other repositories", async () => {
    const open = deferred();
    void indexWrite("/d", open.promise);
    await indexWritesDone("/e");
    open.resolve();
    await indexWritesDone("/d");
  });
});
