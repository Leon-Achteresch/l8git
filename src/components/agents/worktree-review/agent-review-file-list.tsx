import { Check, FileDiff, FilePlus2 } from "lucide-react";
import { m, useReducedMotion } from "motion/react";
import { memo } from "react";
import { useTranslation } from "react-i18next";

import { AgentsEnter } from "@/components/agents/ui/agents-enter";
import type { AgentReviewFile } from "@/lib/agents/agent-review";
import { SPRING_LAYOUT } from "@/lib/motion/ease";

const FileRow = memo(function FileRow({
  file,
  selected,
  accepted,
  binaryLabel,
  reduce,
  onSelect,
}: {
  file: AgentReviewFile;
  selected: boolean;
  accepted: boolean;
  binaryLabel: string;
  reduce: boolean | null;
  onSelect: (path: string) => void;
}) {
  const Icon = file.untracked ? FilePlus2 : FileDiff;
  return (
    <li>
      <button
        type="button"
        onClick={() => onSelect(file.path)}
        data-active={selected}
        className="relative flex w-full min-w-0 items-center gap-2 rounded-[var(--ag-r-md)] px-2 text-left text-[var(--ag-text-2)] outline-none transition-[background-color,color,transform,box-shadow] duration-200 hover:bg-[var(--ag-hover)] hover:text-[var(--ag-text)] active:bg-[var(--ag-press)] focus-visible:ring-2 focus-visible:ring-ring data-[active=true]:bg-[var(--ag-surface)] data-[active=true]:text-[var(--ag-text)] data-[active=true]:shadow-[var(--ag-shadow-raise)] relative flex w-full items-center gap-2 px-2.5 py-1.5 text-left text-[0.6875rem]"
        title={file.path}
      >
        {selected ? (
          <m.span
            layoutId="agent-review-file"
            className="pointer-events-none absolute inset-0 rounded-[var(--ag-r-md)] bg-[var(--ag-selected)]"
            transition={reduce ? { duration: 0 } : SPRING_LAYOUT}
          />
        ) : null}
        <Icon className="relative z-[1] size-3 shrink-0 text-muted-foreground" />
        <span className="relative z-[1] min-w-0 flex-1 truncate font-mono text-[0.6875rem] text-[var(--ag-text)]">
          {file.path}
        </span>
        {accepted ? (
          <Check className="relative z-[1] size-3 shrink-0 text-git-added" />
        ) : null}
        <span className="relative z-[1] shrink-0 tabular-nums text-[0.625rem]">
          {file.binary ? (
            <span className="text-muted-foreground">{binaryLabel}</span>
          ) : (
            <>
              <span className="text-git-added">+{file.additions}</span>{" "}
              <span className="text-git-removed">-{file.deletions}</span>
            </>
          )}
        </span>
      </button>
    </li>
  );
});

export function AgentReviewFileList({
  files,
  selected,
  accepted,
  onSelect,
}: {
  files: readonly AgentReviewFile[];
  selected: string | null;
  accepted: ReadonlySet<string>;
  onSelect: (path: string) => void;
}) {
  const { t } = useTranslation();
  const reduce = useReducedMotion();

  if (files.length === 0) {
    return (
      <AgentsEnter className="flex h-full items-center justify-center px-4 text-center text-xs text-muted-foreground">
        {t("agentReview.noChanges")}
      </AgentsEnter>
    );
  }

  return (
    <m.ul layoutRoot className="[scrollbar-color:color-mix(in_oklab,var(--foreground)_16%,transparent)_transparent] [scrollbar-width:thin] h-full min-h-0 overflow-y-auto py-1">
      {files.map((file) => (
        <FileRow
          key={file.path}
          file={file}
          selected={file.path === selected}
          accepted={accepted.has(file.path)}
          binaryLabel={t("agentReview.binary")}
          reduce={reduce}
          onSelect={onSelect}
        />
      ))}
    </m.ul>
  );
}
