import type * as Monaco from "monaco-editor";
import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { changedLines } from "@/lib/changed-lines";

type CodeEditor = Monaco.editor.IStandaloneCodeEditor;

export const isTyping = (event: KeyboardEvent) =>
  event.target instanceof Element && event.target.closest("input, textarea, .monaco-editor") !== null;

function replaceChangedLines(editor: CodeEditor, next: string) {
  const model = editor.getModel();
  const edit = model && changedLines(model.getValue(), next);
  if (!edit) return;
  const from = model.getPositionAt(edit.start);
  const to = model.getPositionAt(edit.end);
  editor.pushUndoStop();
  editor.executeEdits("", [{
    range: { startLineNumber: from.lineNumber, startColumn: from.column, endLineNumber: to.lineNumber, endColumn: to.column },
    text: edit.text,
    forceMoveMarkers: true,
  }]);
  editor.pushUndoStop();
}

export function useResultEditor(initialText: string) {
  const [text, setText] = useState(initialText);
  const [mounted, setMounted] = useState<{ editor: CodeEditor; monaco: typeof Monaco } | null>(null);
  const editorText = useRef(initialText);
  const applying = useRef(false);
  const editor = mounted?.editor ?? null;

  const onChange = useCallback((value: string | undefined) => {
    if (applying.current) return;
    editorText.current = value ?? "";
    setText(editorText.current);
  }, []);
  const onMount = useCallback((editor: CodeEditor, monaco: typeof Monaco) => setMounted({ editor, monaco }), []);

  useLayoutEffect(() => {
    if (!editor || editorText.current === text) return;
    applying.current = true;
    try {
      replaceChangedLines(editor, text);
    } finally {
      applying.current = false;
    }
    editorText.current = text;
  }, [editor, text]);

  return { text, setText, editor, monaco: mounted?.monaco ?? null, onChange, onMount };
}
