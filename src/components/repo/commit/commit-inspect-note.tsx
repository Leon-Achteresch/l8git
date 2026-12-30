import { invoke } from "@tauri-apps/api/core";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";

type CommitNote = { notesRef: string } & (
  | { status: "text"; text: string }
  | { status: "missing" | "unsupported" | "too_large" }
);

type NoteState = CommitNote | { status: "loading" | "error" };

export function CommitInspectNote({ path, commit }: { path: string; commit: string }) {
  const { t } = useTranslation();
  const [note, setNote] = useState<NoteState>({ status: "loading" });
  const epoch = useRef(0);

  const loadNote = useCallback(async () => {
    const current = ++epoch.current;
    setNote({ status: "loading" });
    try {
      const result = await invoke<CommitNote>("repo_commit_note", { path, commit });
      if (epoch.current === current) setNote(result);
    } catch {
      if (epoch.current === current) setNote({ status: "error" });
    }
  }, [path, commit]);

  useEffect(() => {
    void loadNote();
    return () => {
      epoch.current++;
    };
  }, [loadNote]);

  return (
    <div className="space-y-1.5 text-muted-foreground">
      {"notesRef" in note && <code className="block break-all">{note.notesRef}</code>}
      {note.status === "loading" && <p role="status">{t("common.loading")}</p>}
      {note.status === "missing" && <p role="status">{t("commitInspect.localNote.missing")}</p>}
      {note.status === "unsupported" && <p role="status">{t("commitInspect.localNote.unsupported")}</p>}
      {note.status === "too_large" && <p role="status">{t("commitInspect.localNote.tooLarge")}</p>}
      {note.status === "error" && (
        <>
          <p role="status">{t("commitInspect.localNote.failed")}</p>
          <Button type="button" variant="outline" size="sm" onClick={() => void loadNote()}>
            {t("common.retry")}
          </Button>
        </>
      )}
      {note.status === "text" && note.text === "" && <p role="status">{t("commitInspect.localNote.empty")}</p>}
      {note.status === "text" && note.text !== "" && (
        <pre
          tabIndex={0}
          aria-label={t("commitInspect.localNote.title")}
          className="rounded-sm font-mono break-all whitespace-pre-wrap text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          {note.text}
        </pre>
      )}
    </div>
  );
}
