import { SlidersHorizontal } from "lucide-react";
import { useState, type Ref } from "react";
import { useTranslation } from "react-i18next";

import { BranchMultiSelect } from "@/components/repo/commit/branch-multi-select";
import { CommitSearchField } from "@/components/repo/commit/commit-search-field";
import { HistoryFilters } from "@/components/repo/commit/history-filters";
import { Button } from "@/components/ui/button";
import type { Branch, Commit } from "@/lib/repo-store";
import type { HistoryFilter } from "@/lib/use-history-query";

export function CommitFindBar({
  path,
  inputRef,
  branches,
  commits,
  filtered,
  filter,
  onFilterChange,
  onClose,
}: {
  path: string;
  inputRef: Ref<HTMLInputElement>;
  branches: Branch[];
  commits: Commit[];
  filtered: boolean;
  filter: HistoryFilter;
  onFilterChange: (filter: HistoryFilter) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [filtersOpen, setFiltersOpen] = useState(filtered);
  return (
    <div
      role="search"
      className="shrink-0 border-b border-border"
      onKeyDown={(event) => {
        if (event.key !== "Escape" || event.defaultPrevented || event.nativeEvent.isComposing) return;
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }}
    >
      <div className="flex items-center gap-1 px-2 py-1.5">
        <CommitSearchField path={path} inputRef={inputRef} grow />
        <Button
          type="button"
          variant={filtersOpen || filtered ? "secondary" : "ghost"}
          size="icon-sm"
          aria-expanded={filtersOpen}
          aria-label={t("historyFilters.advanced")}
          title={t("historyFilters.advanced")}
          onClick={() => setFiltersOpen(!filtersOpen)}
        >
          <SlidersHorizontal aria-hidden />
        </Button>
      </div>
      {filtersOpen && (
        <HistoryFilters path={path} commits={commits} value={filter} onChange={onFilterChange} compact>
          {branches.length > 0 && (
            <BranchMultiSelect
              branches={branches}
              selectedBranches={new Set(filter.refs)}
              onSelectionChange={(names) => onFilterChange({ ...filter, refs: [...names] })}
            />
          )}
        </HistoryFilters>
      )}
    </div>
  );
}
