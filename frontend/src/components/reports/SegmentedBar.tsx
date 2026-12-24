import { cn } from "@/lib/utils";

/**
 * One 100% bar drawn like the dashboard's category chart: 2px gaps, soft
 * corners, and the segment the legend points at stays at full strength.
 * The figures live in the legend under it.
 */
export function SegmentedBar({
  label,
  segments,
  active,
}: {
  label: string;
  segments: Array<{ key: string; value: number; color: string; title: string }>;
  /** Key of the segment under the pointer or focus on its legend row. */
  active: string | null;
}) {
  return (
    <div role="img" aria-label={label} className="flex h-2.5 w-full gap-0.5">
      {segments.map((segment) => (
        <div
          key={segment.key}
          title={segment.title}
          className={cn(
            "min-w-0.5 basis-0 rounded-[2px] transition-opacity duration-150 first:rounded-l-[5px] last:rounded-r-[5px]",
            active !== null && active !== segment.key && "opacity-30",
          )}
          style={{ flexGrow: segment.value, backgroundColor: segment.color }}
        />
      ))}
    </div>
  );
}
