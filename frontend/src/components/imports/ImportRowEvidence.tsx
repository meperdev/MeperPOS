import { Badge } from "@/components/ui/Badge";
import { fieldLabel, getImportErrorCodeLabel } from "./labels";

function codeVariant(code: string) {
  if (code.startsWith("DUPLICATE")) return "danger" as const;
  return code.startsWith("INVALID") ? ("warning" as const) : ("secondary" as const);
}

/** The column as the person knows it, and what its cell says. */
function cellLine(field: string, value: string | undefined): string {
  const column = fieldLabel(field);
  // Only what may be a password comes without its value.
  if (value === undefined) return `${column}: no se muestra por seguridad`;
  return value === "" ? `${column}: la celda está vacía` : `${column} dice «${value}»`;
}

interface ImportRowEvidenceProps {
  row: number | undefined;
  code: string;
  /** Which record the row is. */
  subject?: string;
  field?: string;
  value?: string;
  /** Why it cannot be used and what to write. */
  message: string;
  /** A corrected row no longer says what was wrong. */
  resolved?: boolean;
  action?: React.ReactNode;
}

/** One failed row: which record, what its cell said and what to write. */
export function ImportRowEvidence({
  row,
  code,
  subject,
  field,
  value,
  message,
  resolved = false,
  action,
}: ImportRowEvidenceProps) {
  return (
    <div className="space-y-1">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
          <p className="min-w-0 break-words text-sm font-medium text-foreground">
            <span className="tabular-nums">Fila {row}</span>
            {subject && <> · {subject}</>}
          </p>
          {resolved ? (
            <Badge variant="success">Corregida</Badge>
          ) : (
            <Badge variant={codeVariant(code)}>{getImportErrorCodeLabel(code)}</Badge>
          )}
        </div>
        {action}
      </div>
      {field && !resolved && (
        <p className="break-words text-sm font-medium text-danger-text">
          {cellLine(field, value)}
        </p>
      )}
      <p className="break-words text-sm text-foreground">{message}</p>
    </div>
  );
}
