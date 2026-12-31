import { create } from "zustand";

const FAILURE_VISIBLE_MS = 1000;
const running = new Map<string, Promise<unknown>>();

export function indexWrite<T>(path: string, write: Promise<T>): Promise<T> {
  const open = [running.get(path), write];
  const all = Promise.allSettled(open).then(() => Promise.all(open));
  running.set(path, all);
  const clear = () => {
    if (running.get(path) === all) running.delete(path);
  };
  all.then(clear, () => setTimeout(clear, FAILURE_VISIBLE_MS));
  return write;
}

export const indexWritesDone = (path: string): Promise<unknown> => running.get(path) ?? Promise.resolve();

export const useCommitting = create<Record<string, boolean>>(() => ({}));

export const isCommitting = (path: string): boolean => useCommitting.getState()[path] === true;

export const setCommitting = (path: string, committing: boolean) => useCommitting.setState({ [path]: committing });
