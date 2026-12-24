"use client";

import { useState } from "react";
import { BellRing, RefreshCw } from "lucide-react";
import { DashboardLayout } from "@/components/layout/DashboardLayout";
import {
  FilterGroup,
  FilterOptionButton,
} from "@/components/ui/FilterBar";
import { Pagination } from "@/components/ui/Pagination";
import { EmptyState } from "@/components/ui/EmptyState";
import { ErrorState } from "@/components/ui/ErrorState";
import { TableSkeleton } from "@/components/ui/TableSkeleton";
import { Button } from "@/components/ui/Button";
import { cn } from "@/lib/utils";
import { PageHeader } from "@/components/ui/PageHeader";
import { AlertHistoryList } from "@/components/alerts/AlertHistoryList";
import { NoticeRow, UncheckedNotice } from "@/components/alerts/Notice";
import { useReadNotices } from "@/components/alerts/read-notices";
import { useAlerts, type AlertsFeed } from "@/hooks/useAlerts";
import {
  useAlertNotifications,
  type StockAlertEventKind,
} from "@/hooks/useAlertNotifications";

const PAGE_SIZE = 20;

/**
 * The `kind` values the endpoint accepts. They are the only filters the history
 * supports server-side, so they are the only ones the page offers: a client-side
 * filter over one page would hide rows that exist on another.
 */
const FILTERS: Array<{ value: StockAlertEventKind | "ALL"; label: string }> = [
  { value: "ALL", label: "Todas" },
  { value: "OPENED", label: "Abiertas" },
  { value: "RESOLVED", label: "Resueltas" },
  { value: "NOTIFIED", label: "Enviadas" },
  { value: "FAILED", label: "Fallidas" },
  { value: "SKIPPED", label: "Omitidas" },
];

/** The bell's notices, from the same query and the same read marks. */
function CurrentNotices({ feed }: { feed: AlertsFeed }) {
  const { alerts, unavailable, isError, isAnswered, refetch } = feed;
  const { ordered, unread, isUnread, markAsRead } = useReadNotices(alerts);
  const retry = () => void refetch();
  const line = "text-[13px] text-muted-foreground";

  return (
    <section aria-labelledby="now-heading" className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="now-heading" className="text-sm font-semibold text-foreground">
          Ahora
        </h2>
        {unread.length > 0 && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => markAsRead(unread)}
          >
            Marcar todas como leídas
          </Button>
        )}
      </div>

      {alerts.length > 0 ? (
        <>
          {unavailable.length > 0 && (
            <UncheckedNotice categories={unavailable} onRetry={retry} />
          )}
          <ul className="divide-y divide-border/60 overflow-hidden rounded-xl border border-border/70 bg-card shadow-2xs">
            {ordered.map((notice) => (
              <li key={notice.id}>
                <NoticeRow
                  notice={notice}
                  unread={isUnread(notice)}
                  onRead={() => markAsRead([notice])}
                />
              </li>
            ))}
          </ul>
        </>
      ) : isError ? (
        <div role="alert" className="flex flex-wrap items-center gap-2">
          <p className={line}>No se pudieron cargar las notificaciones.</p>
          <Button type="button" variant="ghost" size="sm" onClick={retry}>
            Reintentar
          </Button>
        </div>
      ) : !isAnswered ? (
        <p role="status" className={line}>
          Cargando notificaciones…
        </p>
      ) : unavailable.length > 0 ? (
        <UncheckedNotice categories={unavailable} onRetry={retry} />
      ) : (
        <p className={line}>Nada pendiente por ahora.</p>
      )}
    </section>
  );
}

