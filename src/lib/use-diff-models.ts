import * as Monaco from "monaco-editor";
import { useEffect, useRef, useState } from "react";

export function useDiffModels() {
  const [paths] = useState(() => {
    const id = crypto.randomUUID();
    return {
      originalModelPath: `inmemory://diff/${id}/original`,
      modifiedModelPath: `inmemory://diff/${id}/modified`,
    };
  });
  const mountedRef = useRef(false);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      queueMicrotask(() => {
        if (mountedRef.current) return;
        for (const path of Object.values(paths)) {
          Monaco.editor.getModel(Monaco.Uri.parse(path))?.dispose();
        }
      });
    };
  }, [paths]);
  return { ...paths, keepCurrentOriginalModel: true, keepCurrentModifiedModel: true };
}
