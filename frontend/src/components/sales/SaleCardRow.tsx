import type { ReactNode } from "react";

/** One quiet line of a sale card: no label, never more than one line. */
export function SaleCardRow({ children, title }: { children: ReactNode; title?: string }) {
  return (
    <p className="truncate text-[13px] text-muted-foreground" title={title}>
      {children}
    </p>
  );
}
