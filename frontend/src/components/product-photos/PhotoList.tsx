const VISIBLE = 100;

const count = (value: number) => value.toLocaleString("es-CO");

/** A collapsible list of files or products, each with its reason when it has one. */
export function PhotoList({
  title,
  entries,
  open,
  total = entries.length,
}: {
  title: string;
  entries: Array<{ name: string; message?: string }>;
  open?: boolean;
  /** Counts the entries the server did not send too. */
  total?: number;
}) {
  if (entries.length === 0) return null;

  return (
    <details open={open} className="rounded-lg border border-border/60">
      <summary className="cursor-pointer rounded-lg px-3 py-2 text-[13px] font-medium text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40">
        {title} ({count(total)})
      </summary>
      <ul className="max-h-64 divide-y divide-border/60 overflow-y-auto border-t border-border/60">
        {entries.slice(0, VISIBLE).map((entry, index) => (
          <li key={index} className="space-y-0.5 px-3 py-2">
            <p className="id-text break-all text-[13px] text-muted-foreground">{entry.name}</p>
            {entry.message && (
              <p className="break-words text-sm text-foreground">{entry.message}</p>
            )}
          </li>
        ))}
      </ul>
      {total > Math.min(VISIBLE, entries.length) && (
        <p className="border-t border-border/60 px-3 py-2 text-[13px] text-muted-foreground">
          Se muestran {count(Math.min(VISIBLE, entries.length))} de {count(total)}.
        </p>
      )}
    </details>
  );
}
