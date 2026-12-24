"use client";

import { cn } from "@/lib/utils";

interface CategoryChartLegendProps {
  categories: string[];
  colorMap: Map<string, string>;
  /** Category held by a tap or click, if any. */
  pinned: string | null;
  onPin: (category: string | null) => void;
  /** Category under the pointer or the keyboard focus, if any. */
  onPreview: (category: string | null) => void;
}

/**
 * Category key under the chart: hover or focus previews a category across every
 * day, a tap or click pins it and a second one releases it.
 */
export function CategoryChartLegend({
  categories,
  colorMap,
  pinned,
  onPin,
  onPreview,
}: CategoryChartLegendProps) {
  return (
    // Capped so many categories scroll instead of squeezing the plot away.
    <ul
      aria-label="Categorías"
      className="-mx-3 mt-2 flex max-h-24 shrink-0 flex-wrap gap-1 overflow-y-auto scrollbar-app p-1"
    >
      {categories.map((category) => (
        <li key={category} className="min-w-0">
          <button
            type="button"
            aria-pressed={pinned === category}
            onMouseEnter={() => onPreview(category)}
            onMouseLeave={() => onPreview(null)}
            onFocus={() => onPreview(category)}
            onBlur={() => onPreview(null)}
            onClick={() => {
              const release = pinned === category;
              onPin(release ? null : category);
              // The pointer or focus is still here: without this a release
              // would look like nothing happened, above all on touch.
              onPreview(release ? null : category);
            }}
            className={cn(
              "flex h-10 max-w-full items-center gap-1.5 rounded-md px-2 text-[13px] text-muted-foreground transition-colors duration-150 sm:h-9",
              "hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary/40",
              pinned === category && "bg-muted font-medium text-foreground",
            )}
          >
            <span
              aria-hidden="true"
              className="h-2 w-2 shrink-0 rounded-sm"
              style={{ backgroundColor: colorMap.get(category) }}
            />
            <span className="truncate">{category}</span>
          </button>
        </li>
      ))}
    </ul>
  );
}
