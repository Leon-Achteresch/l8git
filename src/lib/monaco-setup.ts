import * as monaco from "monaco-editor";
import { loader } from "@monaco-editor/react";

import EditorWorker from "monaco-editor/editor/editor.worker.js?worker";
import TypeScriptWorker from "monaco-editor/language/typescript/ts.worker.js?worker";
import JsonWorker from "monaco-editor/language/json/json.worker.js?worker";
import CssWorker from "monaco-editor/language/css/css.worker.js?worker";
import HtmlWorker from "monaco-editor/language/html/html.worker.js?worker";

// Vite emits separate local assets. Each language starts its worker on demand
// so diagnostics and diff computation stay off the input thread, also offline.
self.MonacoEnvironment = {
  getWorker(_moduleId, label) {
    switch (label) {
      case "typescript":
      case "javascript": return new TypeScriptWorker();
      case "json": return new JsonWorker();
      case "css":
      case "scss":
      case "less": return new CssWorker();
      case "html":
      case "handlebars":
      case "razor": return new HtmlWorker();
      default: return new EditorWorker();
    }
  },
};
loader.config({ monaco });

monaco.editor.defineTheme("l8-light", {
  base: "vs",
  inherit: true,
  rules: [],
  colors: { "editor.background": "#fcfbf8", "editorGutter.background": "#fcfbf8" },
});
monaco.editor.defineTheme("l8-dark", {
  base: "vs-dark",
  inherit: true,
  rules: [],
  colors: { "editor.background": "#15151b", "editorGutter.background": "#15151b" },
});

// Monaco 0.57's TypeScript/JavaScript WorkerManager has no idle shutdown
// (setMaximumWorkerIdleTime is a no-op), so once a TS/JS file is viewed the
// ~144 MB language service worker stays alive for the rest of the session.
// Re-setting workerOptions fires defaults.onDidChange(), which calls
// WorkerManager._stopWorker(); Monaco restarts it seamlessly on next use.
export const TS_WORKER_IDLE_MS = 60_000;

type WorkerLanguage = "typescript" | "javascript";
type TsDefaults = {
  readonly workerOptions: monaco.typescript.WorkerOptions;
  setWorkerOptions(options: monaco.typescript.WorkerOptions): void;
};

function isWorkerLanguage(lang: string): lang is WorkerLanguage {
  return lang === "typescript" || lang === "javascript";
}

export function installTypeScriptWorkerIdleReaper(
  editorApi: Pick<typeof monaco.editor, "getModels" | "onDidCreateModel" | "onWillDisposeModel">,
  defaults: Record<WorkerLanguage, TsDefaults>,
  idleMs = TS_WORKER_IDLE_MS,
): () => void {
  const timers: Record<WorkerLanguage, ReturnType<typeof setTimeout> | null> = {
    typescript: null,
    javascript: null,
  };
  const langDisposables = new Map<monaco.editor.ITextModel, monaco.IDisposable>();

  const hasModels = (lang: WorkerLanguage) =>
    editorApi.getModels().some((model) => !model.isDisposed() && model.getLanguageId() === lang);

  const cancel = (lang: WorkerLanguage) => {
    const timer = timers[lang];
    if (timer !== null) {
      clearTimeout(timer);
      timers[lang] = null;
    }
  };

  const scheduleIfIdle = (lang: WorkerLanguage, excluding?: monaco.editor.ITextModel) => {
    cancel(lang);
    const active = editorApi
      .getModels()
      .some((model) => model !== excluding && !model.isDisposed() && model.getLanguageId() === lang);
    if (active) return;
    timers[lang] = setTimeout(() => {
      timers[lang] = null;
      if (hasModels(lang)) return;
      const target = defaults[lang];
      target.setWorkerOptions(target.workerOptions);
    }, idleMs);
  };

  const trackModel = (model: monaco.editor.ITextModel) => {
    const lang = model.getLanguageId();
    if (isWorkerLanguage(lang)) cancel(lang);
    const sub = model.onDidChangeLanguage((event) => {
      if (isWorkerLanguage(event.newLanguage)) cancel(event.newLanguage);
      if (isWorkerLanguage(event.oldLanguage)) scheduleIfIdle(event.oldLanguage);
    });
    langDisposables.set(model, sub);
  };

  for (const model of editorApi.getModels()) trackModel(model);

  const onCreate = editorApi.onDidCreateModel(trackModel);
  const onDispose = editorApi.onWillDisposeModel((model) => {
    langDisposables.get(model)?.dispose();
    langDisposables.delete(model);
    const lang = model.getLanguageId();
    if (isWorkerLanguage(lang)) scheduleIfIdle(lang, model);
  });

  return () => {
    cancel("typescript");
    cancel("javascript");
    onCreate.dispose();
    onDispose.dispose();
    for (const sub of langDisposables.values()) sub.dispose();
    langDisposables.clear();
  };
}

installTypeScriptWorkerIdleReaper(monaco.editor, {
  typescript: monaco.typescript.typescriptDefaults,
  javascript: monaco.typescript.javascriptDefaults,
});
