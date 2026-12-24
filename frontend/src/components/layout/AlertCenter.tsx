"use client";

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import Link from "next/link";
import { ArrowRight, AlertTriangle, Bell, Check } from "lucide-react";
import { cn } from "@/lib/utils";
import {
  computeAlertPanelGeometry,
  computeHeaderAlertPanelGeometry,
  type AlertPanelGeometry,
} from "@/components/layout/alert-panel-geometry";
import {
  canEnter,
  MarkAllButton,
  NoticeRow,
  UncheckedNotice,
} from "@/components/alerts/Notice";
import { readNotices } from "@/components/alerts/read-notices";
import { useAuth } from "@/contexts/AuthContext";
import { useAlerts } from "@/hooks/useAlerts";
import { Button } from "@/components/ui/Button";

/**
 * Where the panel opens from. `auto` is the pair the bell had before the
 * desktop header existed: the rail footer's flyout on wide screens, the pinned
 * sheet under the phone's top bar below `lg`. `header` is the mount site saying
 * "I am the top-right corner of the page", where the flyout math would open the
 * panel over the bar instead of under it.
 */
export type AlertPanelPlacement = "auto" | "header";

export function AlertCenter({
  className,
  buttonClassName,
  collapsed = false,
  placement = "auto",
}: {
  className?: string;
  /** Trigger surface; the rail styles it as a tile instead of a bare glyph. */
  buttonClassName?: string;
  collapsed?: boolean;
  placement?: AlertPanelPlacement;
}) {
  const { user } = useAuth();
  const {
    alerts,
    unavailable,
    isError,
    isAnswered,
    hasScope,
    refetch,
    markAsRead,
  } = useAlerts();
  const { ordered, unread, marksUnknown } = readNotices(alerts);
  const unreadCount = unread.length;
  const countLabel = unreadCount > 9 ? "9+" : String(unreadCount);

  const [open, setOpen] = useState(false);
  const [coords, setCoords] = useState<AlertPanelGeometry | null>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node;
      if (panelRef.current?.contains(target)) return;
      if (buttonRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setOpen(false);
      // Escape is a dismissal, not a jump to the top of the page: the operator
      // stays where they were, on the bell that opened the panel.
      buttonRef.current?.focus();
    };
    // The geometry is measured once; a viewport change would leave it stale.
    const onResize = () => setOpen(false);
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    window.addEventListener("resize", onResize);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("resize", onResize);
    };
  }, [open]);

  const toggle = () => {
    if (open) {
      setOpen(false);
      return;
    }
    const element = buttonRef.current;
    if (element && placement === "header") {
      // The actions cluster is the header's right content edge — the same line
      // the account menu ends on. Reading it from the mount site keeps the two
      // popovers aligned without either knowing the other exists.
      const actions = element.closest<HTMLElement>("[data-app-header-actions]");
      setCoords(
        computeHeaderAlertPanelGeometry({
          anchor: element.getBoundingClientRect(),
          alignRight: (actions ?? element).getBoundingClientRect().right,
          viewportWidth: window.innerWidth,
          viewportHeight: window.innerHeight,
        }),
      );
    } else if (element && window.innerWidth >= 1024) {
      const rect = element.getBoundingClientRect();
      const sidebar = element.closest("[data-sidebar-root]");
      const railRight = sidebar
        ? sidebar.getBoundingClientRect().right
        : rect.right;
      setCoords(
        computeAlertPanelGeometry({
          anchor: rect,
          viewportWidth: window.innerWidth,
          viewportHeight: window.innerHeight,
          railRight,
        }),
      );
    } else {
      setCoords(null);
    }
    setOpen(true);
    void refetch();
  };

  const tone = unread.some((alert) => alert.severity === "critical")
    ? "bg-danger-text"
    : "bg-warning-text";

  return (
    <div className={cn("inline-flex", className)}>
      <button
        ref={buttonRef}
        type="button"
        onClick={toggle}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={
          unreadCount > 0
            ? `Notificaciones, ${countLabel} sin leer`
            : "Notificaciones"
        }
        title="Notificaciones"
        className={cn(
          "relative flex h-11 w-11 items-center justify-center rounded-md text-muted-foreground transition-colors duration-150 hover:bg-muted/60 hover:text-foreground lg:h-8 lg:w-8",
          collapsed && "mx-auto",
          buttonClassName,
        )}
      >
        <Bell className="h-4 w-4" aria-hidden="true" />
        {unreadCount > 0 && (
          <span
            aria-hidden="true"
            data-testid="alert-badge"
            className={cn(
              "absolute -right-0.5 -top-0.5 grid h-4 min-w-4 place-items-center rounded-full px-1 text-xs font-semibold leading-none tabular-nums text-background ring-2 ring-card",
              tone,
            )}
          >
            {countLabel}
          </span>
        )}
      </button>

      {open &&
        createPortal(
          <div
            ref={panelRef}
            role="dialog"
            aria-label="Notificaciones"
            tabIndex={-1}
            style={coords ?? undefined}
            className={cn(
              // The account menu's surface, one family: same radius, hairline,
              // shadow, and the same 0.3s fade. The panel sits above the page
              // chrome because it is portaled to the body, not nested in a bar.
              "fixed z-[95] flex flex-col overflow-hidden rounded-xl border border-border bg-card shadow-lg shadow-black/10 animate-fade-in focus-visible:outline-none",
              coords
                ? "w-[22rem]"
                : // Pinned under the mobile header and inside the side insets, never
                  // taller than the space that header leaves.
                  "left-[max(0.75rem,var(--safe-left))] right-[max(0.75rem,var(--safe-right))] top-[calc(var(--mobile-header)+var(--safe-top)+0.5rem)] max-h-[calc(100dvh-var(--mobile-header)-var(--safe-top)-0.5rem-var(--safe-bottom))]",
            )}
          >
            <div className="shrink-0 border-b border-border/60 px-3.5 py-2.5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-2">
                  <Bell className="h-3.5 w-3.5 text-muted-foreground" aria-hidden="true" />
                  <h2 className="text-[13px] font-semibold text-foreground">Notificaciones</h2>
                  {unreadCount > 0 && (
                    <span className="inline-flex items-center rounded-md border border-border/70 bg-muted/50 px-1.5 py-0.5 text-xs font-medium text-muted-foreground tabular-nums">
                      {countLabel}
                    </span>
                  )}
                </div>
                {/* The way out of the panel, worded for the room the header has.
                    The footer block that used to hold this link is gone: it was
                    a second slab of chrome under rows that already end the
                    panel. */}
                {canEnter(user?.role, "/alerts") && (
                  <Link
                    href="/alerts"
                    onClick={() => setOpen(false)}
                    aria-label="Ver todas las notificaciones"
                    className="flex shrink-0 items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 focus-visible:ring-offset-1 focus-visible:ring-offset-background"
                  >
                    Ver todas
                    <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                  </Link>
                )}
              </div>
              {unreadCount > 0 && (
                <MarkAllButton
                  onMark={(onFailure) => {
                    markAsRead(unread, onFailure);
                    // The button leaves with the last unread notice.
                    panelRef.current?.focus();
                  }}
                  className="-ml-3 mt-1"
                />
              )}
            </div>

            {alerts.length > 0 && unavailable.length > 0 && (
              <UncheckedNotice
                categories={unavailable}
                onRetry={() => void refetch()}
                className="shrink-0 border-b border-border/60 px-3.5 py-2"
              />
            )}

            {marksUnknown && (
              <p
                role="status"
                className="shrink-0 border-b border-border/60 px-3.5 py-2 text-[13px] text-muted-foreground"
              >
                No se pudo comprobar qué ya leíste.
              </p>
            )}

            {alerts.length === 0 ? (
              !hasScope ? (
                <div className="px-3.5 py-8 text-center">
                  <p className="text-sm font-medium text-foreground">
                    Sin organización seleccionada
                  </p>
                  <p className="mt-0.5 text-xs text-muted-foreground">
                    Las notificaciones se muestran dentro de una organización.
                  </p>
                </div>
              ) : isError ? (
                // A failed feed is not an all-clear: the empty state would claim
                // there is nothing to do when the client simply could not ask.
                <div className="px-3.5 py-8 text-center">
                  <AlertTriangle
                    className="mx-auto h-4 w-4 text-muted-foreground"
                    aria-hidden="true"
                  />
                  <p className="mt-2 text-sm font-medium text-foreground">
                    No se pudieron cargar las notificaciones
                  </p>
                  <p className="mt-0.5 text-xs text-muted-foreground">
                    Revisa tu conexión e inténtalo de nuevo.
                  </p>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => void refetch()}
                    className="mt-2"
                  >
                    Reintentar
                  </Button>
                </div>
              ) : !isAnswered ? (
                <p
                  role="status"
                  className="px-3.5 py-8 text-center text-[13px] text-muted-foreground"
                >
                  Cargando notificaciones…
                </p>
              ) : unavailable.length > 0 ? (
                <UncheckedNotice
                  categories={unavailable}
                  onRetry={() => void refetch()}
                  className="px-3.5 py-6"
                />
              ) : (
                <div className="px-3.5 py-8 text-center">
                  <Check className="mx-auto h-4 w-4 text-muted-foreground" aria-hidden="true" />
                  <p className="mt-2 text-sm font-medium text-foreground">Todo en orden</p>
                  <p className="mt-0.5 text-xs text-muted-foreground">
                    No hay notificaciones pendientes.
                  </p>
                </div>
              )
            ) : (
              <ul className="min-h-0 flex-1 divide-y divide-border/50 overflow-y-auto scrollbar-app">
                {ordered.map((alert) => (
                  <li key={alert.id}>
                    <NoticeRow
                      notice={alert}
                      onRead={(onFailure) => markAsRead([alert], onFailure)}
                      onOpen={() => setOpen(false)}
                    />
                  </li>
                ))}
              </ul>
            )}
          </div>,
          document.body,
        )}
    </div>
  );
}
