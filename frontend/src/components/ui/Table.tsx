"use client";

import { createContext, useContext, type ReactNode } from "react";
import { cn } from "@/lib/utils";

type TableVariant = "primary" | "accent" | "default";

interface TableContextValue {
  variant: TableVariant;
  isHeader: boolean;
}

const TableContext = createContext<TableContextValue>({
  variant: "default",
  isHeader: false,
});

// Every variant paints the same rows today; `variant` stays accepted for callers.
const headerRowClasses = "border-b border-border/60 bg-muted/35";

const bodyRowClasses =
  "border-b border-border/50 transition-colors hover:bg-muted/30 last:border-b-0";

interface TableProps {
  variant?: TableVariant;
  className?: string;
  children: ReactNode;
}

export function Table({
  variant = "default",
  className,
  children,
}: TableProps) {
  return (
    <TableContext.Provider value={{ variant, isHeader: false }}>
      <table className={cn("w-full text-sm", className)}>{children}</table>
    </TableContext.Provider>
  );
}

interface TableHeaderProps {
  className?: string;
  children: ReactNode;
}

export function TableHeader({ className, children }: TableHeaderProps) {
  const { variant } = useContext(TableContext);
  return (
    <TableContext.Provider value={{ variant, isHeader: true }}>
      <thead className={className}>{children}</thead>
    </TableContext.Provider>
  );
}

interface TableRowProps extends React.ComponentPropsWithoutRef<"tr"> {
  className?: string;
  children: ReactNode;
}

export function TableRow({ className, children, ...props }: TableRowProps) {
  const { isHeader } = useContext(TableContext);
  const rowClasses = isHeader ? headerRowClasses : bodyRowClasses;
  return (
    <tr className={cn(rowClasses, className)} {...props}>
      {children}
    </tr>
  );
}

interface TableCellProps {
  as?: "td" | "th";
  /** Right-aligns the cell with tabular figures: money, quantities, counts. */
  numeric?: boolean;
  /** Header cells only; they head their column unless told otherwise. */
  scope?: React.ComponentPropsWithoutRef<"th">["scope"];
  className?: string;
  children: ReactNode;
}

export function TableCell({
  as = "td",
  numeric = false,
  scope = "col",
  className,
  children,
}: TableCellProps) {
  const Comp = as;
  return (
    <Comp
      scope={as === "th" ? scope : undefined}
      className={cn(
        // A 14px body inside the old 20px gutters widened every table by ~2%
        // and pushed the last column out of a 1366px viewport: the gutter gives
        // that back below 2xl, where the columns are tight.
        "py-3 px-4 2xl:px-5",
        // The row is content at body size; the caption above it is a micro-label.
        as === "th" ? "text-xs" : "text-sm",
        as === "th" && "font-medium text-muted-foreground",
        as === "th" && !numeric && "text-left",
        numeric && "text-right tabular-nums",
        className,
      )}
    >
      {children}
    </Comp>
  );
}
