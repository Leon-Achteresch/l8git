import type { StatusEntry } from "@/lib/repo-store";
import type { ChangeSector } from "./commit-panel-types";
import { GIT_TONE } from "./git-tone";

const STATUS: Record<string, { labelKey: string; tone: string }> = {
  A: { labelKey: "compare.added", tone: GIT_TONE.added },
  U: { labelKey: "audit.untracked", tone: GIT_TONE.added },
  M: { labelKey: "compare.modified", tone: GIT_TONE.modified },
  D: { labelKey: "compare.deleted", tone: GIT_TONE.removed },
  R: { labelKey: "compare.renamed", tone: GIT_TONE.moved },
  C: { labelKey: "compare.copied", tone: GIT_TONE.moved },
};

export function StatusLetter({
  entry,
  sector,
  t,
}: {
  entry: StatusEntry;
  sector: ChangeSector;
  t: (key: string) => string;
}) {
  const code = sector === "staged" ? entry.index_status : entry.worktree_status;
  const letter = sector === "unstaged" && entry.untracked ? "U" : code.trim();
  const status = STATUS[letter];
  return (
    <span
      title={status && t(status.labelKey)}
      className={`w-4 shrink-0 text-center text-xs font-semibold ${status?.tone ?? "text-muted-foreground"}`}
    >
      {letter}
    </span>
  );
}
