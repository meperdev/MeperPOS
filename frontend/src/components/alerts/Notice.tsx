"use client";

import Link from "next/link";
import {
  ChevronRight,
  ClipboardList,
  CreditCard,
  Gauge,
  HandCoins,
  Package,
} from "lucide-react";
import {
  filterNavItems,
  visibleAccountMenuSections,
} from "@/components/layout/nav-routes";
import { Button } from "@/components/ui/Button";
import { useAuth } from "@/contexts/AuthContext";
import { useToast } from "@/contexts/ToastContext";
import type { AlertCategory, AppAlert } from "@/hooks/useAlerts";
import type { AppRole } from "@/lib/auth";
import { cn } from "@/lib/utils";

export const CATEGORY_ICON: Record<AlertCategory, React.ReactNode> = {
  billing: <CreditCard className="h-4 w-4" aria-hidden="true" />,
  limits: <Gauge className="h-4 w-4" aria-hidden="true" />,
  stock: <Package className="h-4 w-4" aria-hidden="true" />,
  loans: <HandCoins className="h-4 w-4" aria-hidden="true" />,
  tasks: <ClipboardList className="h-4 w-4" aria-hidden="true" />,
};

const CATEGORY_LABEL: Record<AlertCategory, string> = {
  billing: "facturación",
  limits: "límites del plan",
  stock: "inventario",
  loans: "préstamos",
  tasks: "tareas",
};

/** Whether the navigation offers this role the screen behind `href`. */
export function canEnter(role: AppRole | undefined, href: string): boolean {
  const path = href.split("?")[0];
  return [...filterNavItems(role), ...visibleAccountMenuSections(role)].some(
    (destination) => destination.href === path,
  );
}

/**
 * What a mark that was not saved says. Read only by the pieces a person can mark
 * with, so a closed bell asks nothing of the toast provider.
 */
function useMarkFailed() {
  const toast = useToast();
  return () =>
    toast.error("No se pudo marcar como leída. Inténtalo de nuevo.");
}

export function MarkAllButton({
  onMark,
  className,
}: {
  onMark: (onFailure: () => void) => void;
  className?: string;
}) {
  const onFailure = useMarkFailed();

  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      onClick={() => onMark(onFailure)}
      className={className}
    >
      Marcar todas como leídas
    </Button>
  );
}

/** The part of the feed the server could not read, with a way to ask again. */
export function UncheckedNotice({
  categories,
  onRetry,
  className,
}: {
  categories: AlertCategory[];
  onRetry: () => void;
  className?: string;
}) {
  return (
    <div
      role="status"
      className={cn(
        "flex flex-wrap items-center justify-between gap-2",
        className,
      )}
    >
      <p className="min-w-0 text-[13px] text-warning-text">
        {`No se pudo revisar: ${categories.map((category) => CATEGORY_LABEL[category]).join(", ")}.`}
      </p>
      <Button type="button" variant="ghost" size="sm" onClick={onRetry}>
        Reintentar
      </Button>
    </div>
  );
}

/**
 * One notice, the same in the bell and on the notifications page. Where the role
 * can enter its destination it is a link; otherwise pressing it only marks it as
 * read. Either way it is read once the person opens it. A notice whose read state
 * is unknown is drawn as neither: full strength, no unread mark.
 */
export function NoticeRow({
  notice,
  onRead,
  onOpen,
}: {
  notice: AppAlert;
  onRead: (onFailure: () => void) => void;
  /** Called when the row navigates away. */
  onOpen?: () => void;
}) {
  const { user } = useAuth();
  const onFailure = useMarkFailed();
  const linked = canEnter(user?.role, notice.href);
  const unread = notice.unread === true;
  const read = notice.unread === false;
  const rowClassName =
    "group flex w-full items-center gap-3 px-3.5 py-3 text-left transition-colors duration-150 focus-visible:outline-none focus-visible:bg-muted/50";

  const content = (
    <>
      {/* One tile per category, tinted by severity while unread: the row's first
          read is how urgent it is, not which module raised it. */}
      <span
        className={cn(
          "grid h-8 w-8 shrink-0 place-items-center rounded-lg",
          unread && notice.severity === "critical"
            ? "bg-danger/10 text-danger-text"
            : unread && notice.severity === "warning"
              ? "bg-warning/10 text-warning-text"
              : "bg-muted text-muted-foreground",
        )}
      >
        {CATEGORY_ICON[notice.category]}
      </span>
      <span className="min-w-0 flex-1 break-words">
        {unread && <span className="sr-only">Sin leer. </span>}
        <span
          className={cn(
            "block text-sm",
            unread ? "font-semibold" : "font-medium",
            read ? "text-muted-foreground" : "text-foreground",
          )}
        >
          {notice.title}
        </span>
        <span className="mt-0.5 block text-[13px] leading-snug text-muted-foreground">
          {notice.detail}
        </span>
        {!linked && unread && (
          <span className="mt-1 block text-[13px] font-medium text-foreground">
            Marcar como leída
          </span>
        )}
      </span>
      {unread && (
        <span
          aria-hidden="true"
          data-testid="alert-unread-dot"
          className="h-1.5 w-1.5 shrink-0 rounded-full bg-warning"
        />
      )}
      {/* Quiet until the row is the one being read, so a list of notices keeps
          the shape of a list of messages instead of a list of buttons. A touch
          screen has no hover, so it always shows there. */}
      {linked && (
        <ChevronRight
          aria-hidden="true"
          className="h-4 w-4 shrink-0 text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100 [@media(hover:none)]:opacity-100"
        />
      )}
    </>
  );

  if (linked) {
    return (
      <Link
        href={notice.href}
        onClick={() => {
          onRead(onFailure);
          onOpen?.();
        }}
        className={cn(rowClassName, "hover:bg-muted/50")}
      >
        {content}
      </Link>
    );
  }

  return (
    <button
      type="button"
      // Stays focusable after reading, so the keyboard keeps its place.
      aria-disabled={!unread}
      onClick={unread ? () => onRead(onFailure) : undefined}
      className={cn(
        rowClassName,
        unread ? "hover:bg-muted/50" : "cursor-default",
      )}
    >
      {content}
    </button>
  );
}
