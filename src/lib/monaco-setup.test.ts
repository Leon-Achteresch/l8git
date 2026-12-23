import { afterEach, describe, expect, it, vi } from "vitest";
import type * as monaco from "monaco-editor";

vi.hoisted(() => {
  (globalThis as { self?: unknown }).self = globalThis;
});

vi.mock("monaco-editor", () => ({
  editor: {
    defineTheme: vi.fn(),
    getModels: vi.fn(() => []),
    onDidCreateModel: vi.fn(() => ({ dispose: vi.fn() })),
    onWillDisposeModel: vi.fn(() => ({ dispose: vi.fn() })),
  },
  typescript: {
    typescriptDefaults: { workerOptions: {}, setWorkerOptions: vi.fn() },
    javascriptDefaults: { workerOptions: {}, setWorkerOptions: vi.fn() },
  },
}));
vi.mock("@monaco-editor/react", () => ({ loader: { config: vi.fn() } }));
vi.mock("monaco-editor/editor/editor.worker.js?worker", () => ({ default: vi.fn() }));
vi.mock("monaco-editor/language/typescript/ts.worker.js?worker", () => ({ default: vi.fn() }));
vi.mock("monaco-editor/language/json/json.worker.js?worker", () => ({ default: vi.fn() }));
vi.mock("monaco-editor/language/css/css.worker.js?worker", () => ({ default: vi.fn() }));
vi.mock("monaco-editor/language/html/html.worker.js?worker", () => ({ default: vi.fn() }));

import { installTypeScriptWorkerIdleReaper } from "./monaco-setup";

type FakeModel = {
  lang: string;
  disposed: boolean;
  listeners: Set<(event: { oldLanguage: string; newLanguage: string }) => void>;
  getLanguageId: () => string;
  isDisposed: () => boolean;
  onDidChangeLanguage: (cb: (event: { oldLanguage: string; newLanguage: string }) => void) => monaco.IDisposable;
  setLang: (next: string) => void;
};

function makeFakeMonaco() {
  const models: FakeModel[] = [];
  const createListeners = new Set<(m: monaco.editor.ITextModel) => void>();
  const disposeListeners = new Set<(m: monaco.editor.ITextModel) => void>();

  const editorApi = {
    getModels: () => models as unknown as monaco.editor.ITextModel[],
    onDidCreateModel: (cb: (m: monaco.editor.ITextModel) => void) => {
      createListeners.add(cb);
      return { dispose: () => createListeners.delete(cb) };
    },
    onWillDisposeModel: (cb: (m: monaco.editor.ITextModel) => void) => {
      disposeListeners.add(cb);
      return { dispose: () => disposeListeners.delete(cb) };
    },
  };

  const createModel = (lang: string): FakeModel => {
    const model: FakeModel = {
      lang,
      disposed: false,
      listeners: new Set(),
      getLanguageId: () => model.lang,
      isDisposed: () => model.disposed,
      onDidChangeLanguage: (cb) => {
        model.listeners.add(cb);
        return { dispose: () => model.listeners.delete(cb) };
      },
      setLang: (next) => {
        const oldLanguage = model.lang;
        model.lang = next;
        for (const cb of model.listeners) cb({ oldLanguage, newLanguage: next });
      },
    };
    models.push(model);
    for (const cb of createListeners) cb(model as unknown as monaco.editor.ITextModel);
    return model;
  };

  const disposeModel = (model: FakeModel) => {
    for (const cb of disposeListeners) cb(model as unknown as monaco.editor.ITextModel);
    model.disposed = true;
    const idx = models.indexOf(model);
    if (idx !== -1) models.splice(idx, 1);
  };

  return { editorApi, createModel, disposeModel };
}

describe("installTypeScriptWorkerIdleReaper", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("stops the TypeScript worker after idle time once the last TS model is disposed", () => {
    vi.useFakeTimers();
    const { editorApi, createModel, disposeModel } = makeFakeMonaco();
    const tsOptions = { customWorkerPath: "x" };
    const tsStop = vi.fn();
    const jsStop = vi.fn();

    const cleanup = installTypeScriptWorkerIdleReaper(
      editorApi,
      {
        typescript: { workerOptions: tsOptions, setWorkerOptions: tsStop },
        javascript: { workerOptions: {}, setWorkerOptions: jsStop },
      },
      1_000,
    );

    const m1 = createModel("typescript");
    const m2 = createModel("typescript");
    disposeModel(m1);
    vi.advanceTimersByTime(2_000);
    expect(tsStop).not.toHaveBeenCalled();

    disposeModel(m2);
    vi.advanceTimersByTime(999);
    expect(tsStop).not.toHaveBeenCalled();

    vi.advanceTimersByTime(1);
    expect(tsStop).toHaveBeenCalledTimes(1);
    expect(tsStop).toHaveBeenCalledWith(tsOptions);
    expect(jsStop).not.toHaveBeenCalled();
    cleanup();
  });

  it("cancels shutdown when a new model opens before the idle timer expires", () => {
    vi.useFakeTimers();
    const { editorApi, createModel, disposeModel } = makeFakeMonaco();
    const tsStop = vi.fn();

    const cleanup = installTypeScriptWorkerIdleReaper(
      editorApi,
      {
        typescript: { workerOptions: {}, setWorkerOptions: tsStop },
        javascript: { workerOptions: {}, setWorkerOptions: vi.fn() },
      },
      1_000,
    );

    const m1 = createModel("typescript");
    disposeModel(m1);
    vi.advanceTimersByTime(500);

    const m2 = createModel("typescript");
    vi.advanceTimersByTime(2_000);
    expect(tsStop).not.toHaveBeenCalled();

    // Switching language away from typescript also schedules shutdown.
    m2.setLang("markdown");
    vi.advanceTimersByTime(1_000);
    expect(tsStop).toHaveBeenCalledTimes(1);
    cleanup();
  });
});
