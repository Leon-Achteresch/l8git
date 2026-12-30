import { describe, expect, it } from "vitest";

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
  it("waits for every open write of the repository, failed ones included", async () => {
    const first = deferred();
    const second = deferred();
    const failed = indexWrite("/a", first.promise).catch((error: Error) => error.message);
    void indexWrite("/a", second.promise);
    let done = false;
    const all = indexWritesDone("/a").then(() => { done = true; });
    first.reject(new Error("locked"));
    expect(await failed).toBe("locked");
    expect(done).toBe(false);
    second.resolve();
    await all;
    expect(done).toBe(true);
  });

  it("does not wait for other repositories", async () => {
    const open = deferred();
    void indexWrite("/a", open.promise);
    await indexWritesDone("/b");
    open.resolve();
    await indexWritesDone("/a");
  });
});
