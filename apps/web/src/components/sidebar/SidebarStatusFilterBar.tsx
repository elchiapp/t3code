import { useGT } from "gt-react";

import { cn } from "~/lib/utils";
import { SIDEBAR_STATUS_FILTERS, type SidebarStatusFilter } from "../Sidebar.logic";

export interface SidebarStatusFilterBarProps {
  selectedFilters: readonly SidebarStatusFilter[];
  onToggleFilter: (filter: SidebarStatusFilter) => void;
}

const FILTER_STYLES: Record<
  SidebarStatusFilter,
  { readonly dotClassName: string; readonly selectedClassName: string }
> = {
  working: {
    dotClassName: "bg-sky-500 dark:bg-sky-400",
    selectedClassName:
      "border-sky-500/35 bg-sky-500/12 text-sky-700 hover:bg-sky-500/18 dark:border-sky-400/35 dark:bg-sky-400/14 dark:text-sky-300 dark:hover:bg-sky-400/20",
  },
  needs_input: {
    dotClassName: "bg-amber-500 dark:bg-amber-400",
    selectedClassName:
      "border-amber-500/35 bg-amber-500/12 text-amber-800 hover:bg-amber-500/18 dark:border-amber-400/35 dark:bg-amber-400/14 dark:text-amber-300 dark:hover:bg-amber-400/20",
  },
  review: {
    dotClassName: "bg-emerald-500 dark:bg-emerald-400",
    selectedClassName:
      "border-emerald-500/35 bg-emerald-500/12 text-emerald-800 hover:bg-emerald-500/18 dark:border-emerald-400/35 dark:bg-emerald-400/14 dark:text-emerald-300 dark:hover:bg-emerald-400/20",
  },
};

const UNSELECTED_PILL_CLASS_NAME =
  "border-sidebar-border bg-transparent text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground";

export function SidebarStatusFilterBar({
  selectedFilters,
  onToggleFilter,
}: SidebarStatusFilterBarProps) {
  const gt = useGT();
  const labels: Record<SidebarStatusFilter, string> = {
    working: gt({ context: "sidebar status filter" })`Working`,
    needs_input: gt({ context: "sidebar status filter" })`Needs input`,
    review: gt({ context: "sidebar status filter" })`Review`,
  };

  return (
    <div
      role="group"
      aria-label={gt`Filter threads by status`}
      data-testid="sidebar-status-filters"
      className="mt-1.5 flex flex-wrap items-center gap-1"
    >
      {SIDEBAR_STATUS_FILTERS.map((filter) => {
        const isSelected = selectedFilters.includes(filter);
        const styles = FILTER_STYLES[filter];
        return (
          <button
            key={filter}
            type="button"
            aria-pressed={isSelected}
            data-status-filter={filter}
            data-selected={isSelected ? "true" : undefined}
            onClick={() => onToggleFilter(filter)}
            className={cn(
              "inline-flex h-6 shrink-0 cursor-pointer select-none items-center gap-1 whitespace-nowrap rounded-full border px-1.5 text-2xs font-medium leading-none transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring/70",
              isSelected ? styles.selectedClassName : UNSELECTED_PILL_CLASS_NAME,
            )}
          >
            <span
              aria-hidden
              className={cn("size-1.5 shrink-0 rounded-full", styles.dotClassName)}
            />
            <span>{labels[filter]}</span>
          </button>
        );
      })}
    </div>
  );
}
