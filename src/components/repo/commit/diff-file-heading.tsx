import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { FilePathLabel } from "./file-path-label";
import { GIT_TONE } from "./git-tone";
import { OverflowMenu } from "./overflow-menu";

export type DiffStats = { additions: number; deletions: number };

export function DiffFileHeading({
  path,
  title,
  stats,
  menu,
  children,
}: {
  path: string;
  title?: string;
  stats?: DiffStats;
  menu?: ReactNode;
  children?: ReactNode;
}) {
  const { t } = useTranslation();
  return (
    <div className="flex h-9 shrink-0 items-center gap-3 border-b border-border/60 pl-3 pr-1.5 text-[0.8125rem]">
      <FilePathLabel path={path} title={title} className="flex-1" />
      {children}
      {stats && stats.additions + stats.deletions > 0 && (
        <span className="flex shrink-0 gap-1.5 text-xs font-medium tabular-nums">
          <span className={GIT_TONE.added}>+{stats.additions}</span>
          <span className={GIT_TONE.removed}>−{stats.deletions}</span>
        </span>
      )}
      {menu && <OverflowMenu label={t("diffView.options")}>{menu}</OverflowMenu>}
    </div>
  );
}
