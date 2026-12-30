const running = new Map<string, Promise<unknown>>();

export function indexWrite<T>(path: string, write: Promise<T>): Promise<T> {
  const all = Promise.allSettled([running.get(path), write]);
  running.set(path, all);
  void all.then(() => {
    if (running.get(path) === all) running.delete(path);
  });
  return write;
}

export const indexWritesDone = (path: string): Promise<unknown> => running.get(path) ?? Promise.resolve();