export default function AlertHistoryPage() {
  const [page, setPage] = useState(1);
  const [kind, setKind] = useState<StockAlertEventKind | "ALL">("ALL");
  const [refreshing, setRefreshing] = useState(false);

  const feed = useAlerts({ askOnMount: true });
  const history = useAlertNotifications({
    page,
    limit: PAGE_SIZE,
    ...(kind === "ALL" ? {} : { kind }),
  });

  const items = history.data?.data ?? [];
  const meta = history.data?.meta;
  // No rows to keep while the next ones arrive: an empty message would answer
  // for a filter or page that has not been read yet.
  const waiting =
    (!history.data && !history.isError) ||
    (history.isPlaceholderData && items.length === 0);

  const selectKind = (value: StockAlertEventKind | "ALL") => {
    setKind(value);
    setPage(1);
  };

  const refresh = async () => {
    setRefreshing(true);
    await Promise.all([feed.refetch(), history.refetch()]);
    setRefreshing(false);
  };

  return (
    <DashboardLayout>
      <div className="flex flex-1 flex-col gap-4 lg:gap-5">
        <PageHeader
          title="Notificaciones"
          subtitle="Lo que necesita atención ahora y el historial de stock bajo."
          actions={
            feed.hasScope ? (
              <Button
                variant="outline"
                size="sm"
                loading={refreshing}
                onClick={() => void refresh()}
              >
                {!refreshing && (
                  <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                )}
                Actualizar
              </Button>
            ) : undefined
          }
        />

        {!feed.hasScope ? (
          <EmptyState
            icon={<BellRing className="h-4 w-4" />}
            title="Sin organización seleccionada"
            subtitle="Las notificaciones se muestran dentro de una organización."
          />
        ) : (
          <>
            <CurrentNotices feed={feed} />

            <section
              aria-labelledby="history-heading"
              className="flex flex-1 flex-col gap-3"
            >
              <div>
                <div className="flex flex-wrap items-baseline justify-between gap-x-3">
                  <h2
                    id="history-heading"
                    className="text-sm font-semibold text-foreground"
                  >
                    Historial de stock bajo
                  </h2>
                  {meta ? (
                    <span className="text-[13px] tabular-nums text-muted-foreground">
                      {`${meta.total} ${meta.total === 1 ? "evento" : "eventos"}`}
                    </span>
                  ) : null}
                </div>
                <p className="text-[13px] text-muted-foreground">
                  Solo productos: cuándo llegaron a su mínimo y qué pasó con el
                  aviso por WhatsApp.
                </p>
              </div>

              <div className="rounded-xl border border-border/70 bg-card p-2 shadow-2xs">
                <FilterGroup label="Estado">
                  {FILTERS.map((filter) => (
                    <FilterOptionButton
                      key={filter.value}
                      active={kind === filter.value}
                      onClick={() => selectKind(filter.value)}
                    >
                      {filter.label}
                    </FilterOptionButton>
                  ))}
                </FilterGroup>
              </div>

              {waiting ? (
                <div aria-busy="true">
                  <TableSkeleton
                    rows={6}
                    columns={3}
                    label="Cargando historial…"
                  />
                </div>
              ) : history.isError && !history.data ? (
                <ErrorState
                  message="No se pudo cargar el historial de stock bajo."
                  retryLabel="Reintentar"
                  onRetry={() => void history.refetch()}
                />
              ) : items.length === 0 && kind !== "ALL" ? (
                <div className="flex flex-col items-center gap-2 pb-6">
                  <EmptyState
                    icon={<BellRing className="h-4 w-4" />}
                    title="Sin eventos con este filtro"
                  />
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => selectKind("ALL")}
                  >
                    Ver todas
                  </Button>
                </div>
              ) : items.length === 0 ? (
                <EmptyState
                  icon={<BellRing className="h-4 w-4" />}
                  title="Sin eventos de stock bajo todavía"
                  subtitle="Cuando un producto llegue a su mínimo, verás el episodio aquí."
                />
              ) : (
                <div
                  aria-busy={history.isPlaceholderData || undefined}
                  className={cn(history.isPlaceholderData && "opacity-60")}
                >
                  <AlertHistoryList items={items} />
                </div>
              )}

              {meta ? (
                <Pagination
                  currentPage={meta.page}
                  totalPages={meta.totalPages}
                  totalItems={meta.total}
                  pageSize={meta.limit}
                  itemLabel="evento"
                  onPageChange={setPage}
                />
              ) : null}
            </section>
          </>
        )}
      </div>
    </DashboardLayout>
  );
}
