import { useId } from "react";
import { EyeOff, Info } from "lucide-react";
import { cn } from "@/lib/utils";
import type { ImportNotice, ImportNoticeCode } from "@/types";

export const IGNORED_CODES = new Set<ImportNoticeCode>([
  "UNKNOWN_COLUMNS",
  "DUPLICATE_COLUMNS",
  "DISABLED_COLUMNS",
  "NOT_UPDATED_FIELDS",
  "INVALID_IMAGE_URL",
]);

function affectedRows({ rows, count }: ImportNotice): string {
  const rest = count - rows.length;
  return `${rows.length === 1 ? "Fila" : "Filas"} ${rows.join(", ")}${
    rest > 0 ? ` y ${rest.toLocaleString("es-CO")} más` : ""
  }`;
}

function NoticeGroup({
  title,
  icon: Icon,
  notices,
  className,
}: {
  title: string;
  icon: typeof Info;
  notices: ImportNotice[];
  className: string;
}) {
  const titleId = useId();

  if (notices.length === 0) return null;

  return (
    <div
      role="group"
      aria-labelledby={titleId}
      className={cn("space-y-1.5 rounded-lg border px-3 py-2.5", className)}
    >
      <p id={titleId} className="flex items-center gap-1.5 text-[13px] font-semibold text-foreground">
        <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        {title}
      </p>
      <ul className="space-y-1.5">
        {notices.map((notice) => (
          <li key={notice.code} className="break-words text-sm text-foreground">
            {notice.message}
            {notice.rows.length > 0 && (
              <span className="block text-[13px] tabular-nums text-muted-foreground">
                {affectedRows(notice)}
              </span>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** What the importer takes for granted, apart from what it leaves out. */
export function ImportNotices({ notices }: { notices: ImportNotice[] }) {
  return (
    <>
      <NoticeGroup
        title="Se asume"
        icon={Info}
        notices={notices.filter((notice) => !IGNORED_CODES.has(notice.code))}
        className="border-warning/30 bg-warning/10"
      />
      <NoticeGroup
        title="Se ignora"
        icon={EyeOff}
        notices={notices.filter((notice) => IGNORED_CODES.has(notice.code))}
        className="border-dashed border-border bg-muted/30"
      />
    </>
  );
}
